/**
 * DKT-134 (BUILD_SPEC §5.51): declared activity through the write path. A
 * worker's heartbeat phase and an authorized coordinator's phase are recorded
 * as append-only `run.activity_declared` evidence with source, actor, time,
 * next actor and check-in; neither touches the run's signal, lease or state.
 * The pure reading is in current-activity.test.ts; MCP is in
 * contract/dkt134-activity.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentActivityOf } from '../../src/domain/current-activity.js';
import { getRun, windowsOf } from '../../src/domain/model.js';
import type { Actor } from '../../src/domain/write.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

const CO = 'orca-coordinator';
let d: Domain;
let worker: Actor;
let coordinator: Actor;
let runId: string;

beforeEach(() => {
  d = startDomain();
  worker = d.agent('claude', { label: 'worker-1' });
  coordinator = d.agent('codex', { label: 'coord' });
  runId = d.write(worker, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'worker-1', orchestrator: { name: CO } }),
  ).run_id;
  worker = { ...worker, run_id: runId };
});
afterEach(() => d.cleanup());

const run = () => getRun(d.server.runtime.db, runId)!;
const now = () => d.clock.now().toISOString();
const reading = () =>
  currentActivityOf(run(), windowsOf(d.server.runtime.config), d.clock.now().toISOString());
const declare = (input: { phase: string; check_in_minutes?: number }, actor = worker) =>
  d.write(actor, (w, s) => s.runs.declareActivity(w, { run_id: runId, ...input } as never));
const coordinate = (input: Record<string, unknown>, actor = coordinator) =>
  d.write(actor, (w, s) =>
    s.runs.updateStatus(w, { id: 'RCP-17', coordinator: CO, ...input } as never),
  );
const events = () =>
  d
    .rows<{ seq: number; summary: string; data: string }>(
      "SELECT seq, summary, data FROM events WHERE type = 'run.activity_declared' ORDER BY seq",
    )
    .map((e) => ({ ...e, data: JSON.parse(e.data) as Record<string, unknown> }));

describe("a worker's declaration", () => {
  it('records source, actor, time, next actor and check-in as an event and the latest declaration', () => {
    declare({ phase: 'ci', check_in_minutes: 20 });
    const due = new Date(d.clock.now().getTime() + minutes(20)).toISOString();
    const expected = {
      phase: 'ci',
      source: 'worker',
      by: 'claude · worker-1',
      client: 'claude',
      own_session: true,
      at: now(),
      due_at: due,
      next_actor: 'worker',
    };
    expect(JSON.parse(run().activity_assertion!)).toEqual(expected);
    const [e] = events();
    expect(e!.data).toMatchObject({ run_id: runId, ...expected });
    expect(e!.summary).toContain('ci · check-in by');
  });

  it('neither parks the run nor touches its signal or lease', () => {
    const before = run();
    d.clock.advance(minutes(5));
    declare({ phase: 'ci', check_in_minutes: 20 });
    const after = run();
    expect(after).toMatchObject({
      state: 'open',
      last_signal_at: before.last_signal_at,
      last_signal_kind: before.last_signal_kind,
      lease_expires_at: before.lease_expires_at,
      parked_at: null,
    });
  });

  it('names a handoff for the producer and a review for the reviewer', () => {
    declare({ phase: 'handoff', check_in_minutes: 10 });
    expect(reading()).toMatchObject({ state: 'expected_wait', next_actor: 'producer' });
    declare({ phase: 'review', check_in_minutes: 10 });
    expect(reading()).toMatchObject({ state: 'expected_wait', next_actor: 'reviewer' });
  });

  it('refuses a check-in after the lease ends: a check-in never extends the lease', () => {
    d.clock.advance(minutes(50));
    const before = run();
    const err = d.fails(
      worker,
      (w, s) => s.runs.declareActivity(w, { run_id: runId, phase: 'ci', check_in_minutes: 20 }),
      'validation',
    );
    expect(err.message).toContain('never extends the lease');
    expect(run()).toEqual(before);
    expect(events()).toEqual([]);
  });

  it("refuses another agent's run, and an ended one", () => {
    d.fails(
      d.agent('codex', { label: 'someone', run_id: runId }),
      (w, s) => s.runs.declareActivity(w, { run_id: runId, phase: 'implementing' }),
      'forbidden',
    );
    d.clock.advance(minutes(61));
    d.fails(
      worker,
      (w, s) => s.runs.declareActivity(w, { run_id: runId, phase: 'implementing' }),
      'conflict',
    );
    expect(events()).toEqual([]);
  });

  it('expires: a quiet CI wait stays named until its check-in, then only the check-in is overdue', () => {
    declare({ phase: 'ci', check_in_minutes: 20 });
    d.clock.advance(minutes(5));
    expect(reading()).toMatchObject({ state: 'expected_wait', phase: 'ci', source: 'worker' });
    d.clock.advance(minutes(15) + 1);
    expect(reading()).toMatchObject({ state: 'overdue', phase: 'ci' });
    // The run's own signal after the deadline resolves it; the declaration stays as history.
    d.services.runs.heartbeat(d.read(worker), { run_id: runId });
    d.clock.advance(minutes(3));
    expect(reading()).toMatchObject({ state: 'unknown', declared: { phase: 'ci' } });
    expect(run().state).toBe('open');
  });
});

describe("a coordinator's declaration", () => {
  it('is attributed to the coordinator and never counts as the worker signalling', () => {
    const before = run();
    d.clock.advance(minutes(5));
    coordinate({ phase: 'ci', check_in_minutes: 15 });
    expect(run()).toMatchObject({
      last_signal_at: before.last_signal_at,
      lease_expires_at: before.lease_expires_at,
      state: 'open',
    });
    expect(JSON.parse(run().activity_assertion!)).toMatchObject({
      source: 'coordinator',
      by: CO,
      client: 'codex',
      phase: 'ci',
    });
    expect(events()[0]!.summary).toContain(`${CO} (coordinator) says claude · worker-1 is ci`);
    expect(reading()).toMatchObject({ state: 'expected_wait', source: 'coordinator' });
    expect(reading().state).not.toBe('live');
  });

  it('is refused for anyone who is not the coordinator, and records nothing', () => {
    d.fails(
      coordinator,
      (w, s) =>
        s.runs.updateStatus(w, { id: 'RCP-17', coordinator: 'not-them', phase: 'implementing' }),
      'forbidden',
    );
    expect(events()).toEqual([]);
    expect(run().activity_assertion).toBeNull();
  });

  it('keeps a parked run parked', () => {
    d.write(worker, (w, s) =>
      s.runs.park(w, { run_id: runId, reason: 'Waiting', waiting_on: { orchestrator: true } }),
    );
    coordinate({ phase: 'handoff', check_in_minutes: 30 });
    expect(run().state).toBe('parked');
    expect(reading()).toMatchObject({ state: 'on_hold', declared: { phase: 'handoff' } });
  });
});

describe('append-only evidence', () => {
  it('keeps every declaration in order while the run holds only the latest', () => {
    declare({ phase: 'implementing' });
    d.clock.advance(minutes(1));
    coordinate({ phase: 'ci', check_in_minutes: 20 });
    d.clock.advance(minutes(1));
    declare({ phase: 'checks', check_in_minutes: 10 });
    const all = events();
    expect(all.map((e) => [e.data.phase, e.data.source])).toEqual([
      ['implementing', 'worker'],
      ['ci', 'coordinator'],
      ['checks', 'worker'],
    ]);
    expect(JSON.parse(run().activity_assertion!)).toEqual(
      Object.fromEntries(
        Object.entries(all[2]!.data).filter(([k]) => k !== 'run_id' && k !== 'objects'),
      ),
    );
  });

  it('replays an idempotent write without a second event', () => {
    const once = () =>
      d.write(
        worker,
        (w, s) => s.runs.declareActivity(w, { run_id: runId, phase: 'ci', check_in_minutes: 20 }),
        'same-key',
      );
    once();
    d.clock.advance(minutes(1));
    once();
    expect(events()).toHaveLength(1);
  });
});
