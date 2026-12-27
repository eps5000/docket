import { expect, it, vi } from 'vitest';
import type { UsageSyncBody } from '@docket/shared';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain } from '../us1-helpers.js';

type Packet = UsageSyncBody;
type Reservation = NonNullable<Packet['reservation']>;
const partial = { ok: false, partial: true, interval_ms: 300000 };
const success = { ok: true, coverage_complete: true, backlog_files: 0, interval_ms: 300000 };

// Oracle over a set of messages for already reserved attempts. Deliberately
// scan the entire history without using server counters or transitions.
function model(reservations: Reservation[], packets: Packet[]) {
  const floor = Math.max(...reservations.map((r) => r.attempt));
  const latest = reservations.filter((r) => r.attempt === floor);
  const matching = packets.filter(
    (p) =>
      p.inventory?.attempt === floor &&
      p.inventory.generation === latest[0]!.generation &&
      p.inventory.basis === latest[0]!.basis,
  );
  const batches = matching.flatMap((p) => (p.batch ? [p.batch] : []));
  const total = batches[0]?.total;
  const failed = matching.some((p) => p.run.error || (!p.batch && !p.run.ok));
  const confirmations = new Set(
    matching
      .filter((p) => !p.batch && p.outside_totals !== undefined)
      .map((p) => JSON.stringify(p.run)),
  );
  const unique = batches.every(
    ({ index }) =>
      new Set(matching.filter((p) => p.batch?.index === index).map((p) => JSON.stringify(p)))
        .size === 1,
  );
  const done = matching.some(
    (p) =>
      !p.batch &&
      p.outside_totals !== undefined &&
      p.run.ok &&
      p.run.coverage_complete &&
      !p.run.partial &&
      p.run.backlog_files === 0,
  );
  const gap = packets.some((p) => !p.inventory && p.outside_totals !== undefined);
  const complete =
    !gap &&
    !failed &&
    unique &&
    confirmations.size === 1 &&
    done &&
    new Set(latest.map((r) => r.generation)).size === 1 &&
    total !== undefined &&
    batches.every((b) => b.total === total) &&
    Array.from({ length: total }, (_, i) => i).every((index) =>
      batches.some((b) => b.index === index),
    );
  return { floor, complete };
}

function fixture(cleanup: (fn: () => Promise<void>) => void) {
  const d = startDomain({ seed: false });
  cleanup(() => d.cleanup());
  d.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  const snapshot = () => d.services.usage.syncConfig(d.read()).settings.inventory!;
  const witness = (attempt: number, generation = 'a') => ({
    attempt,
    basis: snapshot().basis,
    generation: generation.repeat(64),
  });
  const old = witness(1),
    current = witness(2);
  const reservations = [old, current];
  const reserve = (reservation: Reservation): Packet => ({
    records: [],
    reservation,
    run: partial,
  });
  const batch = (inventory: Reservation, index: number, total: number): Packet => ({
    inventory,
    batch: { index, total },
    outside_totals: [],
    records: [],
    run: partial,
  });
  const finish = (inventory: Reservation): Packet => ({
    inventory,
    records: [],
    outside_totals: [],
    run: success,
  });
  const route = async (body: Packet) => {
    const response = await d.server.request('/api/sync/usage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
  };
  const state = () => ({
    floor: snapshot().floor,
    complete:
      d.row<{ state: string }>(
        "SELECT json_extract(value,'$.state') AS state FROM settings WHERE key='usage_helper_pass'",
      ).state === 'complete',
  });
  return { d, old, current, reservations, reserve, batch, finish, route, state, witness };
}

it.for(['PSF', 'SPF'])(
  'round 3 Q4 delayed first batch of 201 records in %s',
  async (order, { onTestFinished }) => {
    const { d, old, current, reservations, reserve, batch, finish, route, state } =
      fixture(onTestFinished);
    for (const r of reservations) await route(reserve(r));
    const record = (i: number) => ({
      key: 'plum-' + i,
      client: 'codex' as const,
      session_id: 'plum',
      at: d.clock.now().toISOString(),
      workspace: 'C:/orchard',
      model: null,
      fresh_input: 1,
      cached_input: 0,
      cache_write: 0,
      cache_write_1h: 0,
      output: 1,
    });
    for (const event of order) {
      if (event === 'P')
        await route({ records: Array.from({ length: 200 }, (_, i) => record(i)), run: partial });
      if (event === 'F') await route({ ...finish(old), records: [record(200)] });
      if (event === 'S') {
        // DKT-833 round 3: even an empty scan has a receipt before success.
        await route(batch(current, 0, 1));
        await route(finish(current));
      }
    }
    expect(state()).toEqual({ floor: 2, complete: true });
  },
);

it('round 3 Q4 matches the set model at every prefix of every delivery order', ({
  onTestFinished,
}) => {
  const { d, reservations, reserve, old, current, batch, finish, state, witness } =
    fixture(onTestFinished);
  const send = (body: Packet) => d.services.usage.ingest(d.read(), body);
  for (const r of reservations) send(reserve(r));
  const a = batch(current, 0, 2),
    b = batch(current, 1, 2),
    s = finish(current);
  const failure = { ...s, run: { ...partial, partial: false } };
  const legacy = { records: [], run: success };
  const orders = [
    [a, b, s, a, s],
    [a, b, s, failure, b],
    [a, b, s, batch(old, 0, 2), finish(old)],
    [a, b, s, legacy, finish(witness(2, 'b'))],
    [a, b, s, { ...legacy, outside_totals: [] }, failure],
    [a, b, s, { ...legacy, inventory: old }, { ...legacy, inventory: current }],
    [a, b, s, batch(old, 1, 2), { ...failure, inventory: old }],
    [a, b, s, batch(current, 0, 1)],
    [a, b, s, { ...a, plan_limits: [] }],
    [a, b, s, { ...s, run: { ...success, backlog_files: 1 } }],
  ];
  // Equal sets also have to agree on the notice input, not just the bit.
  const projections = new Map<string, string>();
  let prefixes = 0;
  function visit(seen: Packet[], rest: Packet[]) {
    for (const [index, p] of rest.entries()) {
      d.sql.exec('SAVEPOINT prefix');
      try {
        send(p);
        const history = [...seen, p];
        expect(state()).toEqual(model(reservations, history));
        const set = JSON.stringify(
          [...new Set(history.map((packet) => JSON.stringify(packet)))].sort(),
        );
        const view = JSON.stringify(
          d.rows(
            "SELECT key,value FROM settings WHERE key IN ('usage_helper_pass','usage_helper_seen_at','usage_radar_scope:inventory') ORDER BY key",
          ),
        );
        if (!projections.has(set)) projections.set(set, view);
        expect(view).toBe(projections.get(set));
        prefixes++;
        visit(
          history,
          rest.filter((_, i) => i !== index),
        );
      } finally {
        d.sql.exec('ROLLBACK TO prefix; RELEASE prefix');
      }
    }
  }
  for (const packets of orders) visit([], packets);
  expect(prefixes).toBe(7 * 325 + 3 * 64);
});

it('round 3 Q3 stale inventory without outside totals cannot certify a pending reservation', async ({
  onTestFinished,
}) => {
  const { old, reservations, reserve, route, state } = fixture(onTestFinished);
  for (const r of reservations) await route(reserve(r));
  await route({ records: [], inventory: old, run: success });
  expect(state()).toEqual({ floor: 2, complete: false });
});

it('schedules once when the missing data arrives after confirmation, then rejects replays', async ({
  onTestFinished,
}) => {
  const { d, reserve, current, batch, finish, route, state } = fixture(onTestFinished);
  const scheduled = vi.spyOn(d.server.runtime.services.notices, 'schedule');
  onTestFinished(() => {
    scheduled.mockRestore();
  });
  await route(reserve(current));
  await route(finish(current));
  await route(batch(current, 1, 2));
  expect(state().complete).toBe(false);
  expect(scheduled).not.toHaveBeenCalled();
  await route(batch(current, 0, 2));
  expect(state().complete).toBe(true);
  await route(finish(current));
  await route(batch(current, 0, 2));
  expect(scheduled).toHaveBeenCalledTimes(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
});
