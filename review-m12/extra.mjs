import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import * as source from '../tools/docket-sync/sources/usage.mjs';
import { deliver, deliveryKey } from '../tools/docket-sync/sources/usage-outside.mjs';
const root = mkdtempSync(join(tmpdir(), 'axes-'));
const seed = 'c:/registered',
  nested = seed + '/fr-123',
  other = 'c:/elsewhere/fr-123',
  deep = nested + '/fr-456';
const repo = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa',
  foreign = 'bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb';
const runtime = 'runtime:00000000-0000-4000-8000-000000000001',
  ssh = 'ssh:orchard';
const scope = { hostIds: ['local', ssh], omittedHostIds: [runtime] };
const row = (path, claims = {}, id = repo, branch = null) => ({
  path,
  id: id + '::' + path,
  branch,
  ...claims,
});
const current = { hostId: 'local' };
const settings = { enabled: true, workspaces: [seed], orca_worktrees: true, session_check: null };
const rootsByCwd = new Map();
async function observe(cwd, rows, hostScope, patch = {}) {
  if (!rootsByCwd.has(cwd)) {
    const dir = join(root, String(rootsByCwd.size));
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'test.jsonl'),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'local-fixture',
        timestamp: new Date().toISOString(),
        cwd,
        message: { id: 'turn', usage: { input_tokens: 3, output_tokens: 5 } },
      }) + '\n',
    );
    rootsByCwd.set(cwd, { claude: dir, codex: join(root, 'empty') });
  }
  const posts = [],
    logs = [];
  const orcaReply = JSON.parse(
    JSON.stringify({
      ok: true,
      result: { hostScope, worktrees: rows, totalCount: rows.length, truncated: false, ...patch },
    }),
  );
  const result = await source.collect(
    { settings, log: (...args) => logs.push(args) },
    { roots: rootsByCwd.get(cwd), orcaReply },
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
  assert.equal(posts.length, 1);
  assert.equal(records.length + outside_totals.length, 1);
  assert.equal((records[0] ?? outside_totals[0]).output, 5);
  if (!records.length) assert.equal(outside_totals[0].responses, 1);
  return [
    records[0]?.workspace ?? null,
    outside_totals.length,
    run.coverage_complete,
    logs.some(([k]) => k === 'usage_registration_ambiguous'),
  ];
}

const failed = [];
const unc = (name) => ['', '', 'server', 'share', name].join(String.fromCharCode(92));
try {
  for (const [kind, hostScope, claims] of [
    ['hostless', {}, {}],
    ['SSH', scope, { hostId: ssh }],
    ['paired', scope, { hostId: runtime }],
  ]) {
    for (const [label, raw, embedded, valid] of [
      ['POSIX', '/srv/project', '/srv/project', true],
      ['POSIX normalized', '/srv/project', '/srv/./project', true],
      ['POSIX contradictory', '/srv/project', '/srv/other', false],
      ['POSIX relative embedded', '/srv/project', 'relative', false],
      ['UNC contradictory', unc('project'), unc('other'), false],
      ['UNC same', unc('project'), unc('project'), true],
      ['drive contradictory', 'c:/project', 'c:/other', false],
      ['drive normalized', 'c:/project', 'C:/./PROJECT', true],
      ['missing delimiter', '/srv/project', null, false],
      ['control in embedded', '/srv/project', '/srv/project' + String.fromCharCode(0), false],
    ]) {
      const candidate = {
        ...row(raw, claims),
        id: embedded === null ? repo : repo + '::' + embedded,
      };
      const actual = await observe(other, [candidate], hostScope);
      console.log(kind, label, JSON.stringify(actual));
      if (JSON.stringify(actual) !== JSON.stringify([null, 1, valid, !valid]))
        failed.push([kind, label]);
    }
  }
  for (const [kind, hostScope, rows, expected] of [
    ['local', scope, [row(seed, current)], seed],
    [
      'local plus remote with other ID',
      scope,
      [row(seed, current), row(seed, { hostId: ssh }, foreign)],
      seed,
    ],
    ['only SSH', scope, [row(seed, { hostId: ssh })], null],
    ['only paired', scope, [row(seed, { hostId: runtime })], null],
    [
      'malformed row alongside local',
      scope,
      [row(seed, current), row('relative', { hostId: ssh })],
      null,
    ],
    ['empty hostless', {}, [], null],
    ['empty local', scope, [], null],
    ['valid legacy', undefined, [row(seed)], null],
  ])
    for (const patch of [
      { truncated: true },
      { totalCount: rows.length + 1 },
      { totalCount: '1' },
      { truncated: null },
    ]) {
      const actual = await observe(seed, rows, hostScope, patch);
      const want = [expected, expected ? 0 : 1, false, true];
      if (JSON.stringify(actual) !== JSON.stringify(want)) failed.push([kind, patch, actual]);
    }
  console.log('differences', JSON.stringify(failed));
} finally {
  rmSync(root, { recursive: true, force: true });
}
assert.deepEqual(failed, []);
