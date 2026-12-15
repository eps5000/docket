/**
 * A worker that goes silent, so that another agent can take its item over
 * (DKT-550, DKT-649). Everything goes through MCP and the worktree scan.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { expectOk, type ContractHarness } from './harness.js';

export const EPIC = 'RCP-1';
export const TICKET = 'RCP-16';
export const PRODUCER = 'rcp-1-producer';
const PATH = 'C:/w/dkt-550-answer';
const BRANCH = 'u/rcp-16-answer';
const SHA = 'a'.repeat(40);
export const MIN = 60_000;

/** The epic names its producer and nothing blocks its ticket. The test itself makes that Ready. */
export async function producerAndWorker(h: ContractHarness) {
  const sql = h.server.runtime.db.sqlite;
  sql.prepare("DELETE FROM links WHERE to_id = ? AND type = 'blocks'").run(TICKET);
  const { version } = sql.prepare('SELECT version FROM items WHERE id = ?').get(EPIC) as {
    version: number;
  };
  expectOk(
    await h.call('update_item', { id: EPIC, expected_version: version, producer: PRODUCER }),
  );
}

export async function claimBranch(
  h: ContractHarness,
  id: string,
  agent_label: string,
  client: Client,
): Promise<string> {
  const result = await h.call(
    'claim_lead',
    {
      id,
      agent_label,
      branch: BRANCH,
      workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
    },
    client,
  );
  return String(expectOk(result).structured.run_id);
}

/** The old agent parks with its work pushed and clean, then is silent past the takeover time. */
export async function goSilent(h: ContractHarness, id: string, run_id: string) {
  expectOk(
    await h.call('report_commit', { id, sha: SHA, branch: BRANCH, pushed: true, run_id }, h.b),
  );
  expectOk(await h.call('heartbeat', { run_id, workspace: { dirty: false } }, h.b));
  expectOk(await h.call('park_run', { run_id, reason: 'Waiting for the owner.' }, h.b));
  h.server.clock.advance(120 * MIN + MIN);
  const rt = h.server.runtime;
  rt.db.sqlite
    .prepare("UPDATE projects SET repo_path = 'C:/repo', main_branch = 'main' WHERE key = 'RCP'")
    .run();
  rt.services.sync.ingest(rt.write, 'worktrees', {
    records: [
      {
        key: `tree:RCP:scan550:${PATH}`,
        kind: 'tree',
        project: 'RCP',
        scan_id: 'scan550',
        path: PATH,
        branch: BRANCH,
        head: SHA,
        is_main: false,
        locked: false,
        read: 'ok',
        uncommitted_files: 0,
        unpushed_commits: 0,
        merged: false,
        last_git_at: null,
      },
      {
        key: 'scan:RCP:scan550',
        kind: 'scan',
        project: 'RCP',
        scan_id: 'scan550',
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
