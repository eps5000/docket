import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const source = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-sync/sources/usage.mjs')).href
);
const { createRunner } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-sync/lib/runner.mjs')).href
);
const { openStore } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-sync/lib/store.mjs')).href
);
const work = 'C:/fixture/work';
let temp: string | undefined;
let domain: Domain | undefined;
afterEach(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
  temp = undefined;
});
afterEach(async () => {
  await domain?.cleanup();
  domain = undefined;
});

function fixture() {
  temp = mkdtempSync(join(tmpdir(), 'dkt587-reader-'));
  const roots = { codex: join(temp, 'codex'), claude: join(temp, 'claude') };
  mkdirSync(roots.codex, { recursive: true });
  mkdirSync(roots.claude, { recursive: true });
  const at = '2026-12-18T12:00:00.000Z';
  writeFileSync(
    join(roots.codex, 'one.jsonl'),
    [
      { type: 'session_meta', timestamp: at, payload: { id: 'codex-1', cwd: work } },
      {
        type: 'event_msg',
        timestamp: at,
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 10, output_tokens: 2 },
            total_token_usage: { total_tokens: 12 },
          },
        },
      },
    ]
      .map((x) => JSON.stringify(x) + '\n')
      .join(''),
  );
  writeFileSync(
    join(roots.claude, 'one.jsonl'),
    JSON.stringify({
      type: 'assistant',
      timestamp: at,
      sessionId: 'claude-1',
      cwd: work,
      message: { id: 'msg-1', model: 'claude-test', usage: { input_tokens: 10, output_tokens: 2 } },
    }) + '\n',
  );
  return roots;
}

it('reports logs that grew and readable usage lines per provider from the same pass', async () => {
  const result = await source.collect(
    {
      state: undefined,
      settings: { enabled: true, workspaces: [work] },
      log: () => {},
      signal: new AbortController().signal,
    },
    { roots: fixture(), now: Date.parse('2026-12-18T12:01:00.000Z') },
  );
  expect(result.records).toHaveLength(2);
  expect(result.provider_scan).toEqual([
    { client: 'claude-code', logs_grew: 1, usage_lines: 1 },
    { client: 'codex', logs_grew: 1, usage_lines: 1 },
  ]);
});

it('does not even list logs when usage is off', async () => {
  const calls: string[] = [];
  const result = await source.collect(
    {
      state: undefined,
      settings: { enabled: false, workspaces: [] },
      log: () => {},
      signal: new AbortController().signal,
    },
    {
      io: {
        open: () => {
          calls.push('open');
          throw Error('off');
        },
        opendir: () => {
          calls.push('opendir');
          throw Error('off');
        },
        stat: () => {
          calls.push('stat');
          throw Error('off');
        },
      },
    },
  );
  expect(calls).toEqual([]);
  expect(result.records).toEqual([]);
});

it('reports a grown log with no readable usage line as a changed-format signal', async () => {
  const roots = fixture();
  writeFileSync(
    join(roots.claude, 'one.jsonl'),
    [
      { type: 'assistant', usage_v2: { tokens: 12 } },
      {
        type: 'assistant',
        timestamp: '2026-12-18T12:00:00.000Z',
        sessionId: 'claude-1',
        cwd: work,
        message: { id: 'msg-1', model: 'claude-test', usage: { new_tokens: 12 } },
      },
    ]
      .map((x) => JSON.stringify(x) + '\n')
      .join(''),
  );
  const result = await source.collect(
    {
      state: undefined,
      settings: { enabled: true, workspaces: [work] },
      log: () => {},
      signal: new AbortController().signal,
    },
    { roots, now: Date.parse('2026-12-18T12:01:00.000Z') },
  );
  expect(result.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 1,
    usage_lines: 0,
  });
  expect(result.records).toHaveLength(1);
});

it('accepts old and new pass shapes, preserving missing provider counts as missing', () => {
  domain = startDomain({ seed: false });
  addProject(domain, 'OV');
  domain.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  const settings = domain.services.usage.syncConfig(domain.read()).settings;
  expect(settings.session_check).toBeNull();

  expect(
    domain.services.usage.ingest(domain.read(), {
      records: [],
      run: { ok: true, interval_ms: 300_000 },
    }),
  ).toEqual({ accepted: 0, changed: 0, ignored: 0 });
  const oldPass = domain.row<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'usage_helper_pass'",
  );
  expect(JSON.parse(oldPass.value).provider_scan).toBeNull();

  domain.services.usage.ingest(domain.read(), {
    records: [],
    plan_limits: [],
    outside_totals: [],
    run: {
      ok: true,
      interval_ms: 300_000,
      provider_scan: [
        { client: 'claude-code', logs_grew: 1, usage_lines: 0 },
        { client: 'codex', logs_grew: 0, usage_lines: 0 },
      ],
    },
  });
  const newPass = domain.row<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'usage_helper_pass'",
  );
  expect(JSON.parse(newPass.value).provider_scan).toEqual([
    { client: 'claude-code', logs_grew: 1, usage_lines: 0 },
    { client: 'codex', logs_grew: 0, usage_lines: 0 },
  ]);
});

it('sends extras only when the settings reply advertises the new server', async () => {
  const roots = fixture();
  const run = async (modern: boolean) => {
    const posts: Record<string, unknown>[] = [];
    const settings = {
      enabled: true,
      workspaces: [work],
      orca_worktrees: false,
      ...(modern ? { session_check: null } : {}),
    };
    const docket = {
      readSource: async () => ({ settings }),
      syncCapabilities: async () => ({ usageRunMetadata: true }),
      post: async (_name: string, body: Record<string, unknown>) => {
        posts.push(body);
      },
      reader: () => ({}),
    };
    const usage = {
      ...source,
      collect: (ctx: unknown) =>
        source.collect(ctx, {
          roots,
          now: Date.parse('2026-12-18T12:01:00.000Z'),
        }),
    };
    const runner = createRunner({
      docket,
      sources: [usage],
      store: openStore(join(temp!, modern ? 'new' : 'old')),
      log: () => {},
      now: () => Date.parse('2026-12-18T12:01:00.000Z'),
    });
    expect(await runner.once()).toEqual({ usage: 'ran' });
    return posts[0]!;
  };
  const oldServer = await run(false);
  expect(oldServer).not.toHaveProperty('plan_limits');
  expect(oldServer).not.toHaveProperty('outside_totals');
  expect(oldServer).not.toHaveProperty('session_check');
  expect(oldServer.run).not.toHaveProperty('provider_scan');

  const newServer = await run(true);
  expect(newServer).toMatchObject({ plan_limits: [], outside_totals: [] });
  expect(newServer).not.toHaveProperty('session_check');
  expect(newServer.run).toHaveProperty('provider_scan', [
    { client: 'claude-code', logs_grew: 1, usage_lines: 1 },
    { client: 'codex', logs_grew: 1, usage_lines: 1 },
  ]);
});
