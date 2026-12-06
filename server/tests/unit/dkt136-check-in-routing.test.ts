/**
 * DKT-136 (BUILD_SPEC §5.53): overdue check-ins go to the producer first.
 *
 * Timed through the domain with a test clock: a declared check-in that passes
 * with no word from the run becomes a coordination action for the epic's
 * producer within one two-minute tick (one `run.check_in_overdue` per
 * check-in), and fresh evidence, a revised check-in or an explicit handoff
 * clears it. The owner sees it only when no producer or coordinator is on it,
 * or when it stays unresolved for the producer grace. A missed pickup and
 * failed work read Blocked with a triage owner; a CI wait inside its check-in
 * stays calm.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NeedsYouResponse, Problem } from '@docket/shared';
import { checkInRoute } from '../../src/domain/check-ins.js';
import { checkInOnce } from '../../src/jobs/sweeper.js';
import type { Actor } from '../../src/domain/write.js';
import { forceStatus, minutes, startDomain, type Domain } from '../us1-helpers.js';

const OWNER: Actor = { kind: 'owner', client: null, label: null, session_id: null, run_id: null };
const EPIC = 'RCP-1';
const ITEM = 'RCP-17';
const PRODUCER = 'rcp-1-producer';
const CO = 'orca-coordinator';
let d: Domain;
let worker: Actor;
let runId: string;

/** Claim RCP-17 as `worker-1`, with or without a named coordinator. */
function claim(opts: { coordinator?: boolean } = {}) {
  worker = d.agent('claude', { label: 'worker-1' });
  runId = d.write(worker, (w, s) =>
    s.runs.claim(w, {
      id: ITEM,
      agent_label: 'worker-1',
      ...(opts.coordinator ? { orchestrator: { name: CO } } : {}),
    }),
  ).run_id;
  worker = { ...worker, run_id: runId };
}

/** Record the epic's producer as seen now (its record is a sign of life). */
const recordProducer = (at = d.clock.now().toISOString()) =>
  d.sql
    .prepare('UPDATE items SET producer = ?, producer_at = ? WHERE id = ?')
    .run(PRODUCER, at, EPIC);

beforeEach(() => {
  d = startDomain();
});
afterEach(() => d.cleanup());

const declare = (phase: string, checkIn: number) =>
  d.write(worker, (w, s) =>
    s.runs.declareActivity(w, { run_id: runId, phase, check_in_minutes: checkIn } as never),
  );
/** The run's own call: any call with its run_id is its signal (BUILD_SPEC §5.4). */
const heartbeat = () =>
  d.services.runs.recordSignal(d.read(worker), {
    run_id: runId,
    kind: 'session',
    session_id: worker.session_id ?? null,
  });
const tick = () => checkInOnce(d.server.runtime);
const view = (): NeedsYouResponse => d.services.views.needsYou(d.read(), { scope: 'all' });
const mine = (list: readonly Problem[] | undefined) =>
  (list ?? []).filter((p) => p.item_id === ITEM);
const kinds = (list: readonly Problem[] | undefined) => mine(list).map((p) => p.kind);
const alerts = () =>
  d
    .rows<{ summary: string; data: string; actor_kind: string }>(
      "SELECT summary, data, actor_kind FROM events WHERE type = 'run.check_in_overdue' ORDER BY seq",
    )
    .map((e) => ({ ...e, data: JSON.parse(e.data) as Record<string, unknown> }));
const digestProblems = () =>
  d.services.digest
    .get(d.read(d.agent('claude', { label: PRODUCER })), { project: 'RCP' })
    .problems.rows.filter((p) => p.item_id === ITEM);

describe('a missed check-in reaches the producer within two minutes', () => {
  beforeEach(() => {
    recordProducer();
    claim({ coordinator: true });
  });

  it('stays calm while CI is pending inside its check-in, then routes to the producer', () => {
    declare('ci', 20);
    d.clock.advance(minutes(19));
    expect(tick()).toEqual([]);
    expect(kinds(view().problems)).toEqual([]);
    expect(kinds(view().agent_problems)).toEqual([]);

    // The two-minute tick after the check-in passes announces it once.
    d.clock.advance(minutes(2));
    const due = new Date(d.clock.now().getTime() - minutes(1)).toISOString();
    expect(tick()).toEqual([`${ITEM}:${due}`]);
    const [alert] = alerts();
    expect(alert!.actor_kind).toBe('system');
    expect(alert!.data).toMatchObject({
      run_id: runId,
      phase: 'ci',
      due_at: due,
      declared_by: 'claude · worker-1',
      pickup: false,
      route: { actor: 'producer', name: PRODUCER },
    });
    expect(alert!.summary).toContain(`${ITEM} missed its check-in: ci check-in due`);
    expect(alert!.summary).toContain(`Next: producer ${PRODUCER}`);

    // An agent problem for the producer: not in the owner's Problems.
    const v = view();
    expect(kinds(v.problems)).toEqual([]);
    const [p] = mine(v.agent_problems);
    expect(p).toMatchObject({
      kind: 'check_in_overdue',
      id: `check_in_overdue:${runId}:${due}`,
      run_id: runId,
      reached_you: null,
    });
    expect(p!.explanation).toMatchObject({ who: 'agent', who_text: `The producer (${PRODUCER})` });
    expect(p!.reason).toContain('Check-in overdue · ci check-in due');
    // The producer's digest lists it, with what to do.
    expect(digestProblems()).toEqual([
      expect.objectContaining({
        kind: 'check_in_overdue',
        fix: expect.stringContaining('Investigate the exact overdue check-in'),
      }),
    ]);

    // Another tick announces nothing new.
    d.clock.advance(minutes(2));
    expect(tick()).toEqual([]);
    expect(alerts()).toHaveLength(1);
  });

  it('clears on fresh evidence, with nothing left behind', () => {
    declare('ci', 20);
    d.clock.advance(minutes(21));
    tick();
    expect(kinds(view().agent_problems)).toEqual(['check_in_overdue']);
    heartbeat();
    expect(kinds(view().agent_problems)).toEqual([]);
    expect(kinds(view().problems)).toEqual([]);
    expect(digestProblems()).toEqual([]);
    d.clock.advance(minutes(2));
    expect(tick()).toEqual([]);
  });

  it('a revised check-in clears it; missing the new one is announced once more', () => {
    declare('ci', 20);
    d.clock.advance(minutes(21));
    tick();
    d.write(d.agent('codex', { label: 'coord' }), (w, s) =>
      s.runs.updateStatus(w, {
        id: ITEM,
        coordinator: CO,
        phase: 'ci',
        check_in_minutes: 10,
      } as never),
    );
    expect(kinds(view().agent_problems)).toEqual([]);
    expect(tick()).toEqual([]);
    d.clock.advance(minutes(11));
    expect(tick()).toHaveLength(1);
    expect(alerts()).toHaveLength(2);
    expect(kinds(view().agent_problems)).toEqual(['check_in_overdue']);
  });

  it("replaces the owner's stale-run problem for the same run while the producer handles it", () => {
    declare('ci', 20);
    d.clock.advance(minutes(29));
    recordProducer();
    d.clock.advance(minutes(3)); // silent 32 minutes: past STALE_AFTER
    const v = view();
    expect(kinds(v.problems)).toEqual([]);
    expect(kinds(v.agent_problems)).toEqual(['check_in_overdue']);
  });

  it('a CI wait longer than STALE_AFTER stays calm inside its check-in: no stale run for the owner', () => {
    declare('ci', 45);
    d.clock.advance(minutes(35)); // silent 35 minutes, past STALE_AFTER, inside the check-in
    let v = view();
    expect(kinds(v.problems)).toEqual([]);
    expect(kinds(v.agent_problems)).toEqual([]);
    expect(tick()).toEqual([]);
    // Past the check-in it is the producer's overdue check-in, still not the owner's stale run.
    d.clock.advance(minutes(11));
    recordProducer();
    v = view();
    expect(kinds(v.problems)).toEqual([]);
    expect(kinds(v.agent_problems)).toEqual(['check_in_overdue']);
  });

  it('acknowledging one missed check-in never hides a later one on the same run', () => {
    declare('ci', 10);
    d.clock.advance(minutes(11));
    const [first] = mine(view().agent_problems);
    d.write(OWNER, (w, s) => s.problems.acknowledge(w, { problem_id: first!.id! }));
    expect(kinds(view().acknowledged)).toEqual(['check_in_overdue']);
    heartbeat();
    declare('ci', 10);
    d.clock.advance(minutes(11));
    const v = view();
    expect(kinds(v.agent_problems)).toEqual(['check_in_overdue']);
    expect(mine(v.agent_problems)[0]!.id).not.toBe(first!.id);
  });

  it('reaches the owner once it stays unresolved for the producer grace', () => {
    declare('ci', 20);
    d.clock.advance(minutes(21));
    tick();
    d.clock.advance(minutes(28));
    recordProducer(); // the producer is around, but nobody acted
    d.clock.advance(minutes(2));
    const [p] = mine(view().problems);
    expect(p).toMatchObject({
      kind: 'check_in_overdue',
      reached_you: 'Not handled by an agent for 30 minutes',
    });
    // Still one announcement: the owner sees a row, not a repeated alert.
    tick();
    expect(alerts()).toHaveLength(1);
  });
});

describe('who acts: producer present, absent, stale and recovered', () => {
  it('absent: no producer and no coordinator comes to the owner at once', () => {
    claim();
    declare('implementing', 10);
    d.clock.advance(minutes(11));
    tick();
    const [p] = mine(view().problems);
    expect(p).toMatchObject({
      kind: 'check_in_overdue',
      reached_you: `${ITEM}: no producer or coordinator is on it`,
    });
    expect(p!.explanation!.who).toBe('owner');
    expect(alerts()[0]!.data).toMatchObject({ route: { actor: 'owner', name: null } });
  });

  it('stale: a silent producer falls back to the coordinator, else the owner', () => {
    recordProducer(new Date(d.clock.now().getTime() - minutes(120)).toISOString());
    claim({ coordinator: true });
    declare('ci', 20);
    d.clock.advance(minutes(21));
    const [p] = mine(view().agent_problems);
    expect(p!.explanation).toMatchObject({ who: 'agent', who_text: `Your coordinator (${CO})` });

    const route = checkInRoute({
      item: ITEM,
      producer: { name: PRODUCER, last_seen: '2026-11-20T08:00:00.000Z' },
      coordinator: null,
      since: '2026-11-20T10:00:00.000Z',
      now: '2026-11-20T10:01:00.000Z',
      graceMs: minutes(30),
    });
    expect(route).toMatchObject({ who: 'owner', actor: 'owner', name: null });
    expect(route.reached).toBe(
      `${ITEM}: its producer ${PRODUCER} has been silent since 08:00 UTC, and no coordinator is named`,
    );
  });

  it('a coordinator-only route reaches the owner once unresolved for the grace', () => {
    claim({ coordinator: true });
    declare('ci', 20);
    d.clock.advance(minutes(21));
    const [p] = mine(view().agent_problems);
    expect(p!.explanation!.who_text).toBe(`Your coordinator (${CO})`);
    d.clock.advance(minutes(30));
    const [owner] = mine(view().problems);
    expect(owner).toMatchObject({
      kind: 'check_in_overdue',
      reached_you: 'Not handled by an agent for 30 minutes',
    });
  });

  it('recovered: the producer coming back takes it over from the owner', () => {
    recordProducer(new Date(d.clock.now().getTime() - minutes(120)).toISOString());
    claim();
    declare('ci', 20);
    d.clock.advance(minutes(21));
    expect(kinds(view().problems)).toEqual(['check_in_overdue']);
    recordProducer();
    const v = view();
    expect(kinds(v.problems)).toEqual([]);
    expect(mine(v.agent_problems)[0]!.explanation!.who_text).toBe(`The producer (${PRODUCER})`);
  });

  it("an owner's pause holds the run: nothing is raised", () => {
    recordProducer();
    claim();
    declare('ci', 20);
    d.write(OWNER, (w, s) => s.projects.pause(w, { key: 'RCP', reason: 'Hold everything.' }));
    d.clock.advance(minutes(21));
    expect(tick()).toEqual([]);
    expect(kinds(view().agent_problems)).toEqual([]);
    expect(kinds(view().problems)).toEqual([]);
  });
});

describe('a handoff nobody picks up is Blocked with a triage owner', () => {
  beforeEach(() => {
    recordProducer();
    claim({ coordinator: true });
  });

  it('a missed pickup reads Blocked for the producer, and work on the ticket clears it', () => {
    declare('handoff', 10);
    d.clock.advance(minutes(5));
    expect(kinds(view().agent_problems)).toEqual([]);
    d.clock.advance(minutes(6));
    tick();
    expect(alerts()[0]!.data).toMatchObject({ pickup: true });
    expect(alerts()[0]!.summary).toContain('handoff not picked up');
    const [p] = mine(view().agent_problems);
    expect(p).toMatchObject({
      kind: 'missed_pickup',
      id: `missed_pickup:${runId}:${String(alerts()[0]!.data.due_at)}`,
    });
    expect(p!.reason).toMatch(/^Blocked: handoff not picked up · handoff check-in due/);
    expect(p!.explanation).toMatchObject({ who: 'agent', who_text: `The producer (${PRODUCER})` });
    expect(p!.explanation!.what).toContain(`${ITEM} is Blocked`);

    // The producer picks it up: a note on the ticket from another agent.
    d.write(d.agent('claude', { label: PRODUCER }), (w, s) =>
      s.evidence.addNote(w, { id: ITEM, text: 'Picked up: merging now.' }),
    );
    expect(kinds(view().agent_problems)).toEqual([]);
    expect(kinds(view().problems)).toEqual([]);
  });

  it('a picked-up handoff leaves no stale run for the owner while the lead keeps its lease', () => {
    declare('handoff', 10);
    d.clock.advance(minutes(5));
    d.write(d.agent('claude', { label: PRODUCER }), (w, s) =>
      s.evidence.addNote(w, { id: ITEM, text: 'Picked up.' }),
    );
    d.clock.advance(minutes(30)); // the lead silent 35 minutes, past STALE_AFTER
    recordProducer();
    const v = view();
    expect(kinds(v.problems)).toEqual([]);
    expect(kinds(v.agent_problems)).toEqual([]);
  });

  it('an unanswered missed pickup reaches the owner after the grace, producer present', () => {
    declare('handoff', 10);
    d.clock.advance(minutes(11));
    expect(kinds(view().agent_problems)).toEqual(['missed_pickup']);
    d.clock.advance(minutes(28));
    recordProducer();
    d.clock.advance(minutes(2));
    const [p] = mine(view().problems);
    expect(p).toMatchObject({
      kind: 'missed_pickup',
      reached_you: 'Not handled by an agent for 30 minutes',
    });
  });

  it("an explicit handoff before the check-in replaces the worker's overdue wait", () => {
    declare('ci', 10);
    d.clock.advance(minutes(9));
    declare('handoff', 30);
    d.clock.advance(minutes(5));
    expect(tick()).toEqual([]);
    expect(kinds(view().agent_problems)).toEqual([]);
  });
});

describe('failed work reads Blocked with a triage owner', () => {
  const fail = () =>
    d.write(worker, (w, s) =>
      s.runs.finish(w, {
        run_id: runId,
        result: 'failed',
        summary: 'Stopped.',
        error: 'tests crashed',
        exit: { outcome: 'complete' },
      }),
    );

  it('goes to the producer first, and to the owner when nobody is there', () => {
    recordProducer();
    claim();
    fail();
    forceStatus(d, ITEM, 'progress'); // Historical failed work still awaits triage.
    const [p] = mine(view().agent_problems);
    expect(p).toMatchObject({ kind: 'failed_run', reached_you: null });
    expect(p!.reason).toContain('Blocked · next: rcp-1-producer');
    expect(p!.explanation).toMatchObject({ who: 'agent', who_text: `The producer (${PRODUCER})` });
    expect(p!.explanation!.what).toContain('Blocked until someone triages it');

    // Unresolved for the grace while the producer is around: the owner sees it.
    d.clock.advance(minutes(29));
    recordProducer();
    d.clock.advance(minutes(1));
    expect(mine(view().problems)[0]).toMatchObject({
      kind: 'failed_run',
      reached_you: 'Not handled by an agent for 30 minutes',
    });

    d.sql.prepare('UPDATE items SET producer = NULL, producer_at = NULL WHERE id = ?').run(EPIC);
    const [owner] = mine(view().problems);
    expect(owner).toMatchObject({
      kind: 'failed_run',
      reached_you: `${ITEM}: no producer or coordinator is on it`,
    });
  });
});
