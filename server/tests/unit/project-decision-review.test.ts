/** Recorded project decisions stay actionable without becoming owner asks. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { undoMutation } from '../../src/domain/undo.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let agent: Actor;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
  agent = d.agent('claude');
});
afterEach(() => d.cleanup());

function publish(title: string) {
  d.clock.advance(1_000);
  return d.write(agent, (w, s) =>
    s.decisions.publish(w, {
      project: 'TST',
      scope: { kind: 'project' },
      title,
      decision: `${title}.`,
      rationale: `Because of ${title}.`,
    }),
  );
}

const needs = () => d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' } as never);
const forYou = () => d.services.views.bootstrap(d.read(OWNER_ACTOR)).counts.for_you;
const listed = () =>
  d.services.decisions.list(d.read(OWNER_ACTOR), {
    project: 'TST',
    include_inactive: false,
    limit: 25,
  }).items;

it('keeps new and older grouped records on the Decisions page without Needs You or count', () => {
  const before = forYou();
  const recent = publish('Recent convention');
  const older = publish('Older convention');
  d.sql.prepare('UPDATE decision_records SET review_grouped = 1 WHERE id = ?').run(older.id);
  expect(listed().map((record) => record.id)).toEqual([older.id, recent.id]);
  expect(needs().project_decisions ?? []).toEqual([]);
  expect(needs().project_decision_groups ?? []).toEqual([]);
  expect(forYou()).toBe(before);
});

it('keeps project records in agent context after acknowledgement', () => {
  const item = d.write(agent, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Story',
      title: 'A story',
      priority: 2,
      status: 'planning',
    }),
  ).id;
  const record = publish('Project convention');
  d.write(OWNER_ACTOR, (w, s) => s.decisions.acknowledge(w, { decision_ids: [record.id] }));
  const ctx = d.services.context.getContext(d.read(agent), { id: item, budget: 'medium' });
  expect(ctx.decisions.map((row) => row.id)).toContain(record.id);
  expect(Object.keys(ctx.decisions.find((row) => row.id === record.id)!)).not.toContain(
    'acknowledged_at',
  );
});

it('keeps confirm, withdraw and acknowledge undoable without creating owner attention', () => {
  const a = publish('A');
  const before = forYou();
  const write = <T>(fn: (w: WriteContext) => T) =>
    d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, fn);
  const confirmed = write((w) => d.services.decisions.confirm(w, { decision_id: a.id }));
  expect(listed().find((record) => record.id === a.id)?.authority).toBe('owner');
  undoMutation(d.server.runtime.write, confirmed.mutation_id);
  expect(listed().find((record) => record.id === a.id)?.authority).toBe('agent');

  const withdrawn = write((w) =>
    d.services.decisions.withdraw(w, { decision_id: a.id, reason: 'No' }),
  );
  expect(listed().some((record) => record.id === a.id)).toBe(false);
  undoMutation(d.server.runtime.write, withdrawn.mutation_id);
  expect(listed().some((record) => record.id === a.id)).toBe(true);

  const acked = write((w) => d.services.decisions.acknowledge(w, { decision_ids: [a.id] }));
  expect(acked.result[0]).toMatchObject({ id: a.id, authority: 'agent', status: 'active' });
  expect(
    d.row<{ acknowledged_at: string | null }>(
      'SELECT acknowledged_at FROM decision_records WHERE id = ?',
      a.id,
    ).acknowledged_at,
  ).not.toBeNull();
  undoMutation(d.server.runtime.write, acked.mutation_id);
  expect(needs().project_decisions ?? []).toEqual([]);
  expect(forYou()).toBe(before);
});

it('keeps owner-only acknowledgement atomic for active agent project records', () => {
  const a = publish('A');
  const b = publish('B');
  const owner = d.write(OWNER_ACTOR, (w, s) =>
    s.decisions.publish(w, {
      project: 'TST',
      scope: { kind: 'project' },
      title: 'Mine',
      decision: 'Mine.',
    }),
  );
  d.fails(agent, (w, s) => s.decisions.acknowledge(w, { decision_ids: [a.id] }), 'forbidden');
  d.fails(
    OWNER_ACTOR,
    (w, s) => s.decisions.acknowledge(w, { decision_ids: [b.id, owner.id] }),
    'conflict',
  );
  expect(
    d.row<{ acknowledged_at: string | null }>(
      'SELECT acknowledged_at FROM decision_records WHERE id = ?',
      b.id,
    ).acknowledged_at,
  ).toBeNull();
  d.write(OWNER_ACTOR, (w, s) => s.decisions.acknowledge(w, { decision_ids: [a.id, b.id, a.id] }));
  expect(
    d.row<{ n: number }>("SELECT count(*) AS n FROM events WHERE type = 'decision.acknowledged'").n,
  ).toBe(2);
});
