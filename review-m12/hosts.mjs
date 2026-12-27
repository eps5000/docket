import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import * as source from '../tools/docket-sync/sources/usage.mjs';
import { deliver, deliveryKey } from '../tools/docket-sync/sources/usage-outside.mjs';
const root = mkdtempSync(join(tmpdir(), 'hosts-'));
const roots = { claude: join(root, 'claude'), codex: join(root, 'codex') };
const seed = 'c:/registered',
  child = 'c:/elsewhere/fr-123',
  repo = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';
const runtime = 'runtime:00000000-0000-4000-8000-000000000001',
  ssh = 'ssh:orchard';
const row = (path, hostId = 'local', identity = true) => ({
  path,
  id: repo + '::' + path,
  hostId,
  branch: null,
  ...(identity ? { identity: { executionHostId: hostId } } : {}),
});
const settings = {
  enabled: true,
  workspaces: [seed],
  orca_worktrees: true,
  session_check: null,
};
const failures = [];
try {
  for (const dir of Object.values(roots)) mkdirSync(dir);
  writeFileSync(
    join(roots.claude, 'response.jsonl'),
    JSON.stringify({
      type: 'assistant',
      sessionId: 'local-fixture',
      timestamp: new Date().toISOString(),
      cwd: child + '/src',
      message: { id: 'turn', usage: { input_tokens: 3, output_tokens: 5 } },
    }) + '\n',
  );
  for (const [name, worktrees, expected, ambiguous = false] of [
    ['local control', [row(seed), row(child)], child],
    ['no child', [row(seed)], null],
    ['paired both', [row(seed), row(child, runtime)], null],
    ['paired host only', [row(seed), row(child, runtime, false)], null],
    ['paired seed', [row(seed, runtime), row(child)], null],
    // Producer ruling 307835. Hold path fixed and vary only the repository.
    [
      'distinct IDs',
      [
        row(seed),
        { ...row(child, runtime), id: 'bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb::' + child },
        row(child),
      ],
      child,
    ],
    ['same ID', [row(seed), row(child, runtime), row(child)], null],
    ['undeclared SSH', [row(seed), row(child, 'ssh:unknown')], null, true],
    [
      'contradictory SSH',
      [row(seed), { ...row(child, ssh), identity: { executionHostId: 'local' } }],
      null,
      true,
    ],
    ['SSH child', [row(seed), row(child, ssh)], null],
    ['SSH seed', [row(seed, ssh), row(child)], null],
    ['SSH only', [row(seed, ssh), row(child, ssh)], null],
    [
      'separate repositories',
      [
        { ...row(seed), id: 'bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb::' + seed },
        row(seed, ssh),
        row(child, ssh),
      ],
      null,
    ],
  ]) {
    const hostScope = {
      hostIds: ['local', ssh],
      omittedHostIds: [runtime],
      omittedHostSelectors: [{ hostId: runtime, selector: '--environment box' }],
    };
    const orcaReply = {
      ok: true,
      result: {
        hostScope,
        worktrees,
        totalCount: worktrees.length,
        truncated: false,
      },
    };
    const posts = [],
      logs = [];
    const result = await source.collect(
      { settings, log: (...args) => logs.push(args) },
      { roots, orcaReply },
    );
    await deliver({
      source,
      key: deliveryKey(source, result),
      settings,
      size: 200,
      capabilities: { usageRunMetadata: true },
      docket: { post: (_, body) => posts.push(body) },
    });
    const { records, outside_totals, run } = posts[0];
    const workspace = records[0]?.workspace ?? null;
    const rejected = logs.some(([code]) => code === 'usage_registration_ambiguous');
    console.log(
      name,
      workspace,
      records.length,
      outside_totals.length,
      run.coverage_complete,
      rejected,
    );
    if (
      workspace !== expected ||
      outside_totals.length !== (expected ? 0 : 1) ||
      ambiguous !== rejected ||
      run.coverage_complete !== !ambiguous ||
      (name.startsWith('paired') && rejected)
    )
      failures.push(name);
    assert(!JSON.stringify([posts, logs]).includes(runtime));
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
assert.deepEqual(failures, []);
