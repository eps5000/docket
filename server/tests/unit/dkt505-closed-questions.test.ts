import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startupHousekeeping } from '../../src/jobs/startup.js';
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

function answeredRunlessQuestion(itemId: string, id: string): void {
  const old = '2020-01-01T00:00:00.000Z';
  d.sql
    .prepare(
      `INSERT INTO questions
       (id, item_id, text, asked_by, answer, answered_at, asking_session_id, asking_client, created_at, updated_at)
       VALUES (?, ?, 'Which option?', 'test', 'Option A', ?, 'lost_session', 'codex', ?, ?)`,
    )
    .run(id, itemId, old, old, old);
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

  it('withdraws a question when an item is canceled through the owner path', () => {
    const itemId = 'RCP-17';
    const questionId = 'q_dkt505_canceled';
    openQuestion(itemId, questionId);
    const version = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id = ?',
      itemId,
    ).version;
    d.write(OWNER_ACTOR, (w, s) =>
      s.archive.cancel(w, { id: itemId, expected_version: version, reason: 'Duplicate.' }),
    );
    expect(
      d.row<{ withdrawn_reason: string | null }>(
        'SELECT withdrawn_reason FROM questions WHERE id = ?',
        questionId,
      ).withdrawn_reason,
    ).toContain('canceled');
    expect(
      d.row<{ data: string }>(
        "SELECT data FROM events WHERE item_id = ? AND type = 'question.withdrawn' ORDER BY seq DESC LIMIT 1",
        itemId,
      ).data,
    ).toContain(questionId);
  });

  it('hides a legacy stale question before cleanup, then settles it once on startup', async () => {
    const itemId = 'RCP-17';
    const questionId = 'q_dkt505_legacy';
    d.sql
      .prepare("UPDATE items SET status = 'done', type = 'Design', epic_id = NULL WHERE id = ?")
      .run(itemId);
    openQuestion(itemId, questionId);
    const needsYou = () => d.services.views.needsYou(d.read(), { scope: 'RCP' });
    expect(
      needsYou().for_you_now.some((row) => row.kind === 'question' && row.item_id === itemId),
    ).toBe(false);
    expect(
      d.services.items.get(d.read(), { id: itemId, view: 'standard' }).item.workflow_state,
    ).toMatchObject({ status: 'done', flags: { owner_waits: 0, disagrees: false } });
    expect((await startupHousekeeping(d.server.runtime)).closedQuestions).toContain(questionId);
    expect((await startupHousekeeping(d.server.runtime)).closedQuestions).toEqual([]);
    expect(
      d.row<{ withdrawn_reason: string | null }>(
        'SELECT withdrawn_reason FROM questions WHERE id = ?',
        questionId,
      ).withdrawn_reason,
    ).toContain('done');
    expect(
      d.row<{ n: number }>(
        "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'question.withdrawn'",
        itemId,
      ).n,
    ).toBe(1);
  });

  it('settles a stale question when the already Done item is archived', () => {
    const itemId = 'RCP-17';
    const questionId = 'q_dkt505_archived';
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(itemId);
    openQuestion(itemId, questionId);
    d.write(OWNER_ACTOR, (w, s) => s.archive.archive(w, { id: itemId }));
    expect(
      d.row<{ withdrawn_at: string | null }>(
        'SELECT withdrawn_at FROM questions WHERE id = ?',
        questionId,
      ).withdrawn_at,
    ).toEqual(expect.any(String));
  });

  it('keeps answer recovery for open items and removes it from closed items', () => {
    const itemId = 'RCP-17';
    const questionId = 'q_dkt505_answered';
    answeredRunlessQuestion(itemId, questionId);
    const handled = () =>
      d.services.views
        .needsYou(d.read(), { scope: 'RCP' })
        .handled_by_others?.some((row) => row.kind === 'question' && row.item_id === itemId);
    expect(handled()).toBe(true);
    for (const status of ['done', 'canceled']) {
      d.sql.prepare('UPDATE items SET status = ? WHERE id = ?').run(status, itemId);
      expect(handled()).toBe(false);
      expect(
        d.row<{ answer: string; withdrawn_at: string | null }>(
          'SELECT answer, withdrawn_at FROM questions WHERE id = ?',
          questionId,
        ),
      ).toEqual({ answer: 'Option A', withdrawn_at: null });
    }
  });
});
