import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open, opendir, stat } from 'node:fs/promises';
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

it('backfills a newly known workspace without counting old bytes or usage lines again', async () => {
  const options = { roots: fixture(), now: Date.parse('2026-12-18T12:01:00.000Z') };
  const collect = (workspaces: string[], state?: unknown) =>
    source.collect(
      { settings: { enabled: true, workspaces }, state, signal: new AbortController().signal },
      options,
    );
  const first = await collect(['C:/other']);
  expect(first.records).toHaveLength(0);
  expect(first.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 1,
    usage_lines: 1,
  });
  const quiet = await collect(['C:/other'], first.state);
  const unchanged = [
    { client: 'claude-code', logs_grew: 0, usage_lines: 0 },
    { client: 'codex', logs_grew: 0, usage_lines: 0 },
  ];
  expect(quiet.provider_scan).toEqual(unchanged);
  const backfill = await collect(['C:/other', work], quiet.state);
  expect(backfill.records).toHaveLength(2);
  expect(backfill.provider_scan).toEqual(unchanged);
});

it('counts a buffered line when the next pass reaches it after the record limit', async () => {
  const roots = fixture();
  rmSync(join(roots.codex, 'one.jsonl'));
  const path = join(roots.claude, 'one.jsonl');
  const line = readFileSync(path, 'utf8');
  writeFileSync(path, line + line.replace('msg-1', 'msg-2'));
  const options = { roots, limits: { maxRecords: 1 } };
  const ctx = {
    settings: { enabled: true, workspaces: [work] },
    signal: new AbortController().signal,
  };
  const first = await source.collect(ctx, options);
  const second = await source.collect({ ...ctx, state: first.state }, options);
  expect(first.records).toHaveLength(1);
  expect(second.records).toHaveLength(1);
  expect(second.records[0].key).not.toBe(first.records[0].key);
  expect(first.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 1,
    usage_lines: 1,
  });
  expect(second.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 0,
    usage_lines: 1,
  });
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

it('counts only logs reached by a bounded read, then counts the deferred log next pass', async () => {
  const roots = fixture();
  const ctx = {
    state: undefined as unknown,
    settings: { enabled: true, workspaces: [work] },
    log: () => {},
    signal: new AbortController().signal,
  };
  const first = await source.collect(ctx, {
    roots,
    now: Date.parse('2026-12-18T12:01:00.000Z'),
    limits: { maxRecords: 1 },
  });
  expect(first.records).toHaveLength(1);
  expect(
    first.provider_scan.reduce((sum: number, row: { logs_grew: number }) => sum + row.logs_grew, 0),
  ).toBe(1);
  const second = await source.collect(
    { ...ctx, state: first.state },
    {
      roots,
      now: Date.parse('2026-12-18T12:02:00.000Z'),
    },
  );
  expect(
    second.provider_scan.reduce(
      (sum: number, row: { logs_grew: number }) => sum + row.logs_grew,
      0,
    ),
  ).toBe(1);
});

it('does not call the same unchanged partial tail a grown log twice', async () => {
  const roots = fixture();
  writeFileSync(join(roots.claude, 'one.jsonl'), '{"type":"assistant"');
  const ctx = {
    state: undefined as unknown,
    settings: { enabled: true, workspaces: [work] },
    log: () => {},
    signal: new AbortController().signal,
  };
  const first = await source.collect(ctx, {
    roots,
    now: Date.parse('2026-12-18T12:01:00.000Z'),
  });
  expect(first.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 1,
    usage_lines: 0,
  });
  const second = await source.collect(
    { ...ctx, state: first.state },
    {
      roots,
      now: Date.parse('2026-12-18T12:02:00.000Z'),
    },
  );
  expect(second.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 0,
    usage_lines: 0,
  });
});

it('treats an in-place truncation below the byte high-water as new log data', async () => {
  const roots = fixture();
  const path = join(roots.claude, 'one.jsonl');
  writeFileSync(path, '{"type":"assistant"');
  const ctx = {
    state: undefined as unknown,
    settings: { enabled: true, workspaces: [work] },
    log: () => {},
    signal: new AbortController().signal,
  };
  const first = await source.collect(ctx, {
    roots,
    now: Date.parse('2026-12-18T12:01:00.000Z'),
  });
  expect(first.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 1,
    usage_lines: 0,
  });
  writeFileSync(path, '{"type":');
  const second = await source.collect(
    { ...ctx, state: first.state },
    {
      roots,
      now: Date.parse('2026-12-18T12:02:00.000Z'),
    },
  );
  expect(second.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 1,
    usage_lines: 0,
  });
});

it('does not report a statted log that could not be opened as grown', async () => {
  const roots = fixture();
  const result = await source.collect(
    {
      state: undefined,
      settings: { enabled: true, workspaces: [work] },
      log: () => {},
      signal: new AbortController().signal,
    },
    {
      roots,
      now: Date.parse('2026-12-18T12:01:00.000Z'),
      io: {
        opendir,
        stat,
        open: (path: string) =>
          path.startsWith(roots.claude)
            ? Promise.reject(Error('fixture open failure'))
            : open(path, 'r'),
      },
    },
  );
  expect(result.provider_scan).toContainEqual({
    client: 'claude-code',
    logs_grew: 0,
    usage_lines: 0,
  });
  expect(result.provider_scan).toContainEqual({ client: 'codex', logs_grew: 1, usage_lines: 1 });
  expect(result.coverage_complete).toBe(false);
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

it('emits changed quarter keys for upserts and both attribution sides of a re-link', () => {
  domain = startDomain({ seed: false });
  addProject(domain, 'OV');
  const ticket = domain.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'OV',
      type: 'Task',
      title: 'Synthetic usage work',
      priority: 2,
      status: 'planning',
    }),
  ).id;
  domain.sql.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
  const agent = domain.agent('codex', { label: 'usage-fixture' });
  domain.write(agent, (w, s) =>
    s.runs.claim(w, {
      id: ticket,
      agent_label: 'usage-fixture',
      workspace: { path: work, branch: 'fixture/usage' },
    }),
  );
  domain.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  domain.clock.advance(60_000);
  const at = domain.clock.now().toISOString();
  const quarter_start = new Date(Math.floor(Date.parse(at) / 900_000) * 900_000).toISOString();
  const record = {
    key: 'codex:synthetic-1',
    client: 'codex' as const,
    session_id: 'synthetic-1',
    at,
    workspace: work,
    model: 'fixture-model',
    fresh_input: 10,
    cached_input: 0,
    cache_write: 0,
    cache_write_1h: 0,
    output: 2,
  };
  const run = { ok: true, interval_ms: 300_000 };
  const events: unknown[][] = [];
  const notify = (quarters: readonly unknown[]) => {
    events.push([...quarters]);
  };
  const usage = domain.services.usage;

  expect(usage.ingest(domain.read(), { records: [record], run }, notify)).toEqual({
    accepted: 1,
    changed: 1,
    ignored: 0,
  });
  expect(events).toEqual([
    [
      {
        client: 'codex',
        session_id: 'synthetic-1',
        quarter_start,
        project_key: 'OV',
        item_id: ticket,
        link: 'ticket',
      },
    ],
  ]);
  events.length = 0;
  expect(usage.ingest(domain.read(), { records: [record], run }, notify).changed).toBe(0);
  expect(events).toEqual([]);

  expect(
    usage.ingest(
      domain.read(),
      {
        records: [{ ...record, output: 3 }],
        run,
      },
      notify,
    ).changed,
  ).toBe(1);
  expect(events).toHaveLength(1);
  const originalTouches = events.splice(0);

  // A larger replay predating the claim would be unlinked in an earlier quarter.
  const replay = { ...record, at: new Date(Date.parse(at) - 900_000).toISOString(), output: 4 };
  expect(usage.ingest(domain.read(), { records: [replay], run }, notify).changed).toBe(1);
  expect(events).toEqual(originalTouches);
  events.length = 0;

  domain.sql
    .prepare("UPDATE usage_turns SET item_id = NULL, link = 'unlinked' WHERE key = ?")
    .run(record.key);
  expect(usage.ingest(domain.read(), { records: [], run }, notify)).toEqual({
    accepted: 0,
    changed: 0,
    ignored: 0,
  });
  expect(events).toEqual([
    [
      {
        client: 'codex',
        session_id: 'synthetic-1',
        quarter_start,
        project_key: 'OV',
        item_id: null,
        link: 'unlinked',
      },
      {
        client: 'codex',
        session_id: 'synthetic-1',
        quarter_start,
        project_key: 'OV',
        item_id: ticket,
        link: 'ticket',
      },
    ],
  ]);
  events.length = 0;
  domain.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(
      w,
      {
        enabled: true,
        coordinator_folders: [{ project: 'OV', path: work }],
      },
      notify,
    ),
  );
  expect(events).toEqual([
    [
      {
        client: 'codex',
        session_id: 'synthetic-1',
        quarter_start,
        project_key: 'OV',
        item_id: ticket,
        link: 'ticket',
      },
      {
        client: 'codex',
        session_id: 'synthetic-1',
        quarter_start,
        project_key: 'OV',
        item_id: null,
        link: 'overhead',
      },
    ],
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
