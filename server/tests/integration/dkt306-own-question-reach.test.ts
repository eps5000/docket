/**
 * DKT-647 (FR-002): the questions Docket itself asks say how far their answer
 * reaches, and no place can store a question and forget it. All content is
 * synthetic.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GapsRefusal } from '../../src/domain/epic-readiness.js';
import { storeQuestion } from '../../src/domain/questions/store.js';
import { openScopeQuestion } from '../../src/domain/workflow/scope.js';
import { OWNER_ACTOR, type WriteContext } from '../../src/domain/write.js';
import { declareNone, startDomain, type Domain } from '../us1-helpers.js';

const SRC = join(import.meta.dirname, '../../src');

describe('a question Docket asks', () => {
  let d: Domain;
  beforeEach(() => {
    d = startDomain();
  });
  afterEach(() => d.cleanup());

  const version = (id: string) =>
    d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
  const open = (id: string) =>
    d.row<{ reach: string | null; form: string }>(
      'SELECT reach, form FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL',
      id,
    );

  it('about the scope of an epic reaches that epic', () => {
    d.write(d.agent(), (w, s) => s.runs.claim(w, { id: 'RCP-17', agent_label: 'orca-w3' }));
    d.write(OWNER_ACTOR, (w) => openScopeQuestion(w, 'RCP-16', ['letter']));
    const question = open('RCP-1');
    expect(question.form).toContain('"scope_decision"');
    expect(question.reach).toBe('epic');
  });

  it('about the known gaps of a ticket reaches that ticket', () => {
    const agent = d.agent();
    const { id } = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'RCP',
        type: 'Implementation',
        title: 'Synthetic ticket',
        status: 'planning',
      }),
    );
    declareNone(d, id);
    d.write(agent, (w, s) =>
      s.items.update(w, {
        id,
        expected_version: version(id),
        known_gaps: [{ gap: 'Which retry limit to use' }],
      }),
    );
    const refusal = d.fails(
      agent,
      (w, s) => s.items.setStatus(w, { id, status: 'ready' }),
      'forbidden',
    );
    d.write(agent, (w) => (refusal as GapsRefusal).recordRejection(w));
    const question = open(id);
    expect(question.form).toContain('"ready_with_gaps"');
    expect(question.reach).toBe('ticket');
  });
});

it('Docket’s own question without a reach, or stored as an agent’s, is not stored', () => {
  const d = startDomain();
  const question = {
    id: 'q_synthetic',
    item_id: 'RCP-1',
    text: 'Should it be added?',
    asked_by: 'Docket',
    form: JSON.stringify({
      context: 'c',
      why_it_matters: 'w',
      options: [],
      recommendation_reason: 'r',
      details: null,
      scope_decision: { ticket_id: 'RCP-16', reasons: ['letter'] },
    }),
  };
  try {
    for (const store of [
      // @ts-expect-error: the types ask for a reach too.
      (w: WriteContext) => storeQuestion(w, 'docket', { ...question, reach: null }),
      (w: WriteContext) => storeQuestion(w, 'agent', { ...question, reach: 'epic' }),
    ])
      expect(() => d.write(OWNER_ACTOR, store)).toThrow('A scope question');
    expect(d.rows('SELECT id FROM questions WHERE id = ?', question.id)).toEqual([]);
  } finally {
    d.cleanup();
  }
});

it('one function stores a question, and it asks for the reach', () => {
  const writers = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.ts') && !f.startsWith('db/'))
    .filter((f) =>
      /insert\(\s*(['"`])questions\1|INSERT\s+(?:OR\s+\w+\s+)?INTO\s+["`]?questions\b|insert\(\s*questions\b/i.test(
        readFileSync(join(SRC, f), 'utf8'),
      ),
    );
  expect(writers).toEqual(['domain/questions/store.ts']);
});
