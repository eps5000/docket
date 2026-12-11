import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN } from '../integration/harness.js';
import * as workflowEngine from '../../src/domain/workflow/engine.js';

const KEY = 'test-host-capability-at-least-thirty-two-chars';
const ITEM = 'RCP-17';
const PATH = 'C:/w/rcp-17-recovery';
const BRANCH = 'u/rcp-17-recovery';
const SHA = 'a'.repeat(40);
let h: ContractHarness;
let releasedProof: string | undefined;

beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: KEY, DOCKET_ENGINE_WRITES: 'build' } });
  h.server.runtime.db.sqlite
    .prepare('UPDATE items SET epic_id = NULL, status = ? WHERE id = ?')
    .run('ready', ITEM);
  h.server.runtime.db.sqlite
    .prepare('DELETE FROM links WHERE to_id = ? AND type = ?')
    .run(ITEM, 'blocks');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const sql = () => h.server.runtime.db.sqlite;
const runId = (result: Awaited<ReturnType<ContractHarness['call']>>) =>
  (expectOk(result).structured as { run_id: string }).run_id;
const release = (key?: string, headers: Record<string, string> = {}, id = ITEM) =>
  h.server.app.request(`${ORIGIN}/agent/standalone-lead-release`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key ? { 'x-docket-host-capability': key } : {}),
      ...headers,
    },
    body: JSON.stringify({ id, reason: 'Lost MCP session.' }),
  });

const snapshot = (id: string) => ({
  item: sql().prepare('SELECT status, version FROM items WHERE id = ?').get(id),
  runs: sql().prepare('SELECT state, end_reason FROM runs WHERE item_id = ? ORDER BY id').all(id),
  events: sql().prepare('SELECT count(*) AS n FROM events WHERE item_id = ?').get(id),
});

function cleanHostFacts(uncommitted = 0, unpushed = 0) {
  const rt = h.server.runtime;
  sql()
    .prepare("UPDATE projects SET repo_path = 'C:/repo', main_branch = 'main' WHERE key = 'RCP'")
    .run();
  const scanId = `scan226-${Math.random().toString(36).slice(2)}`;
  rt.services.sync.ingest(rt.write, 'worktrees', {
    records: [
      {
        key: `tree:RCP:${scanId}:${PATH}`,
        kind: 'tree',
        project: 'RCP',
        scan_id: scanId,
        path: PATH,
        branch: BRANCH,
        head: SHA,
        is_main: false,
        locked: false,
        read: 'ok',
        uncommitted_files: uncommitted,
        unpushed_commits: unpushed,
        merged: false,
        last_git_at: null,
      },
      {
        key: `scan:RCP:${scanId}`,
        kind: 'scan',
        project: 'RCP',
        scan_id: scanId,
        repo_path: 'C:/repo',
        main_branch: 'main',
        status: 'ok',
        complete: true,
        tree_count: 1,
        checked_at: rt.clock().toISOString(),
        main_path: null,
      },
    ] as unknown as { key: string }[],
    run: { ok: true, interval_ms: 180_000 },
  });
}

async function claimHolder(epicChild = false, resume = false) {
  if (epicChild) sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = ?").run(ITEM);
  const claim = await h.call(
    'claim_lead',
    {
      id: ITEM,
      agent_label: 'rcp-17-implementer',
      ...(resume ? { resume_capability: true } : {}),
      branch: BRANCH,
      workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
    },
    h.b,
  );
  const old = runId(claim);
  releasedProof = (claim as { _meta?: Record<string, string> })._meta?.['docket/run_resume_token'];
  expectOk(
    await h.call(
      'report_commit',
      { id: ITEM, sha: SHA, branch: BRANCH, pushed: true, run_id: old },
      h.b,
    ),
  );
  return old;
}

describe('DKT-226 standalone lead recovery', () => {
  it('releases a stale lead with host proof, then the same label reclaims without its old MCP session ID (DKT-348)', async () => {
    const old = await claimHolder(false, true);
    expect(releasedProof).toEqual(expect.any(String));
    sql()
      .prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?')
      .run(new Date(h.server.clock.now().getTime() + 4 * 60 * 60_000).toISOString(), old);
    const session = (
      sql().prepare('SELECT session_id FROM runs WHERE id = ?').get(old) as { session_id: string }
    ).session_id;
    await h.server.runtime.mcp.close();
    expect(h.server.runtime.mcp.hasStream(session)).toBe(false);
    cleanHostFacts();
    const tooRecent = await release(KEY);
    expect(tooRecent.status).toBe(409);
    expect(
      ((await tooRecent.json()) as { error: { details: { failed: string[] } } }).error.details
        .failed,
    ).toContain('recent_activity');
    h.server.clock.advance(121 * 60_000);
    cleanHostFacts();

    const response = await release(KEY);
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    expect(await response.json()).toMatchObject({ id: ITEM, released_run_id: old });
    expect(sql().prepare('SELECT state, end_reason FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'interrupted',
      end_reason: 'released',
    });
    expect(sql().prepare('SELECT resume_token_digest FROM runs WHERE id = ?').get(old)).toEqual({
      resume_token_digest: null,
    });
    expect(sql().prepare('SELECT status_pin FROM items WHERE id = ?').get(ITEM)).toEqual({
      status_pin: null,
    });
    const newClient = await h.connect({ name: 'codex-mcp-client', version: '0.50.0' });
    expectToolError(
      await h.call(
        'recover_run_session',
        {
          target_run_id: old,
          role: 'implementer',
          agent_label: 'rcp-17-implementer',
          resume_token: releasedProof,
          next_resume_token: 'a'.repeat(43),
        },
        newClient,
      ),
      'forbidden',
    );
    const next = runId(
      await h.call('claim_lead', { id: ITEM, agent_label: 'rcp-17-implementer' }, newClient),
    );
    expect(next).not.toBe(old);
  });

  it('refuses host release and a different agent while the lead is live', async () => {
    const old = await claimHolder();
    cleanHostFacts();
    const response = await release(KEY);
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { details: { failed: string[] } } };
    expect(body.error.details.failed).toContain('live_holder');
    expect(
      (
        sql()
          .prepare("SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'claim.rejected'")
          .get(ITEM) as { n: number }
      ).n,
    ).toBe(1);
    expectToolError(await h.call('claim_lead', { id: ITEM, agent_label: 'stranger' }), 'conflict');
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'open',
    });
  });

  it('rejects missing or mixed host credentials', async () => {
    await claimHolder();
    expect((await release()).status).toBe(403);
    expect((await release(KEY, { authorization: 'Bearer agent-token' })).status).toBe(403);
  });

  it('rejects a wrong host capability without changing the lead', async () => {
    await claimHolder();
    const before = snapshot(ITEM);
    expect((await release('wrong-host-capability-at-least-thirty-two-chars')).status).toBe(403);
    expect(snapshot(ITEM)).toEqual(before);
  });

  it('rejects an epic and tickets with no lead without mutation', async () => {
    const epicBefore = snapshot('RCP-1');
    expect((await release(KEY, {}, 'RCP-1')).status).toBe(400);
    expect(snapshot('RCP-1')).toEqual(epicBefore);
    const childBefore = snapshot('RCP-16');
    expect((await release(KEY, {}, 'RCP-16')).status).toBe(409);
    expect(snapshot('RCP-16')).toEqual(childBefore);
    const before = snapshot(ITEM);
    expect((await release(KEY)).status).toBe(409);
    expect(snapshot(ITEM)).toEqual(before);
  });

  it.each(['heartbeat', 'finish_run', 'release_lead'])(
    'lets a parked lead %s after its epic child becomes Done',
    async (action) => {
      const old = await claimHolder(true);
      expectOk(await h.call('park_run', { run_id: old, reason: 'Awaiting delivery.' }, h.b));
      sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ITEM);
      expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
        state: 'parked',
      });
      const original = workflowEngine.evaluate;
      vi.spyOn(workflowEngine, 'evaluate').mockImplementation((db, id, now, opts) => {
        const state = original(db, id, now, opts);
        return id === ITEM ? { ...state, phase: 'closed' } : state;
      });
      const result =
        action === 'heartbeat'
          ? await h.call('heartbeat', { run_id: old, note: 'Closing after Done.' }, h.b)
          : action === 'finish_run'
            ? await h.call('finish_run', { run_id: old, result: 'finished', summary: 'Done.' }, h.b)
            : await h.call('release_lead', { id: ITEM, run_id: old, reason: 'Done.' }, h.b);
      expectOk(result);
      expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ITEM)).toEqual({
        status: 'done',
      });
    },
  );

  it('keeps the epic phase gate for other writes on a parked Done child', async () => {
    const old = await claimHolder(true);
    expectOk(await h.call('park_run', { run_id: old, reason: 'Awaiting delivery.' }, h.b));
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ITEM);
    const original = workflowEngine.evaluate;
    vi.spyOn(workflowEngine, 'evaluate').mockImplementation((db, id, now, opts) => {
      const state = original(db, id, now, opts);
      return id === ITEM ? { ...state, phase: 'closed' } : state;
    });
    expectToolError(
      await h.call('add_note', { id: ITEM, run_id: old, text: 'Unrelated write.' }, h.b),
      'epic_not_ready',
    );
    expectToolError(
      await h.call('start_run', { id: ITEM, parent_run_id: old, agent_label: 'new-worker' }, h.a),
      'epic_not_ready',
    );
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'parked',
    });
  });

  it('releases a stale Done epic child with host proof and keeps live and dirty refusals', async () => {
    const old = await claimHolder(true);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ITEM);
    cleanHostFacts();
    let response = await release(KEY);
    expect(response.status).toBe(409);
    expect(
      ((await response.json()) as { error: { details: { failed: string[] } } }).error.details
        .failed,
    ).toContain('live_holder');
    expectOk(await h.call('park_run', { run_id: old, reason: 'Stale.' }, h.b));
    h.server.clock.advance(121 * 60_000);
    cleanHostFacts(1, 0);
    response = await release(KEY);
    expect(response.status).toBe(409);
    expect(
      ((await response.json()) as { error: { details: { failed: string[] } } }).error.details
        .failed,
    ).toContain('dirty_worktree');
    cleanHostFacts();
    response = await release(KEY);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: ITEM, released_run_id: old });
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ITEM)).toEqual({
      status: 'done',
    });
  });

  it('preserves the DKT-158 silence, worktree, Review and packet refusals', async () => {
    const old = await claimHolder();
    expectOk(await h.call('park_run', { run_id: old, reason: 'MCP kernel lost.' }, h.b));
    cleanHostFacts();
    let response = await release(KEY);
    expect(response.status).toBe(409);
    expect(
      ((await response.json()) as { error: { details: { failed: string[] } } }).error.details
        .failed,
    ).toContain('recent_activity');

    h.server.clock.advance(121 * 60_000);
    cleanHostFacts(1, 0);
    response = await release(KEY);
    expect(response.status).toBe(409);
    expect(
      ((await response.json()) as { error: { details: { failed: string[] } } }).error.details
        .failed,
    ).toEqual(['dirty_worktree']);

    cleanHostFacts(0, 0);
    sql().prepare('UPDATE items SET status = ? WHERE id = ?').run('review', ITEM);
    response = await release(KEY);
    expect(response.status).toBe(409);
    expect(
      ((await response.json()) as { error: { details: { failed: string[] } } }).error.details
        .failed,
    ).toContain('in_review');

    sql().prepare('UPDATE items SET status = ? WHERE id = ?').run('progress', ITEM);
    sql()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_226', ?, 1, 'abc', 'codex', 'open', ?, ?)",
      )
      .run(ITEM, h.server.clock.now().toISOString(), h.server.clock.now().toISOString());
    response = await release(KEY);
    expect(response.status).toBe(409);
    expect(
      ((await response.json()) as { error: { details: { failed: string[] } } }).error.details
        .failed,
    ).toContain('open_packet');
    sql().prepare("DELETE FROM packets WHERE id = 'pkt_226'").run();
    expect((await release(KEY)).status).toBe(200);
  });
});
