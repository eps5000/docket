// DKT-833 reviewer reproduction from 4a01502d.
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
it('conflicting drive paths of the same local instance cannot assign an unrelated turn', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'branch-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const roots = { claude: join(root, 'claude'), codex: join(root, 'codex') };
  for (const d of Object.values(roots)) mkdirSync(d);
  const workspace = 'c:/fr-456',
    path = 'c:/fr-456/fr-123';
  const repo = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';
  const local = (path: string, branch: string | null, instanceId: string) => ({
    id: repo + '::' + path,
    path,
    branch,
    hostId: 'local',
    identity: { executionHostId: 'local', instanceId },
  });
  const seed = local(workspace, null, 'instance_88888888');
  const child = local(path, 'refs/heads/owner/fr-123-fix', 'instance_12345678');
  const first = { ...child, path: 'c:/one/fr-123' };
  const second = { ...child, path: 'c:/two/fr-123' };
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
      ['FR-456', 'FR'],
    ]),
  };
  for (const rows of [
    [seed, child],
    [seed, first],
    [seed, child, first],
    [seed, first, second],
    [seed, second, first],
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
    const coherent = rows.includes(child) && rows.length === 2;
    if (coherent) {
      expect.soft(assigned).toEqual([{ project_key: 'FR', item_id: 'FR-123', link: 'ticket' }]);
      expect.soft(body.outside_totals).toEqual([]);
    } else {
      expect.soft(assigned).toEqual([]);
      expect.soft(body.records).toEqual([]);
      expect.soft(body.outside_totals).toMatchObject([{ responses: 1, output: 5 }]);
    }
    // DKT-833 note 310912: even one coherent plus one mismatched row is incomplete.
    expect.soft(body.run?.coverage_complete).toBe(coherent);
  }
});
