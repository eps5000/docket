// Run from server/tests/integration in the revision under test.
import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attribute } from '../../src/domain/usage.js';
import type { UsageSyncBody } from '@docket/shared';
const load = (name: string) =>
  import(
    /* @vite-ignore */ new URL(
      '../../../tools/docket-sync/sources/' + name + '.mjs',
      import.meta.url,
    ).href
  );
const source = await load('usage');
const { deliver, deliveryKey } = await load('usage-outside');
it('conflicting branches of the same local instance cannot assign an unrelated turn', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'branch-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const roots = { claude: join(root, 'claude'), codex: join(root, 'codex') };
  for (const d of Object.values(roots)) mkdirSync(d);
  const workspace = 'c:/registered',
    path = 'c:/elsewhere/fr-123';
  const repo = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';
  const local = (path: string, branch: string | null, instanceId: string) => ({
    id: repo + '::' + path,
    path,
    branch,
    hostId: 'local',
    identity: { executionHostId: 'local', instanceId },
  });
  const seed = local(workspace, null, 'instance_88888888');
  const latest = local(path, 'refs/heads/owner/fr-999-other', 'instance_12345678');
  const stale = local(path, 'refs/heads/owner/fr-123-fix', 'instance_12345678');
  const hostScope = {
    hostIds: ['local'],
    omittedHostIds: ['runtime:00000000-0000-4000-8000-000000000001'],
  };
  const settings = {
    enabled: true,
    workspaces: [workspace],
    session_check: null,
    orca_worktrees: true,
  };
  const at = new Date().toISOString();
  writeFileSync(
    join(roots.claude, 'test.jsonl'),
    JSON.stringify({
      type: 'assistant',
      timestamp: at,
      cwd: path + '/src',
      sessionId: 'fixture',
      message: { id: 'one', usage: { input_tokens: 3, output_tokens: 5 } },
    }) + '\n',
  );
  const links = {
    windows: new Map(),
    coordinators: new Map(),
    namedItems: new Map([
      ['FR-123', 'FR'],
      ['FR-999', 'FR'],
    ]),
  };
  for (const rows of [
    [seed, latest],
    [seed, latest, stale],
    [seed, stale, latest],
  ]) {
    const orcaReply = {
      ok: true,
      result: { truncated: false, totalCount: rows.length, hostScope, worktrees: rows },
    };
    const posts: UsageSyncBody[] = [];
    const result = await source.collect({ settings, log: () => {} }, { roots, orcaReply });
    await deliver({
      source,
      key: deliveryKey(source, result),
      settings,
      size: 200,
      capabilities: { usageRunMetadata: true },
      docket: { post: (_: string, body: UsageSyncBody) => posts.push(body) },
    });
    const body = posts[0]!;
    const assigned = body.records.map((r) => attribute(r, links));
    console.log(
      rows.map((r) => r.branch),
      assigned,
      body.outside_totals?.length,
      body.run?.coverage_complete,
    );
    expect.soft(assigned).toEqual([]);
    expect.soft(body.outside_totals).toMatchObject([{ responses: 1, output: 5 }]);
    if (rows.length === 3) expect.soft(body.run?.coverage_complete).toBe(false);
  }
});
