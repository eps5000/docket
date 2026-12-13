import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { itemDetailResponse } from '@docket/shared';
import { latestAnswer } from '../../src/domain/latest-answer.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertItem, insertProject } from '../helpers.js';

let server: TestServer;
const EPIC = 'RCP-9001';
const TICKET = 'RCP-9002';

beforeEach(() => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: EPIC, status: 'inbox' });
  insertItem(server.runtime.db, { id: TICKET, status: 'inbox' });
  server.runtime.db.sqlite.prepare("UPDATE items SET type = 'Epic' WHERE id = ?").run(EPIC);
});
afterEach(() => server.cleanup());

function answer(
  id: string,
  itemId: string,
  answeredAt: string,
  options: { readAt?: string; withdrawnAt?: string } = {},
) {
  server.runtime.db.sqlite
    .prepare(
      `INSERT INTO questions
       (id,item_id,text,asked_by,answer,answered_at,read_by_agent_at,withdrawn_at,created_at,updated_at)
       VALUES (?,?,?,'agent',?,?,?,?,?,?)`,
    )
    .run(
      id,
      itemId,
      `Question ${id}?`,
      `Answer ${id}`,
      answeredAt,
      options.readAt ?? null,
      options.withdrawnAt ?? null,
      answeredAt,
      answeredAt,
    );
}

async function detail(id = EPIC) {
  const response = await server.request(`/api/items/${id}`);
  expect(response.status).toBe(200);
  return itemDetailResponse.parse(await response.json());
}

describe('latest epic answer', () => {
  it('has no field before an answer, including on a ticket', async () => {
    expect(latestAnswer(server.runtime.db, EPIC)).toBeUndefined();
    expect((await detail()).latest_answer).toBeUndefined();
    expect((await detail(TICKET)).latest_answer).toBeUndefined();
  });

  it('shows an unread answer and names the same question as the relay status', async () => {
    answer('q1', EPIC, '2026-12-11T12:00:00Z');
    expect(latestAnswer(server.runtime.db, EPIC)).toEqual({
      question_id: 'q1',
      question: 'Question q1?',
      answer: 'Answer q1',
    });
    const response = await detail();
    expect(response.latest_answer?.question_id).toBe(response.latest_question_status?.question_id);
    expect(response.latest_answer?.answer).toBe('Answer q1');
    expect(response.latest_question_status?.read_by_agent_at).toBeNull();
  });

  it('keeps an answer after an agent has read it', async () => {
    answer('q1', EPIC, '2026-12-11T12:00:00Z', {
      readAt: '2026-12-11T12:05:00Z',
    });
    const response = await detail();
    expect(response.latest_answer).toMatchObject({ question_id: 'q1', answer: 'Answer q1' });
    expect(response.latest_question_status?.question_id).toBe('q1');
    expect(response.latest_question_status?.read_by_agent_at).toBe('2026-12-11T12:05:00Z');
  });

  it('skips a withdrawn newer answer and falls back to the next newest', async () => {
    answer('q1', EPIC, '2026-12-11T12:00:00Z');
    answer('q2', EPIC, '2026-12-12T12:00:00Z', {
      withdrawnAt: '2026-12-12T12:05:00Z',
    });
    const response = await detail();
    expect(response.latest_answer?.question_id).toBe('q1');
    expect(response.latest_question_status?.question_id).toBe('q1');
  });

  it('does not expose the answer field on a ticket', async () => {
    answer('q-ticket', TICKET, '2026-12-11T12:00:00Z');
    expect((await detail(TICKET)).latest_answer).toBeUndefined();
  });
});
