import { BOX_INSTANCE, createBoxCommands, readBoxName } from './boxes.mjs';

// DKT-527: the safety net for boxes that the decision core no longer owns. What it does for each
// box situation is the table in docs/decisions/DKT-527.md. The rules that hold in every row:
// nothing that Docket didn't start or register (DKT-753) is deleted; an SSH call wakes a stopped box and costs money, so
// a box's work is checked once and the answer saved; only a complete listing proves a box gone.

const MINUTE = 60_000;
/** How often the sweep lists the providers. */
export const SWEEP_EVERY = 10 * MINUTE;
const HOUR = 60 * MINUTE;
/** The pauses after a failed delete: 10, 20, 40, then every 60 minutes. */
const deletePause = (tries) => Math.min(10 * 2 ** (tries - 1), 60) * MINUTE;
/** A work check that says only this couldn't read the work: no token, no origin. */
const UNREAD = new Set(['origin_unreachable']);

/** The reverse of boxName, for this Docket instance's names only (DKT-750). Null for any other. */
export function dispatchOfBox(name, instance) {
  const read = readBoxName(name);
  return read?.instance && read.instance === instance ? read.dispatchId : null;
}

/**
 * `request(path, body)`: a host request without a lease (GET without a body). `records()`: the
 * open records of the core, with their provider and earlier providers. `readRecord(id)`: a record
 * that the store holds, closed ones too; it throws for a missing or unusable one.
 */
export function createBoxSweep({
  request,
  adapter,
  state,
  clock,
  log,
  mask,
  readProviderKey,
  accessOptions,
  transport,
  records,
  readRecord,
  token = async () => null,
}) {
  let running = null;
  let lastAt = -Infinity;
  /** DKT-750: the instance of the Docket this runner works for, from its last machines answer. */
  let here = null;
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
    let machines, reportStrays;
    try {
      ({
        machines,
        instance: here,
        report_strays: reportStrays,
      } = await request('/agent/boxes/machines'));
    } catch {
      return; // Unclear: nothing this pass.
    }
    // An older Docket names no instance: its boxes can't be told from another Docket's.
    if (!BOX_INSTANCE.test(String(here))) return;
    const providers = new Map();
    for (const machine of machines || [])
      if (!providers.has(machine.provider)) providers.set(machine.provider, machine);
    for (const [provider, machine] of providers) {
      let commands;
      try {
        commands = createBoxCommands(machine.config, {
          log,
          mask,
          readProviderKey,
          ...accessOptions,
        });
      } catch {
        continue;
      }
      const listed = await commands.list(undefined, {});
      // A failed or partial listing is unclear, never "no box".
      if (listed.result !== 'done') continue;
      // Inventory is separate from the sweep candidates. Never look up personal names.
      const strays = new Set(listed.names.filter((name) => !readBoxName(name)));
      let complete = true;
      const names = listed.names.filter((name) => ours(provider, name));
      const boxes = saved();
      // Deleted here, or kept and deleted by the owner: a whole listing without it proves it gone.
      for (const one of Object.values(boxes))
        if (one.provider === provider && (one.deleting || one.checked) && !names.includes(one.name))
          await gone(one);
      const placed = { ...machine, kind: 'box', name: machine.id };
      for (let at = 0; at < names.length; at += 100) {
        const batch = names.slice(at, at + 100);
        let answers;
        try {
          ({ boxes: answers } = await request('/agent/boxes/lookup', {
            runner_id: state.runnerId,
            names: batch,
          }));
        } catch {
          complete = false;
          continue;
        }
        const pending = new Set(batch);
        for (const answer of answers || []) {
          if (!pending.delete(answer.name) || typeof answer.known !== 'boolean') complete = false;
          else if (!answer.known) strays.add(answer.name);
          await consider(provider, placed, commands, answer);
        }
        if (pending.size) complete = false;
      }
      if (reportStrays && complete) {
        try {
          await request('/agent/boxes/strays', {
            machine_id: machine.id,
            provider,
            count: strays.size,
          });
        } catch {
          // Preserve the last observation and continue sweeping the remaining providers.
        }
      }
    }
  }

  /**
   * DKT-750: only names of this Docket's instance are looked up. Another Docket's box (docket-dev
   * restored from production's backup shares the provider account), or a name from before
   * instances, is never looked up, checked, woken or deleted: it is logged once.
   */
  function ours(provider, name) {
    const read = readBoxName(name);
    if (!read || read.instance === here) return !!read;
    const key = `${provider}/${name}`;
    if (!saved()[key]?.other) {
      save({ ...saved(), [key]: { provider, name, other: true } });
      log(
        read.older
          ? `Box ${name} at ${provider}: named before Docket instances (DKT-750); the runner never touches it`
          : `Box ${name} at ${provider}: another Docket's box (instance ${read.instance}); the runner never touches it`,
      );
    }
    return false;
  }

  async function consider(provider, machine, commands, answer) {
    const { name, known, ended, mine, claimed_by_other: other, project_key, registered } = answer;
    const id = dispatchOfBox(name, here);
    if (!id) return;
    const key = `${provider}/${name}`;
    const one = saved()[key] || { provider, name };
    const update = (fields) => {
      Object.assign(one, fields);
      save({ ...saved(), [key]: one });
    };
    if (!known) {
      if (!one.foreign) {
        update({ foreign: true });
        log(`Box ${name} at ${provider}: Not started by Docket; the runner never touches it`);
      }
      return;
    }
    // Another runner claimed the dispatch: its box may hold that runner's work (review B1).
    if (other) return;
    const open = records().find((entry) => entry.dispatchId === id);
    const earlier =
      one.earlier ||
      !!open?.earlier.some((past) => past.provider === provider && past.names.includes(name));
    // No agent ever ran on a box given up at an earlier provider: delete, also while the dispatch
    // runs here elsewhere. With no record here, only once it ended: a lookup can be minutes old,
    // and a queued dispatch may be claimed at that provider meanwhile (review N6).
    if (earlier && (open ? open.record.provider !== provider : ended))
      return remove(one, update, machine, commands, { ended });
    if (open) return; // The decision core owns it, also after its dispatch ended.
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
    // DKT-753: past the proofs that no agent ran there, only a box in Docket's register is deleted.
    // An older Docket says nothing of the register: then nothing is checked or deleted here.
    if (!registered?.includes(provider)) {
      if (!one.unregistered) {
        update({ unregistered: true });
        log(
          `Box ${name} at ${provider}: Docket has no register entry for it; the runner never deletes it`,
        );
      }
      return;
    }
    // The work is checked once after the end; the answer is saved before anything else.
    if (!one.checked) {
      let checked;
      try {
        const target = on(machine, name);
        Object.assign(target.config, await transport?.(machine));
        if (target.config.reach_each_connect)
          target.refreshAccess = (signal) => commands.reach(name, { signal });
        const work = await adapter.checkWork({
          dispatch: { id, project_key },
          machine: target,
          token: project_key ? await token(project_key).catch(() => null) : null,
          wipe: true, // The dispatch ended: no secret of its launch stays on the box.
        });
        checked = work.clean ? 'clean' : UNREAD.has(work.reason) ? 'unreadable' : 'dirty';
      } catch {
        checked = 'unreadable';
      }
      // Ended, so that a whole listing without the kept box tells Docket it's gone (review B3).
      update({ checked, ended: true });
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
      if (await tell(dispatchOfBox(one.name, here), one, 'delete_failed'))
        update({ toldFailed: true });
    }
  }

  /** A complete listing lacks it: Docket hears "deleted" for an ended dispatch, then it is forgotten. */
  async function gone(one) {
    const id = dispatchOfBox(one.name, here);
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

  /** The core takes the name at this provider again: nothing saved of it is still true. */
  function forget(provider, name) {
    const boxes = saved();
    if (!boxes[`${provider}/${name}`]) return;
    delete boxes[`${provider}/${name}`];
    save(boxes);
  }

  return {
    keepEarlier,
    forget,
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
