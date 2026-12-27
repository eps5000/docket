import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import * as source from '../tools/docket-sync/sources/usage.mjs';
import { deliver, deliveryKey } from '../tools/docket-sync/sources/usage-outside.mjs';
const dir = mkdtempSync(join(tmpdir(), 'nested-'));
const roots = { claude: join(dir, 'claude'), codex: join(dir, 'codex') };
const parent = 'c:/orchard',
  child = parent + '/fr-123',
  cwd = child + '/src';
const repo = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';
const paired = 'runtime:' + repo;
const row = (path) => ({ path, id: repo + '::' + path, hostId: 'local', branch: null });
const hostScope = { hostIds: ['local'], omittedHostIds: [paired] };
const settings = { enabled: true, workspaces: [parent], orca_worktrees: true, session_check: null };
const full = { hostScope, truncated: false, totalCount: 2, worktrees: [row(parent), row(child)] };
const failures = [];
try {
  for (const d of Object.values(roots)) mkdirSync(d);
  writeFileSync(
    join(roots.claude, 'test.jsonl'),
    JSON.stringify({
      type: 'assistant',
      sessionId: 'fixture',
      timestamp: new Date().toISOString(),
      cwd,
      message: { id: 'fixture', usage: { input_tokens: 3, output_tokens: 5 } },
    }) + '\n',
  );
  for (const [name, patch] of Object.entries({
    full: {},
    truncated: { truncated: true, worktrees: [row(parent)] },
    countMismatch: { worktrees: [row(parent)] },
    conflictingHost: {
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      worktrees: [row(parent), { ...row(child), identity: { executionHostId: paired } }],
    },
    unknownExecutionHost: {
      worktrees: [row(parent), { ...row(child), identity: { executionHostId: 42 } }],
    },
    nonzero: null,
  })) {
    const orcaReply = patch && { ok: true, result: { ...full, ...patch } };
    if (!patch) {
      process.env.DOCKET_SYNC_ORCA = join(dir, 'orca');
      writeFileSync(
        process.env.DOCKET_SYNC_ORCA,
        "#!/bin/sh\necho '" + JSON.stringify({ ok: true, result: full }) + "'\nexit 2\n",
        { mode: 0o700 },
      );
    }
    const logs = [],
      posts = [];
    const key = await source.collect(
      { settings, log: (...args) => logs.push(args) },
      { roots, orcaReply },
    );
    await deliver({
      source,
      key: deliveryKey(source, key),
      settings,
      size: 200,
      capabilities: { usageRunMetadata: true },
      docket: { post: (_, body) => posts.push(body) },
    });
    const { records, outside_totals } = posts[0];
    const ambiguous = logs.some(([code]) => code === 'usage_registration_ambiguous');
    console.log(name, {
      ambiguous,
      complete: key.coverage_complete,
      placed: records.map((r) => r.workspace),
      outside: outside_totals.length,
    });
    assert(!JSON.stringify([logs, posts]).includes(paired));
    if (name === 'full') {
      if (records[0]?.workspace !== child) failures.push(name);
    } else if (!ambiguous || records.length || !outside_totals.length) failures.push(name);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
assert.deepEqual(failures, []);
