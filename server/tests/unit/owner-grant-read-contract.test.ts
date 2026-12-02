import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { questionFormSchema } from '@docket/shared';
import { decisionById } from '../../src/domain/decisions.js';
import { parseQuestionForm } from '../../src/domain/question-form.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain();
});
afterEach(() => d.cleanup());

const form = {
  context: 'A choice is needed.',
  why_it_matters: 'The next step depends on it.',
  options: [
    {
      label: 'Proceed',
      description: 'Proceed now',
      consequences: 'The step starts',
      recommended: true,
    },
  ],
  recommendation_reason: 'The scope is narrow.',
  details: null,
};

describe('owner read provenance', () => {
  it('binds a confirmed agent decision to its owner event and leaves agent and inactive records unconfirmed', () => {
    const agent = d.agent();
    const proposed = d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'project' },
        title: 'Agent proposal',
        decision: 'Use the sample.',
      }),
    );
    expect(decisionById(d.server.runtime.db, proposed.id)?.source_event_seq).toBeNull();
    const confirmed = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.confirm(w, { decision_id: proposed.id, expected_version: 1 }),
    );
    const seq = d.row<{ seq: number }>(
      "SELECT seq FROM events WHERE type='decision.confirmed' AND json_extract(data,'$.decision_id')=?",
      proposed.id,
    ).seq;
    expect(confirmed).toMatchObject({ authority: 'owner', version: 2, source_event_seq: seq });
    d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.withdraw(w, { decision_id: proposed.id, reason: 'Revisit.' }),
    );
    expect(decisionById(d.server.runtime.db, proposed.id)?.source_event_seq).toBeNull();
  });

  it('exposes the exact current owner decision event and rejects stale or undone sources', () => {
    const owner = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'project' },
        title: 'Approved path',
        decision: 'Proceed.',
      }),
    );
    const seq = d.row<{ seq: number }>(
      "SELECT seq FROM events WHERE type = 'decision.published' AND json_extract(data, '$.decision_id') = ?",
      owner.id,
    ).seq;
    expect(decisionById(d.server.runtime.db, owner.id)?.source_event_seq).toBe(seq);
    d.sql.prepare('UPDATE decision_records SET version = version + 1 WHERE id = ?').run(owner.id);
    expect(decisionById(d.server.runtime.db, owner.id)?.source_event_seq).toBeNull();
    d.sql.prepare('UPDATE decision_records SET version = 1 WHERE id = ?').run(owner.id);
    d.sql
      .prepare(
        "INSERT INTO events (at, actor_kind, project_key, type, summary, data, mutation_id) VALUES (?, 'owner', 'RCP', 'test.undo', 'undo', ?, ?)",
      )
      .run(
        d.clock.now().toISOString(),
        JSON.stringify({
          undo_of: d.row<{ mutation_id: string }>(
            'SELECT mutation_id FROM events WHERE seq = ?',
            seq,
          ).mutation_id,
        }),
        'undo-source',
      );
    expect(decisionById(d.server.runtime.db, owner.id)?.source_event_seq).toBeNull();
  });

  it('preserves only a validated typed gap, and keeps legacy or malformed forms untyped', () => {
    const gap = {
      kind: 'non_action',
      category: 'product_behavior',
      choice: 'Whether the pane stays open',
      boundary: 'Owner choice on default behavior',
    };
    expect(parseQuestionForm(JSON.stringify({ ...form, gap }))?.gap).toEqual(gap);
    expect(parseQuestionForm(JSON.stringify(form))?.gap).toBeUndefined();
    expect(
      parseQuestionForm(JSON.stringify({ ...form, gap: { ...gap, boundary: '' } }))?.gap,
    ).toBeUndefined();
    expect(questionFormSchema.parse({ ...form, gap }).gap).toEqual(gap);
  });
});
