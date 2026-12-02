import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let runId: string;
let worker: ReturnType<Domain['agent']>;
const ITEM = 'RCP-17';
const EPIC = 'RCP-1';
const PRODUCER = 'rcp-1-producer';

const view = () => d.services.views.needsYou(d.read(), { scope: 'RCP' });
const stale = () =>
  [...view().problems, ...(view().agent_problems ?? [])].find(
    (p) => p.kind === 'stale_run' && p.run_id === runId,
  );
const clock = () =>
  d.services.views
    .work(d.read(), { scope: 'RCP', layout: 'board' } as never)
    .items.find((i) => i.id === ITEM)?.activity?.quiet_lead;

beforeEach(() => {
  d = startDomain();
  worker = d.agent('claude', { label: 'worker-1' });
  runId = d.write(worker, (w, s) =>
    s.runs.claim(w, {
      id: ITEM,
      agent_label: 'worker-1',
      orchestrator: { name: 'orca-coordinator' },
    }),
  ).run_id;
  worker = { ...worker, run_id: runId };
  d.sql
    .prepare('UPDATE items SET producer = ?, producer_at = ? WHERE id = ?')
    .run(PRODUCER, d.clock.now().toISOString(), EPIC);
});
afterEach(() => d.cleanup());

describe('quiet lead observations', () => {
  it('a run-bound Docket write clears the clock and stale problem, then ages out', () => {
    d.clock.advance(minutes(31));
    expect(clock()).toMatchObject({ holder: 'claude · worker-1' });
    expect(stale()).toBeDefined();
    d.write(worker, (w, s) => s.evidence.addNote(w, { id: ITEM, text: 'Made progress.' }));
    expect(clock()).toBeUndefined();
    expect(stale()).toBeUndefined();
    d.clock.advance(minutes(31));
    expect(clock()).toBeDefined();
  });

  it('recent exact Orca presence suppresses both, without a new sync field', () => {
    d.clock.advance(minutes(31));
    d.sql
      .prepare('UPDATE runs SET orca_presence_at = ? WHERE id = ?')
      .run(d.clock.now().toISOString(), runId);
    expect(clock()).toBeUndefined();
    expect(stale()).toBeUndefined();
  });

  it('a recent read-only session signal does not claim the quiet lead is working', () => {
    d.clock.advance(minutes(31));
    d.sql
      .prepare('UPDATE runs SET last_signal_at = ? WHERE id = ?')
      .run(d.clock.now().toISOString(), runId);
    expect(clock()).toBeDefined();
    expect(stale()).toBeDefined();
    const activity = d.services.views
      .work(d.read(), { scope: 'RCP', layout: 'board' } as never)
      .items.find((i) => i.id === ITEM)?.activity;
    expect(activity).toMatchObject({ kind: 'unknown', live: false });
  });

  it('an active run on another ticket in the epic suppresses both', () => {
    d.clock.advance(minutes(31));
    d.sql
      .prepare("UPDATE runs SET state = 'open', last_signal_at = ? WHERE item_id = 'RCP-14'")
      .run(d.clock.now().toISOString());
    expect(clock()).toBeUndefined();
    expect(stale()).toBeUndefined();
  });

  it('a recently active child run suppresses both, even outside the epic', () => {
    d.clock.advance(minutes(31));
    d.sql.prepare("UPDATE items SET epic_id = NULL WHERE id = 'RCP-14'").run();
    d.sql
      .prepare(
        "UPDATE runs SET state = 'open', parent_run_id = ?, last_signal_at = ? WHERE item_id = 'RCP-14'",
      )
      .run(runId, d.clock.now().toISOString());
    expect(clock()).toBeUndefined();
    expect(stale()).toBeUndefined();
  });

  it('routes quiet custody to agents, and reaches the owner only when they cannot act', () => {
    d.clock.advance(minutes(31));
    d.sql
      .prepare('UPDATE items SET producer_at = ? WHERE id = ?')
      .run(d.clock.now().toISOString(), EPIC);
    const first = stale();
    expect(first).toMatchObject({ reached_you: null, explanation: { who: 'agent' } });
    expect(view().problems.some((p) => p.id === first?.id)).toBe(false);
    // The producer falls silent, but the coordinator can still pick up custody.
    d.sql.prepare('UPDATE items SET producer = NULL, producer_at = NULL WHERE id = ?').run(EPIC);
    expect(stale()).toMatchObject({ reached_you: null, explanation: { who: 'agent' } });
    expect(view().problems.some((p) => p.id === first?.id)).toBe(false);
    const ownerBefore = d.services.views.bootstrap(d.read()).counts.problems;

    // With neither agent route, the owner has a concrete recovery action.
    d.sql.prepare('UPDATE runs SET orchestrator = NULL WHERE id = ?').run(runId);
    expect(stale()).toMatchObject({ explanation: { who: 'owner' } });
    expect(view().problems.some((p) => p.id === first?.id)).toBe(true);
    expect(d.services.views.bootstrap(d.read()).counts.problems).toBe(ownerBefore + 1);
  });

  it('supplies the identical clock evidence on Work, item detail and epic map', () => {
    d.clock.advance(minutes(31));
    const work = clock();
    const item = d.services.views.itemDetail(d.read(), { id: ITEM });
    const epic = d.services.views.itemDetail(d.read(), { id: EPIC });
    expect(item.card_activity?.quiet_lead).toEqual(work);
    expect(epic.children.find((c) => c.id === ITEM)?.activity?.quiet_lead).toEqual(work);
  });
});
