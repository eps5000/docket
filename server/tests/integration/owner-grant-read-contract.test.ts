import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { itemActivityPageResponse, itemDetailResponse, needsYouResponse } from '@docket/shared';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { createTestServer, type TestServer } from './harness.js';

let s: TestServer;
beforeEach(() => {
  s = createTestServer();
  loadSampleSeed(s.runtime.db, { now: s.clock.now(), docsDir: s.runtime.config.paths.docs });
});
afterEach(() => s.cleanup());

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
const gap = {
  kind: 'action',
  operation: 'install',
  target: 'host:synthetic',
  environment: 'test',
  role: 'agent',
  uncovered_field: 'target',
};
async function detail() {
  const response = await s.request('/api/items/RCP-17');
  expect(response.status).toBe(200);
  return itemDetailResponse.parse(await response.json());
}

describe('owner read projections', () => {
  it('keeps the stored typed gap on item and Needs You reads while legacy stays untyped', async () => {
    const sql = s.runtime.db.sqlite;
    const now = s.clock.now().toISOString();
    sql
      .prepare(
        `INSERT INTO questions (id,item_id,text,asked_by,form,created_at,updated_at)
      VALUES ('qst_dkt147','RCP-17','Proceed?','agent',?,?,?)`,
      )
      .run(JSON.stringify({ ...form, gap }), now, now);
    expect((await detail()).question_form?.gap).toEqual(gap);
    const needsResponse = await s.request('/api/needs-you?scope=RCP');
    const needs = needsYouResponse.parse(await needsResponse.json());
    const question = needs.for_you_now.find(
      (r) => r.kind === 'question' && r.question_id === 'qst_dkt147',
    );
    expect(question?.kind).toBe('question');
    if (question?.kind !== 'question') throw new Error('Question missing from Needs You');
    expect(question.form?.gap).toEqual(gap);
    sql
      .prepare('UPDATE questions SET form = ? WHERE id = ?')
      .run(JSON.stringify({ ...form, gap: { ...gap, target: '*' } }), 'qst_dkt147');
    expect((await detail()).question_form?.gap).toBeUndefined();
    sql
      .prepare('UPDATE questions SET form = ? WHERE id = ?')
      .run(JSON.stringify(form), 'qst_dkt147');
    expect((await detail()).question_form?.gap).toBeUndefined();
  });

  it('reports pending, attempts, acknowledgment and one-time delivery independently', async () => {
    const sql = s.runtime.db.sqlite;
    const now = s.clock.now().toISOString();
    sql
      .prepare(
        `INSERT INTO questions (id,item_id,text,asked_by,answer,answered_at,created_at,updated_at)
      VALUES ('qst_dkt147','RCP-17','Proceed?','agent','Private answer',?,?,?)`,
      )
      .run(now, now, now);
    expect((await detail()).latest_question_status).toMatchObject({
      question_id: 'qst_dkt147',
      relay_state: 'none',
      delivered_at: null,
    });
    sql
      .prepare(
        `INSERT INTO question_relays (id,question_id,coordinator,state,attempt_count,version,created_at,updated_at)
      VALUES ('qrl_dkt147','qst_dkt147','named-coordinator','pending',0,1,?,?)`,
      )
      .run(now, now);
    expect((await detail()).latest_question_status).toMatchObject({
      coordinator: 'named-coordinator',
      relay_state: 'pending',
      relay_attempt_count: 0,
      read_by_agent_at: null,
    });
    sql.prepare("UPDATE question_relays SET attempt_count=2 WHERE id='qrl_dkt147'").run();
    expect((await detail()).latest_question_status).toMatchObject({
      relay_state: 'attempted',
      relay_attempt_count: 2,
      delivered_at: null,
    });
    sql
      .prepare(
        "UPDATE question_relays SET state='acknowledged',acknowledged_at=? WHERE id='qrl_dkt147'",
      )
      .run(now);
    expect((await detail()).latest_question_status).toMatchObject({
      relay_state: 'acknowledged',
      relay_acknowledged_at: now,
      delivered_at: null,
    });
    sql.prepare("UPDATE questions SET read_by_agent_at=? WHERE id='qst_dkt147'").run(now);
    expect((await detail()).latest_question_status).toMatchObject({
      relay_state: 'acknowledged',
      delivered_at: now,
      read_by_agent_at: now,
    });
    expect(JSON.stringify((await detail()).latest_question_status)).not.toContain('Private answer');
  });

  it('allowlists grant choice provenance on the first and cursor activity pages', async () => {
    const sql = s.runtime.db.sqlite;
    const now = s.clock.now().toISOString();
    const insert =
      sql.prepare(`INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id)
      VALUES (?,'agent','RCP','RCP-17',?,?,?,?)`);
    const choice = JSON.stringify({
      grant_id: 'grt_SYNTHETIC',
      grant_version: 2,
      reason_code: 'fit',
      target: 'private-target',
      answer: 'private-answer',
      reservation_id: 'private-path',
    });
    insert.run(now, 'grant.choice_recorded', 'Recorded delegated choice', choice, 'choice-1');
    for (let i = 0; i < 205; i++)
      insert.run(now, 'note.added', `padding ${i}`, '{}', `padding-${i}`);
    const first = await detail();
    expect(first.activity[0]?.grant_choice).toBeUndefined();
    const response = await s.request(
      `/api/items/RCP-17/activity?cursor=${first.activity.at(-1)!.cursor}&limit=20`,
    );
    const page = itemActivityPageResponse.parse(await response.json());
    const row = page.activity.find((event) => event.type === 'grant.choice_recorded');
    expect(row?.grant_choice).toEqual({
      grant_id: 'grt_SYNTHETIC',
      grant_version: 2,
      reason_code: 'fit',
    });
    expect(JSON.stringify(row)).not.toMatch(/private-target|private-answer|private-path/);
  });
});
