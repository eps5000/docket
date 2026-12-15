import { boxName, createBoxCommands } from './boxes.mjs';

// DKT-527: the safety net for boxes that the decision core no longer owns. What it does for each
// box situation is the table in docs/decisions/DKT-527.md. The rules that hold in every row:
// nothing that Docket didn't start is deleted; an SSH call wakes a stopped box and costs money, so
// a box's work is checked once and the answer saved; only a complete listing proves a box gone.

const MINUTE = 60_000;
/** How often the sweep lists the providers. */
export const SWEEP_EVERY = 10 * MINUTE;
const HOUR = 60 * MINUTE;
/** The pauses after a failed delete: 10, 20, 40, then every 60 minutes. */
const deletePause = (tries) => Math.min(10 * 2 ** (tries - 1), 60) * MINUTE;
/** A work check that says only this couldn't read the work: no token, no origin. */
const UNREAD = new Set(['origin_unreachable']);

/** The reverse of boxName: `docket-dp--a-b` is `dp_aB`. Null for any other name. */
export function dispatchOfBox(name) {
  const body = /^docket-([a-z0-9-]{1,56})$/.exec(String(name))?.[1];
  if (!body) return null;
  const id = body.replace(/--|-([a-z])|-/g, (whole, letter) =>
    whole === '--' ? '_' : letter ? letter.toUpperCase() : '\0',
  );
  try {
    return /^dp_[A-Za-z0-9_]+$/.test(id) && boxName(id) === name ? id : null;
  } catch {
    return null;
  }
}

/**
 * `request(path, body)`: a host request without a lease (GET without a body). `records()`: the
 * open records of the core, with their provider and earlier providers. `readRecord(id)`: a record
 * that the store holds, closed ones too; it throws for a missing or unusable one.
 */
export function createBoxSweep({ request, adapter, state, clock, log, mask, records, readRecord }) {
  let running = null;
  let lastAt = -Infinity;
  const saved = () => state.sweep();
  const save = (boxes) => state.setSweep(boxes);

  /** Names given up at an earlier provider, copied before their record closes (DKT-700 gap 3). */
  function keepEarlier(earlier = []) {
    const boxes = saved();
    let changed = false;
    for (const { provider, names } of earlier)
      for (const name of names) {
        const key = `${provider}/${name}`;
        if (boxes[key]?.earlier) continue;
        boxes[key] = { ...boxes[key], provider, name, earlier: true };
        changed = true;
      }
    if (changed) save(boxes);
  }

  async function pass() {
    let machines;
    try {
      ({ machines } = await request('/agent/boxes/machines'));
    } catch {
      return; // Unclear: nothing this pass.
    }
    const providers = new Map();
    for (const machine of machines || [])
      if (!providers.has(machine.provider)) providers.set(machine.provider, machine);
    for (const [provider, machine] of providers) {
      let commands;
      try {
        commands = createBoxCommands(machine.config, { log, mask });
      } catch {
        continue;
      }
      const listed = await commands.list(undefined, {});
      // A failed or partial listing is unclear, never "no box".
      if (listed.result !== 'done') continue;
      const names = listed.names.filter((name) => dispatchOfBox(name));
      const boxes = saved();
      for (const one of Object.values(boxes))
        if (one.provider === provider && one.deleting && !names.includes(one.name)) await gone(one);
      if (!names.length) continue;
      let answers;
      try {
        ({ boxes: answers } = await request('/agent/boxes/lookup', {
          runner_id: state.runnerId,
          names: names.slice(0, 100),
        }));
      } catch {
        continue;
      }
      const placed = { ...machine, kind: 'box', name: machine.id };
      for (const answer of answers || []) await consider(provider, placed, commands, answer);
    }
  }

  async function consider(provider, machine, commands, { name, known, ended, mine }) {
    const id = dispatchOfBox(name);
    if (!id) return;
    const key = `${provider}/${name}`;
    const one = saved()[key] || { provider, name };
    const update = (fields) => {
      Object.assign(one, fields);
      save({ ...saved(), [key]: one });
    };
    const open = records().find((entry) => entry.dispatchId === id);
    const earlier =
      one.earlier ||
      !!open?.earlier.some((past) => past.provider === provider && past.names.includes(name));
    // No agent ever ran on a box given up at an earlier provider: delete, also while the dispatch runs.
    if (earlier && (!open || open.record.provider !== provider))
      return remove(one, update, machine, commands, { ended });
    if (open) return; // The decision core owns it, also after its dispatch ended.
    if (!known) {
      if (!one.foreign) {
        update({ foreign: true });
        log(`Box ${name} at ${provider}: Not started by Docket; the runner never touches it`);
      }
      return;
    }
    if (!ended) return;
    let record = null;
    try {
      record = readRecord(id);
    } catch {
      // Missing or unusable: only a dispatch that this runner claimed is its own.
    }
    if (!record && !mine) return;
    if (record?.provider === provider && record.givenUpCreates.includes(name))
      return remove(one, update, machine, commands, { ended });
    // The work is checked once after the end; the answer is saved before anything else.
    if (!one.checked) {
      let checked;
      try {
        const work = await adapter.checkWork({ dispatch: { id }, machine: on(machine, name) });
        checked = work.clean ? 'clean' : UNREAD.has(work.reason) ? 'unreadable' : 'dirty';
      } catch {
        checked = 'unreadable';
      }
      update({ checked });
    }
    if (one.checked !== 'clean') {
      if (!one.told) {
        const finding = one.checked === 'dirty' ? 'work_not_on_origin' : 'work_unreadable';
        if (await tell(id, one, finding)) update({ told: true });
      }
      return;
    }
    return remove(one, update, machine, commands, { ended });
  }

  /** Deletes, then lists: only a listing without it proves it gone. Failures wait longer each time. */
  async function remove(one, update, machine, commands, { ended }) {
    const now = clock.now();
    update({ ended: !!ended });
    if (!one.nextTry || now >= one.nextTry) {
      await commands.delete(one.name, {});
      const after = await commands.list(one.name, {});
      const tries = (one.tries || 0) + 1;
      update({ deleting: true, tries });
      if (after.result === 'done' && !after.present) return gone(one);
      update({ firstFailedAt: one.firstFailedAt || now, nextTry: now + deletePause(tries) });
      log(`Box ${one.name} at ${one.provider}: its delete failed; it is tried again later`);
    }
    if (ended && !one.toldFailed && now - one.firstFailedAt >= HOUR) {
      if (await tell(dispatchOfBox(one.name), one, 'delete_failed')) update({ toldFailed: true });
    }
  }

  /** A complete listing lacks it: Docket hears "deleted" for an ended dispatch, then it is forgotten. */
  async function gone(one) {
    const id = dispatchOfBox(one.name);
    const key = `${one.provider}/${one.name}`;
    if (one.ended)
      try {
        await request('/agent/boxes/deleted', {
          idempotency_key: `sweep:${key}:${one.tries || 0}`,
          dispatch_id: id,
          box_name: one.name,
          provider: one.provider,
          observed_at: new Date(clock.now()).toISOString(),
        });
      } catch (error) {
        if (error.status !== 409) return; // Unclear: the same report at the next pass.
      }
    const boxes = saved();
    // A name given up at an earlier provider stays known, in case its box turns up again.
    if (one.earlier) boxes[key] = { provider: one.provider, name: one.name, earlier: true };
    else delete boxes[key];
    save(boxes);
  }

  async function tell(id, one, finding) {
    try {
      await request('/agent/boxes/findings', {
        idempotency_key: `sweep:${one.provider}/${one.name}:${finding}`,
        dispatch_id: id,
        box_name: one.name,
        provider: one.provider,
        finding,
      });
      return true;
    } catch {
      return false;
    }
  }

  return {
    keepEarlier,
    /** Starts a pass when one is due; the caller never waits for it inside a heartbeat. */
    due: () => !running && clock.now() - lastAt >= SWEEP_EVERY,
    run() {
      if (running) return running;
      lastAt = clock.now();
      running = pass()
        .catch((error) => log(`The box sweep failed: ${error.message}`))
        .finally(() => (running = null));
      return running;
    },
  };
}

/** The machine as one box of it: its target names this box. */
function on(machine, name) {
  const config = { ...machine.config };
  if (typeof config.target === 'string') config.target = config.target.replaceAll('{name}', name);
  return { ...machine, config };
}
