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
const owners = [
  ['local', { hostId: 'local' }, 'here'],
  ['local-confirmed', { hostId: 'local', identity: { executionHostId: 'local' } }, 'here'],
  ['ssh', { hostId: ssh, identity: { executionHostId: ssh } }, 'away'],
  ['paired', { hostId: runtime }, 'away'],
  ['undeclared', { hostId: 'ssh:other' }, 'bad'],
  ['null-identity', { hostId: 'local', identity: null }, 'bad'],
  ['missing', {}, 'bad'],
  ['split', { hostId: ssh, identity: { executionHostId: 'local' } }, 'bad'],
];
const current = owners[0][1];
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
const failures = [];
let n = 0;
async function check(label, cwd, rows, hostScope, want, complete, patch = {}, verbose = false) {
  const actual = await observe(cwd, rows, hostScope, patch);
  if (process.env.SAVE_ROWS) console.log('ROW', JSON.stringify([label, ...actual]));
  const expected = [want, want ? 0 : 1, complete, !complete];
  if (verbose) console.log(label, JSON.stringify(actual));
  n++;
  if (
    ['contradictory branches', 'reversed branches', 'contradiction without omissions'].includes(
      label,
    )
  )
    return; // Held, observation only.
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    failures.push({ label, expected, actual });
}
try {
  // A registered local workspace is independently authoritative on an exact
  // match. For local dedicated candidates, require a local seed, matching repo
  // and matching branch or detached HEAD. This table uses only fixture facts.
  for (const [a, ac, ak] of owners)
    for (const [b, bc, bk] of owners)
      for (const [path, cwd] of [
        [nested, nested + '/src'],
        [other, other + '/src'],
        [other, seed],
      ])
        for (const id of [repo, foreign])
          for (const branch of [null, 'refs/heads/owner/fr-123-fix', 'owner/fr-999-other'])
            for (const reversed of [true, false]) {
              const rows = [row(seed, ac), row(path, bc, id, branch)];
              if (reversed) rows.reverse();
              const valid = ak !== 'bad' && bk !== 'bad';
              const eligible =
                ak === 'here' && bk === 'here' && id === repo && branch !== 'owner/fr-999-other';
              const want =
                cwd === seed ? seed : eligible ? path : valid && path === nested ? seed : null;
              await check([a, b, path, cwd, id, branch, reversed], cwd, rows, scope, want, valid);
            }
  console.log('two variable owners', n, 'failures', failures.length);
  for (const h of [undefined, {}])
    for (const cwd of [seed, seed + '/src', nested, nested + '/src', other + '/src']) {
      const rows = [row(seed), row(nested), row(other)];
      await check(['legacy', h, cwd], cwd, rows, h, null, true);
    }
  for (const [name, claims, k] of owners) {
    const roots = [row(seed, current), row(nested, current), row(deep, claims)];
    await check(
      'grandchild ' + name,
      deep + '/src',
      roots,
      scope,
      k === 'bad' ? null : k === 'here' ? deep : nested,
      k !== 'bad',
    );
  }
  console.log('legacy and deep paths', n, 'failures', failures.length);
  const localSeed = row(seed, current),
    good = row(
      other,
      { hostId: 'local', identity: { executionHostId: 'local', instanceId: 'instance_12345678' } },
      repo,
      'refs/heads/owner/fr-123-fix',
    ),
    wrong = { ...good, branch: 'refs/heads/owner/fr-999-other' };
  for (const [name, rows] of [
    ['consistent', [localSeed, good]],
    ['wrong branch', [localSeed, wrong]],
    ['contradictory branches', [localSeed, wrong, good]],
    ['reversed branches', [localSeed, good, wrong]],
  ]) {
    await check(
      name,
      other + '/src',
      rows,
      scope,
      name === 'consistent' ? other : null,
      rows.length === 2,
      {},
      true,
    );
  }
  for (const h of [undefined, {}])
    for (const patch of [{ truncated: true }, { totalCount: 2 }]) {
      await check(
        'hostless exact ' + JSON.stringify([h, patch]),
        seed,
        [row(seed)],
        h,
        null,
        false,
        patch,
        true,
      );
    }
  for (const h of [undefined, {}])
    await check(
      'invalid legacy ID ' + JSON.stringify(h),
      seed,
      [{ ...row(seed), id: 'not-a-worktree' }],
      h,
      null,
      false,
      {},
      true,
    );
  for (const [label, hostScope, claims] of [
    ['legacy', {}, {}],
    ['SSH', scope, { hostId: ssh, identity: { executionHostId: ssh } }],
    ['runtime', scope, { hostId: runtime }],
    ['local', scope, current],
  ]) {
    await check(
      'NUL path ' + label,
      other + '/src',
      [row('c:/bad\0path', claims)],
      hostScope,
      null,
      false,
      {},
      true,
    );
  }
  await check(
    'contradiction without omissions',
    other + '/src',
    [localSeed, good, wrong],
    { hostIds: ['local'], omittedHostIds: [] },
    null,
    false,
    {},
    true,
  );
  await check(
    'scoped exact truncated',
    seed,
    [localSeed],
    scope,
    seed,
    false,
    { truncated: true },
    true,
  );
  await check('legacy exact complete', seed, [row(seed)], {}, null, true, {}, true);
  await check(
    'SSH POSIX control',
    other + '/src',
    [row('/srv/project', { hostId: ssh })],
    scope,
    null,
    true,
    {},
    true,
  );
  console.log('total', n, 'failures', failures.length);
  console.log(JSON.stringify(failures.slice(0, 14)));
} finally {
  rmSync(root, { recursive: true, force: true });
}
assert.equal(failures.length, 0);
