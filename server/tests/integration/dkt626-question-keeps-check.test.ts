import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lastShapeChange } from '../../src/domain/readiness.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';
import { asRead } from './harness.js';

let d: Domain;
let producer: Actor;
let verifier: Actor;

beforeEach(() => {
  d = startDomain({ seed: false, env: { DOCKET_ENGINE_WRITES: '' } });
  addProject(d, 'TST');
  producer = d.agent('claude', { label: 'producer' });
  verifier = d.agent('codex', { label: 'verifier', session_id: 'sess-verifier' });
});
afterEach(() => d.cleanup());

function createCheckedEpic() {
  const epic = d.write(producer, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Epic',
      title: 'Synthetic checked epic',
      outcome_md: 'Deliver the plan.',
      acceptance: ['The plan works.'],
      priority: 2,
      status: 'planning',
    }),
  ).id;
  const ticket = d.write(producer, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Implementation',
      title: 'Synthetic ticket',
      outcome_md: 'One bounded result.',
      acceptance: ['The result works.'],
      priority: 2,
      status: 'planning',
      epic,
    }),
  ).id;
  declareNone(d, ticket);
  forceStatus(d, ticket, 'ready');
  d.write(verifier, (w, s) =>
    s.evidence.addNote(w, {
      id: epic,
      text: 'Independent check passed.',
      readiness: 'pass',
      tickets: [ticket],
    }),
  );
  forceStatus(d, epic, 'ready');
  const run_id = d.write(producer, (w, s) =>
    s.runs.claim(w, { id: epic, agent_label: 'producer' }),
  ).run_id;
  const asker = { ...producer, run_id };
  const marker = d.row<{ last_planning_change_seq: number; last_shape_change_seq: number }>(
    'SELECT last_planning_change_seq, last_shape_change_seq FROM workflow_event_summary WHERE item_id = ?',
    epic,
  );
  const statuses = [epic, ticket].map(
    (id) => d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', id).status,
  );
  return { epic, ticket, asker, marker, statuses };
}

function ask(epic: string, asker: Actor) {
  return d.write(asker, (w, s) =>
    s.messages.askOwner(w, {
      id: epic,
      question: 'Which wording should this use?',
      context: 'The checked plan leaves wording open.',
      why_it_matters: 'The owner chooses the wording.',
      options: [
        {
          label: 'Plain',
          description: 'Use plain wording.',
          consequences: 'Short copy.',
          recommended: true,
        },
        { label: 'Detailed', description: 'Use detailed wording.', consequences: 'Long copy.' },
      ],
      recommendation_reason: 'Plain wording is easier to read.',
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Wording',
        boundary: 'This epic',
      },
    }),
  ).question_id!;
}

function expectCheckAndStatusesUnchanged(f: ReturnType<typeof createCheckedEpic>) {
  expect(
    d.row(
      'SELECT last_planning_change_seq, last_shape_change_seq FROM workflow_event_summary WHERE item_id = ?',
      f.epic,
    ),
  ).toEqual(f.marker);
  expect(lastShapeChange(d.server.runtime.db, f.epic)).toBe(f.marker.last_shape_change_seq);
  expect(
    [f.epic, f.ticket].map(
      (id) => d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', id).status,
    ),
  ).toEqual(f.statuses);
}

describe('DKT-626 checked epic question currency', () => {
  it('keeps the check and both statuses after an ordinary question is asked and answered', () => {
    const f = createCheckedEpic();
    const question_id = ask(f.epic, f.asker);
    expectCheckAndStatusesUnchanged(f);
    d.write(OWNER_ACTOR, (w, s) =>
      s.messages.answer(
        w,
        asRead(w.db.sqlite, { id: f.epic, question_id, text: 'Use plain wording.' }),
      ),
    );
    expectCheckAndStatusesUnchanged(f);
  });

  it('keeps the check and both statuses after an ordinary question is withdrawn', () => {
    const f = createCheckedEpic();
    const question_id = ask(f.epic, f.asker);
    d.write(f.asker, (w, s) =>
      s.messages.withdraw(w, { question_id, reason: 'Wording is already settled.' }),
    );
    expectCheckAndStatusesUnchanged(f);
  });

  it('still invalidates the check for a later plan, ticket or blocker change', () => {
    const f = createCheckedEpic();
    const question_id = ask(f.epic, f.asker);
    d.write(OWNER_ACTOR, (w, s) =>
      s.messages.answer(
        w,
        asRead(w.db.sqlite, { id: f.epic, question_id, text: 'Use plain wording.' }),
      ),
    );
    expectCheckAndStatusesUnchanged(f);
    d.write(f.asker, (w, s) =>
      s.documents.put(w, {
        item_id: f.epic,
        name: 'plan.md',
        kind: 'planning',
        content_text: '# Revised plan',
      }),
    );
    expect(
      d.row<{ last_planning_change_seq: number }>(
        'SELECT last_planning_change_seq FROM workflow_event_summary WHERE item_id = ?',
        f.epic,
      ).last_planning_change_seq,
    ).toBeGreaterThan(f.marker.last_planning_change_seq);
    d.write(f.asker, (w, s) =>
      s.items.update(w, {
        id: f.ticket,
        expected_version: d.row<{ version: number }>(
          'SELECT version FROM items WHERE id = ?',
          f.ticket,
        ).version,
        outcome_md: 'A revised result.',
      }),
    );
    expect(lastShapeChange(d.server.runtime.db, f.ticket)).toBeGreaterThan(0);
    const prerequisite = d.write(producer, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Synthetic prerequisite',
        outcome_md: 'Another bounded result.',
        acceptance: ['The prerequisite works.'],
        priority: 2,
        status: 'planning',
      }),
    ).id;
    const beforeLink = lastShapeChange(d.server.runtime.db, f.ticket);
    d.write(f.asker, (w, s) =>
      s.links.link(w, {
        from: prerequisite,
        to: f.ticket,
        type: 'blocks',
        reason: 'The ticket needs this result.',
      }),
    );
    expect(lastShapeChange(d.server.runtime.db, f.ticket)).toBeGreaterThan(beforeLink);
  });
});
