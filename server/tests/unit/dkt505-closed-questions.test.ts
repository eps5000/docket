import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain();
});
afterEach(() => d.cleanup());

function openQuestion(itemId: string, id: string): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      'INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, itemId, 'Which option?', 'test', now, now);
}

describe('DKT-505 closed questions', () => {
  it('withdraws an unanswered question when an item moves to Done, and removes the owner action', () => {
    const itemId = 'RCP-17';
    const questionId = 'q_dkt505_done';
    d.sql.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(itemId);
    openQuestion(itemId, questionId);
    expect(
      d.services.views
        .needsYou(d.read(), { scope: 'RCP' })
        .for_you_now.some((row) => row.kind === 'question' && row.item_id === itemId),
    ).toBe(true);

    const version = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id = ?',
      itemId,
    ).version;
    d.write(OWNER_ACTOR, (w, s) =>
      s.items.setStatus(w, { id: itemId, status: 'done', expected_version: version }),
    );

    expect(
      d.row<{ withdrawn_at: string | null; withdrawn_reason: string | null }>(
        'SELECT withdrawn_at, withdrawn_reason FROM questions WHERE id = ?',
        questionId,
      ),
    ).toMatchObject({ withdrawn_at: expect.any(String), withdrawn_reason: expect.any(String) });
    expect(
      d.services.views
        .needsYou(d.read(), { scope: 'RCP' })
        .for_you_now.some((row) => row.kind === 'question' && row.item_id === itemId),
    ).toBe(false);
    expect(
      d.services.items.get(d.read(), { id: itemId, view: 'standard' }).item.workflow_state,
    ).toMatchObject({ status: 'done', flags: { owner_waits: 0, disagrees: false } });
  });
});
