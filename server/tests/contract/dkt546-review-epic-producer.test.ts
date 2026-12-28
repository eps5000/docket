import { afterEach, beforeEach, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const id = 'RCP-1';
const producer = 'review-producer';
const sql = () => h.server.runtime.db.sqlite;
const version = () =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const packet = () => sql().prepare('SELECT * FROM packets WHERE item_id = ?').get(id);
const claim = { id, agent_label: producer };

beforeEach(async () => {
  h = await startHarness();
  expectOk(await h.call('update_item', { id, expected_version: version(), producer }));
});
afterEach(async () => h.close());

async function review(parked: boolean) {
  if (parked) {
    const branch = 'old/review';
    const run_id = expectOk(
      await h.call('claim_lead', { ...claim, branch, workspace: { path: '/work/review', branch } }),
    ).structured.run_id;
    expectOk(await h.call('park_run', { run_id, reason: 'Waiting for owner review' }));
    h.server.clock.advance(121 * 60_000);
    sql()
      .prepare("UPDATE projects SET repo_path='C:/repo',main_branch='main' WHERE key='RCP'")
      .run();
    const scan_id = 'scan546';
    const rt = h.server.runtime;
    rt.services.sync.ingest(rt.write, 'worktrees', {
      records: [
        {
          key: `tree:RCP:${scan_id}:/work/review`,
          kind: 'tree',
          project: 'RCP',
          scan_id,
          path: '/work/review',
          branch,
          head: 'a'.repeat(40),
          is_main: false,
          locked: false,
          read: 'ok',
          uncommitted_files: 0,
          unpushed_commits: 0,
          merged: false,
          last_git_at: null,
        },
        {
          key: `scan:RCP:${scan_id}`,
          kind: 'scan',
          project: 'RCP',
          scan_id,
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
  const now = h.server.runtime.clock().toISOString();
  sql().prepare("UPDATE items SET status='review' WHERE id=?").run(id);
  sql()
    .prepare(
      "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at) VALUES ('pkt_546',?,1,'original',?,'open',?,?)",
    )
    .run(id, producer, now, now);
  sql().prepare("DELETE FROM links WHERE to_id='RCP-16' AND type='blocks'").run();
  sql()
    .prepare("UPDATE items SET type='Bug',status='ready',from_review=? WHERE id='RCP-16'")
    .run(JSON.stringify({ item_id: id, round: 1, hr_item_id: 'hr_546' }));
}

it.each(['claim', 'takeover', 'explicit takeover', 'owner handoff'])(
  'preserves the open round on %s and lets a worker claim its Bug',
  async (route) => {
    await review(route !== 'claim');
    const original = packet();
    if (route === 'explicit takeover') {
      const run_id = expectOk(await h.call('claim_lead', { id: 'RCP-2', agent_label: producer }))
        .structured.run_id;
      expectOk(
        await h.call('release_lead', {
          id,
          run_id,
          take_over: true,
          reason: 'Recover parked producer',
        }),
      );
      expect(packet()).toEqual(original);
    }
    if (route === 'owner handoff') {
      const rt = h.server.runtime;
      const { result } = rt.write.run(
        { actor: OWNER_ACTOR, operation: 'items.handoffEpic', args: {} },
        (w) => rt.services.runs.ownerHandoffEpic(w, { id, expected_version: version() }),
      );
      expect(result).toMatchObject({ status: 'review', lead: null });
      expect(packet()).toEqual(original);
    }
    expect(
      expectOk(await h.call('claim_lead', claim, route === 'owner handoff' ? h.b : h.a)).structured
        .item,
    ).toMatchObject({
      status: 'review',
    });
    expect(packet()).toEqual(original);
    expectOk(
      await h.call('claim_lead', { id: 'RCP-16', agent_label: 'bug-worker', producer }, h.b),
    );
    expect(packet()).toEqual(original);
  },
);

it('refuses a copied producer name from another connection', async () => {
  await review(false);
  expectToolError(await h.call('claim_lead', claim, h.b), 'forbidden');
});
