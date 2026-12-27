import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { UsageSyncBody } from '@docket/shared';

const load = (name: string) =>
  import(
    /* @vite-ignore */ new URL(
      '../../../tools/docket-sync/sources/' + name + '.mjs',
      import.meta.url,
    ).href
  );
const usage = await load('usage');
const { deliver, deliveryKey } = await load('usage-outside');

const local = 'local';
const remote = 'runtime:aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';
const ssh = 'ssh:orchard';
const other = 'unknown';
const repoA = '11111111-1111-4111-8111-111111111111';
const repoB = '22222222-2222-4222-8222-222222222222';
const parent = 'c:/registered';
const nested = parent + '/fr-123';
const unrelated = 'c:/elsewhere/fr-123';

// Independent BUILD_SPEC §5.34 oracle. These are the only consistent
// owner/identity pairs. No selector, path or repository can establish locality.
const hostCases = [
  ['local', local, [undefined, local]],
  ['paired', remote, [undefined, remote]],
  ['unknown', other, []],
  ['missing', undefined, []],
  ['covered SSH', ssh, [undefined, ssh]],
  ['undeclared SSH', 'ssh:unknown', []],
] as const;
const executions = [undefined, local, remote, other, ssh, 42] as const;
const omissions = [[], [remote], [ssh], [other]] as const;
const pages = ['complete', 'truncated', 'short', 'undercount'] as const;
const paths = [parent, nested, unrelated] as const;

// No impossible combinations: even inconsistent claims can arrive as JSON.
// Equal tests seed authority with a fixed local child. The other two test
// child authority with a fixed local seed. Also vary which row comes first.
function* cases() {
  for (const execution of executions)
    for (const path of paths)
      for (const repo of [repoA, repoB])
        for (const omitted of omissions)
          for (const page of pages)
            for (const reversed of [false, true])
              for (const duplicate of ['none', 'identical', 'conflicting'] as const)
                yield { execution, path, repo, omitted, page, reversed, duplicate };
}

it.for(hostCases)(
  'local attribution matrix: %s',
  { timeout: 30000 },
  async ([label, hostId, allowed], { onTestFinished }) => {
    const temp = mkdtempSync(join(tmpdir(), 'host-matrix-'));
    onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
    const rootsFor = (path: string) => {
      const claude = join(temp, path === nested ? 'nested' : 'elsewhere');
      mkdirSync(claude);
      writeFileSync(
        join(claude, 'turn.jsonl'),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'matrix-session',
          timestamp: new Date().toISOString(),
          cwd: path + '/src',
          message: { id: 'answer', usage: { input_tokens: 3, output_tokens: 5 } },
        }) + '\n',
      );
      return { claude, codex: join(temp, 'empty') };
    };
    const inside = rootsFor(nested),
      outside = rootsFor(unrelated);
    const settings = {
      enabled: true,
      workspaces: [parent],
      orca_worktrees: true,
      session_check: null,
    };
    let checked = 0;
    for (const scenario of cases()) {
      const { execution, path, repo, omitted, page, reversed, duplicate } = scenario;
      const complete =
        page === 'complete' &&
        omitted.every((id) => id === remote) &&
        allowed.some((value) => value === execution);
      const blocked = duplicate === 'conflicting' && label === 'local';
      const eligible = !blocked && complete && label === 'local' && repo === repoA;
      // The deepest eligible local root wins. A complete negative search
      // leaves the explicit parent only for its own descendants.
      const workspace = eligible
        ? path === parent
          ? unrelated
          : path
        : !blocked && complete && path === nested
          ? parent
          : null;
      const fixed = path === parent ? unrelated : parent;
      const worktrees: Array<{
        path: string;
        id: string;
        branch: string | null;
        hostId?: string;
        identity?: { executionHostId: unknown };
      }> = [
        { path: fixed, id: repoA + '::' + fixed, branch: null, hostId: local },
        {
          path,
          id: repo + '::' + path,
          branch: null,
          ...(hostId === undefined ? {} : { hostId }),
          ...(execution === undefined ? {} : { identity: { executionHostId: execution } }),
        },
      ];
      if (duplicate !== 'none') {
        worktrees.push({
          ...worktrees[1]!,
          branch: duplicate === 'identical' ? null : 'refs/heads/owner/fr-999-fix',
        });
      }
      if (reversed) worktrees.reverse();
      const result = {
        worktrees,
        hostScope: {
          hostIds: omitted.some((id) => id === ssh) ? [local] : [local, ssh],
          omittedHostIds: omitted,
        },
        truncated: page === 'truncated',
        totalCount: worktrees.length + (page === 'short' ? 1 : page === 'undercount' ? -1 : 0),
      };
      const events: string[] = [];
      const collected = await usage.collect(
        { settings, log: (event: string) => events.push(event) },
        {
          roots: path === nested ? inside : outside,
          orcaReply: { ok: true, result },
          limits: { chunkBytes: 1024 },
        },
      );
      const posts: UsageSyncBody[] = [];
      await deliver({
        source: usage,
        key: deliveryKey(usage, collected),
        settings,
        size: 200,
        capabilities: { usageRunMetadata: true },
        docket: { post: (_: string, body: UsageSyncBody) => posts.push(body) },
      });
      const message = JSON.stringify({ label, ...scenario });
      expect(posts, message).toMatchObject([
        {
          records: workspace ? [{ workspace, output: 5 }] : [],
          outside_totals: workspace ? [] : [{ responses: 1, output: 5 }],
          run: { coverage_complete: complete },
        },
      ]);
      expect(events.includes('usage_registration_ambiguous'), message).toBe(!complete);
      checked++;
    }
    expect(checked).toBe(6 * 3 * 2 * 4 * 4 * 2 * 3);
  },
);
