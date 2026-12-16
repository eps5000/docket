/**
 * DKT-658 (FR-030) in the domain: a changed list of gaps retires Docket's
 * question about them in the same write, through the one withdrawal every
 * other withdrawal uses (DKT-665); the old answer is refused, and nothing is
 * saved without effect, also when something changed the gaps outside the
 * write path.
 * Synthetic text only.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { GAP_APPROVE_OPTION, type Status } from '@docket/shared';
import { GapsRefusal } from '../../src/domain/epic-readiness.js';
import { WritePath, type Actor } from '../../src/domain/write.js';
import {
  addProject,
  allowAgentReady,
  declareNone,
  startDomain,
  type Domain,
} from '../us1-helpers.js';
import { asRead } from './harness.js';

const OWNER: Actor = { kind: 'owner', client: null, label: null, session_id: null, run_id: null };
const GAPS = ['Which retry limit to use', 'Wording of the empty state'];

let d: Domain;
let planner: Actor;

beforeEach(() => {
  d = startDomain({ seed: false, now: new Date('2026-12-16T08:00:00.000Z') });
  addProject(d, 'TST');
  allowAgentReady(d, 'TST');
  planner = d.agent('claude', { label: 'planner' });
});
afterEach(() => d.cleanup());

const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const status = (id: string) =>
  d.row<{ status: Status }>('SELECT status FROM items WHERE id = ?', id).status;
const questionOf = (id: string) =>
  d.row<{
    id: string;
    revision: number;
    answered_at: string | null;
    withdrawn_at: string | null;
    withdrawn_by: string | null;
    withdrawn_reason: string | null;
  }>(
    'SELECT id, revision, answered_at, withdrawn_at, withdrawn_by, withdrawn_reason FROM questions WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    id,
  );
const decisionsOn = (id: string) =>
  d.rows("SELECT id FROM decision_records WHERE scope_kind = 'item' AND scope_id = ?", id);

function ticketAsked(): string {
  const { id } = d.write(planner, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Task',
      title: 'Synthetic task',
      outcome_md: 'Synthetic outcome.',
      acceptance: ['Synthetic criterion'],
      priority: 2,
      status: 'planning',
    }),
  );
  declareNone(d, id);
  setGaps(id, GAPS);
  const err = d.fails(
    planner,
    (w, s) => s.items.setStatus(w, { id, status: 'ready' }),
    'forbidden',
  );
  expect(err).toBeInstanceOf(GapsRefusal);
  d.write(planner, (w) => (err as GapsRefusal).recordRejection(w));
  expect(questionOf(id).withdrawn_at).toBeNull();
  return id;
}

function setGaps(id: string, gaps: readonly string[], actor = planner) {
  return d.write(actor, (w, s) =>
    s.items.update(w, {
      id,
      expected_version: version(id),
      known_gaps: gaps.map((gap) => ({ gap })),
    }),
  );
}

it('the change and the retirement are one write', () => {
  const id = ticketAsked();
  const q = questionOf(id).id;
  setGaps(id, ['A different gap']);
  expect(questionOf(id)).toMatchObject({ id: q, withdrawn_by: 'Docket' });
  const { mutation_id } = d.row<{ mutation_id: string }>(
    "SELECT mutation_id FROM events WHERE type = 'question.withdrawn' AND item_id = ?",
    id,
  );
  // The same mutation changed the gaps; the retirement has its own undo step, as every withdrawal.
  expect(
    d.rows(
      "SELECT seq FROM events WHERE mutation_id = ? AND type = 'item.updated' AND item_id = ?",
      mutation_id,
      id,
    ),
  ).toHaveLength(1);
  expect(
    d.row<{ inverse: string | null }>(
      "SELECT inverse FROM events WHERE type = 'question.withdrawn' AND item_id = ?",
      id,
    ).inverse,
  ).not.toBeNull();
  // The old answer is refused and stores nothing.
  const err = d.fails(
    OWNER,
    (w, s) =>
      s.messages.answer(w, asRead(w.db.sqlite, { id, question_id: q, option: GAP_APPROVE_OPTION })),
    'conflict',
  );
  expect(err.message).toContain('Docket withdrew this request');
  expect(err.message).toContain('A different gap');
  expect(questionOf(id).answered_at).toBeNull();
  expect(decisionsOn(id)).toEqual([]);
  expect(status(id)).toBe('planning');
});

it('another agent that changes the gaps retires the request too', () => {
  const id = ticketAsked();
  setGaps(id, [GAPS[0]!], d.agent('codex', { label: 'other planner' }));
  expect(questionOf(id).withdrawn_by).toBe('Docket');
});

it('an answer about gaps changed outside the write path is refused, never saved without effect', () => {
  const id = ticketAsked();
  const q = questionOf(id).id;
  // Something wrote the column directly; the answer still can't approve other gaps.
  d.server.runtime.db.sqlite
    .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
    .run(JSON.stringify({ gaps: [{ gap: 'A different gap', settled: null }], approved: null }), id);
  const err = d.fails(
    OWNER,
    (w, s) =>
      s.messages.answer(w, asRead(w.db.sqlite, { id, question_id: q, option: GAP_APPROVE_OPTION })),
    'conflict',
  );
  expect(err.message).toContain('A different gap');
  expect(err.message).toContain('Nothing was saved');
  expect(questionOf(id).answered_at).toBeNull();
  expect(decisionsOn(id)).toEqual([]);
  expect(status(id)).toBe('planning');
});

it('approving on the item page keeps its request: the gaps the owner saw are the same', () => {
  const id = ticketAsked();
  d.write(OWNER, (w, s) =>
    s.items.ownerPatch(w, {
      id,
      expected_version: version(id),
      status: 'ready',
      approve_gaps: true,
    }),
  );
  expect(questionOf(id)).toMatchObject({ withdrawn_at: null });
  expect(questionOf(id).answered_at).not.toBeNull();
});

it('a write path built without options, as an import builds one, still retires', () => {
  const id = ticketAsked();
  const plain = new WritePath({ db: d.server.runtime.db, clock: d.server.clock.now });
  plain.run({ actor: OWNER, operation: 'test', args: {} }, (w) =>
    w.update('items', id, {
      known_gaps: { gaps: [{ gap: 'Changed elsewhere', settled: null }], approved: null },
    }),
  );
  expect(questionOf(id).withdrawn_by).toBe('Docket');
  expect(questionOf(id).withdrawn_reason).toContain('Changed elsewhere');
});
