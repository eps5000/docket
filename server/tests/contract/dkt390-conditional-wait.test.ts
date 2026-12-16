import { afterEach, describe, expect, it, vi } from 'vitest';
import { startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const target = 'a'.repeat(40);
const newer = 'b'.repeat(40);
const unrelated = 'c'.repeat(40);

describe('DKT-390 conditional waits', () => {
  it('reports an exact production commit or a changed running commit, and ignores an unchanged one', async () => {
    h = await startHarness();
    const runtime = h.server.runtime as typeof h.server.runtime & { appCommit: string | null };
    runtime.appCommit = target;
    const exact = await h.server.request(
      `/agent/changes/wait?until_production=${target}&timeout_s=0&format=text`,
    );
    expect(exact.status).toBe(200);
    expect(await exact.text()).toContain(`changed server_commit=${target}`);

    runtime.appCommit = unrelated;
    const waiting = await h.server.request(
      `/agent/changes/wait?until_production=${target}&since_commit=${unrelated}&timeout_s=0&format=text`,
    );
    expect(waiting.status).toBe(200);
    expect(await waiting.text()).toContain(`timeout server_commit=${unrelated}`);

    runtime.appCommit = newer;
    const bumped = await h.server.request(
      `/agent/changes/wait?until_production=${target}&since_commit=${unrelated}&timeout_s=0&format=text`,
    );
    expect(bumped.status).toBe(200);
    expect(await bumped.text()).toContain(`changed server_commit=${newer}`);
  });

  it('resumes a production wait after the old server closes', async () => {
    h = await startHarness();
    const runtime = h.server.runtime as typeof h.server.runtime & { appCommit: string | null };
    runtime.appCommit = unrelated;
    const pending = h.server.request(
      `/agent/changes/wait?until_production=${target}&since_commit=${unrelated}&timeout_s=20`,
    );
    await vi.waitFor(() => expect(runtime.changes.size).toBe(1));
    runtime.changes.close();
    expect((await pending).status).toBe(503);
    runtime.appCommit = newer;
    const resumed = await h.server.request(
      `/agent/changes/wait?until_production=${target}&since_commit=${unrelated}&timeout_s=0&format=text`,
    );
    expect(await resumed.text()).toContain(`changed server_commit=${newer}`);
  });

  it('pins the current packet and wakes on its decision after a reconnect', async () => {
    h = await startHarness();
    const sql = h.server.runtime.db.sqlite;
    const now = new Date().toISOString();
    sql
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_dkt390', 'RCP-14', 1, 'hash', 'test', 'open', ?, ?)",
      )
      .run(now, now);

    const first = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&timeout_s=0&format=text',
    );
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('timeout decision_ref=pkt_dkt390');

    sql.prepare("UPDATE packets SET state = 'decided' WHERE id = 'pkt_dkt390'").run();
    const resumed = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&decision_ref=pkt_dkt390&timeout_s=0&format=text',
    );
    expect(resumed.status).toBe(200);
    expect(await resumed.text()).toContain('changed decision_ref=pkt_dkt390');
    const again = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&decision_ref=pkt_dkt390&timeout_s=0&format=text',
    );
    expect(await again.text()).toContain('changed decision_ref=pkt_dkt390');
  });

  it('pins an open question and resumes after its answer', async () => {
    h = await startHarness();
    const sql = h.server.runtime.db.sqlite;
    const now = new Date().toISOString();
    sql
      .prepare(
        "INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES ('q_wait390','RCP-14','Owner choice?','test',?,?)",
      )
      .run(now, now);
    const first = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&timeout_s=0&format=text',
    );
    expect(await first.text()).toContain('timeout decision_ref=q_wait390');
    // DKT-662: with several questions on, a saved answer is given once it is ready
    // (DKT-650); this one is, as an answer sent alone would be.
    sql
      .prepare(
        "UPDATE questions SET answer = 'yes', answered_at = ?, answer_ready_at = ? WHERE id = 'q_wait390'",
      )
      .run(now, now);
    const resumed = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&decision_ref=q_wait390&timeout_s=0&format=text',
    );
    expect(await resumed.text()).toContain('changed decision_ref=q_wait390');
  });

  // DKT-650 closed DKT-400's gap as far as a wait without a run can: it waits for every
  // needed answer of the item, not for one pinned question (dkt306-delivery.test.ts).
  it('waits for the item, not one question, when an unread answer is there too', async () => {
    h = await startHarness();
    const sql = h.server.runtime.db.sqlite;
    const now = new Date().toISOString();
    sql
      .prepare(
        `INSERT INTO questions (id,item_id,text,asked_by,answer,answered_at,created_at,updated_at)
       VALUES ('q_ready390','RCP-14','First choice?','test','Yes',?,?,?)`,
      )
      .run(now, now, now);
    sql
      .prepare(
        `INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at)
       VALUES ('q_open390','RCP-14','Second choice?','test',?,?)`,
      )
      .run(now, now);
    const result = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&timeout_s=0&format=text',
    );
    expect(result.status).toBe(200);
    expect(await result.text()).toMatch(/^timeout decision_ref=RCP-14_[0-9]+\n$/);
  });

  it('keeps an unpinned item wait on an open packet despite an unread answer', async () => {
    h = await startHarness();
    const sql = h.server.runtime.db.sqlite;
    const now = new Date().toISOString();
    sql
      .prepare(
        `INSERT INTO questions (id,item_id,text,asked_by,answer,answered_at,answer_ready_at,created_at,updated_at)
       VALUES ('q_ready_packet390','RCP-14','First choice?','test','Yes',?,?,?,?)`,
      )
      // DKT-662: ready, as the unread answer this test means (DKT-650); one that isn't
      // yet keeps the wait on the item.
      .run(now, now, now, now);
    sql
      .prepare(
        `INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at)
       VALUES ('pkt_open390', 'RCP-14', 1, 'hash', 'test', 'open', ?, ?)`,
      )
      .run(now, now);
    const result = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&timeout_s=0&format=text',
    );
    expect(result.status).toBe(200);
    expect(await result.text()).toContain('timeout decision_ref=pkt_open390');
  });

  it('exposes the same bounded condition through the MCP wait tool', async () => {
    h = await startHarness();
    const runtime = h.server.runtime as typeof h.server.runtime & { appCommit: string | null };
    runtime.appCommit = target;
    const result = await h.call('get_changes', { until: `production:${target}`, wait_s: 1 });
    expect(result.structuredContent).toMatchObject({ events: [] });
    expect(result.structuredContent?.wait_result).toContain(`changed server_commit=${target}`);
  });

  it('labels the documented synced linear-main fallback only when both merge positions are known', async () => {
    h = await startHarness();
    const runtime = h.server.runtime as typeof h.server.runtime & { appCommit: string | null };
    runtime.appCommit = newer;
    const sql = runtime.db.sqlite;
    const now = new Date().toISOString();
    const insert = sql.prepare(
      `INSERT INTO github_prs
       (id,repo,number,title,head_branch,state,merged_sha,base_branch,default_branch,merged_at,ci,opened_at,remote_updated_at,created_at,updated_at)
       VALUES (?,?,?,?,?,'merged',?,'main','main',?,'passed',?,?,?,?)`,
    );
    insert.run(
      'example/repo#1',
      'example/repo',
      1,
      'Target',
      'target',
      target,
      '2026-01-01T00:00:00Z',
      now,
      now,
      now,
      now,
    );
    insert.run(
      'example/repo#2',
      'example/repo',
      2,
      'Running',
      'running',
      newer,
      '2026-01-02T00:00:00Z',
      now,
      now,
      now,
      now,
    );
    const included = await h.server.request(
      `/agent/changes/wait?until_production=${target}&timeout_s=0&format=text`,
    );
    expect(await included.text()).toContain('linear_main=yes');
    const unknown = await h.server.request(
      `/agent/changes/wait?until_production=${unrelated}&timeout_s=0&format=text`,
    );
    expect(await unknown.text()).toContain('linear_main=unknown');
  });
});
