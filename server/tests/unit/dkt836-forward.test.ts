import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { open, opendir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { usageSyncBody, type UsageSyncBody } from '@docket/shared';
import { openDb } from '../../src/db/client.js';
import { runNotices } from '../../src/domain/notices/service.js';
import { startDomain } from '../us1-helpers.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import {
  admitInventory,
  coverageStart,
  inventoryBasis,
} from '../../src/domain/usage-ingest/outside.js';
import { afterEach, beforeEach, expect, it, vi, onTestFinished } from 'vitest';

const sourceModule = await import(
  /* @vite-ignore */ new URL('../../../tools/docket-sync/sources/usage.mjs', import.meta.url).href
);
const { openStore } = await import(
  /* @vite-ignore */ new URL('../../../tools/docket-sync/lib/store.mjs', import.meta.url).href
);
let home: string;
let roots: { claude: string; codex: string };
let file: string;
const cwd = 'c:/garden';
const line = (id: string) =>
  JSON.stringify({
    type: 'assistant',
    sessionId: 'one',
    cwd,
    timestamp: '2026-12-01T12:00:00Z',
    message: { id, usage: { input_tokens: 1 } },
  }) + '\n';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'forward-'));
  roots = { claude: join(home, 'claude'), codex: join(home, 'codex') };
  for (const dir of Object.values(roots)) mkdirSync(dir);
  file = join(roots.claude, 'live.jsonl');
  writeFileSync(file, ' '.repeat(100000) + '\n');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
// Enumeration row: listing interrupted at each point (322396). Branch once
// from each existing forward step, never recursively from the branch. Use
// independent I/O so fault counters and simulated clocks in the original
// scenario stay untouched. The real pass still runs on the original state.
const reader = {
  ...sourceModule,
  async collect(ctx: unknown, options: unknown) {
    const { settings, state } = ctx as {
      settings: { coverage_start_at?: string | null };
      state?: { files?: object; forward?: { seal?: string; attempt?: number; replay?: string[] } };
    };
    if (Object.hasOwn(settings, 'coverage_start_at')) {
      const log = vi.fn();
      const partial = await sourceModule.collect(
        { settings, state: structuredClone(state), log, reserve() {} },
        { roots, io: { open, stat, ...interruptedListing() }, limits: { maxFiles: 1 } },
      );
      expect(partial).toMatchObject({ coverage_complete: false, records: [] });
      expect(partial.backlog_files).toBeGreaterThan(0);
      expect(log).toHaveBeenCalledWith('usage_listing_incomplete', expect.anything());
      expect(log).not.toHaveBeenCalledWith('usage_source_gap', expect.anything());
      expect(partial.state.files).toEqual(state?.files ?? {});
      expect(partial.state.forward.seal).toBe(state?.forward?.seal);
      expect(partial.state.forward.attempt).toBe(state?.forward?.attempt);
      expect(partial.state.forward.replay).toEqual(state?.forward?.replay);
    }
    return sourceModule.collect(ctx, options);
  },
};
function pass(
  state?: { inventory: { attempt: number } },
  reserve = () => {},
  legacy = false,
  limits = {},
  capabilities = {},
) {
  return reader.collect(
    {
      state,
      reserve,
      settings: {
        enabled: true,
        workspaces: [cwd],
        session_check: null,
        inventory: { floor: state?.inventory.attempt ?? 0, basis: 'a'.repeat(64) },
        ...capabilities,
        ...(legacy ? {} : { coverage_start_at: state ? '2026-12-01T12:00:00Z' : null }),
      },
    },
    { roots, limits: { maxBytes: 8192, ...limits } },
  );
}
it('leaves old servers on full reads', async () => {
  expect((await pass(undefined, () => {}, true)).coverage_complete).toBe(false);
});
async function warmUpgrade(reserve = () => {}) {
  appendFileSync(file, line('history'));
  const legacy = await pass(undefined, () => {}, true);
  expect(legacy.coverage_complete).toBe(false);
  const store = openStore(home);
  store.source('usage').state = legacy.state;
  store.save();
  const state = openStore(home).source('usage').state;
  const size = (await stat(file)).size;
  const log = vi.fn();
  const result = await reader.collect(
    {
      state,
      reserve,
      log,
      settings: {
        enabled: true,
        workspaces: [cwd],
        session_check: null,
        inventory: { floor: state.inventory.attempt, basis: 'a'.repeat(64) },
        coverage_start_at: null,
      },
    },
    { roots, limits: { maxBytes: 8192 } },
  );
  return { result, size, log };
}

it('warm upgrade snapshots unread history and backfills it without blocking coverage', async () => {
  const { result, size, log } = await warmUpgrade();
  expect(result).toMatchObject({ coverage_complete: true, backlog_files: 0, records: [] });
  expect(log).toHaveBeenCalledWith('usage_read', expect.objectContaining({ history_files: 1 }));
  expect(Object.values(result.state.files)).toMatchObject([{ o: size, split: size, s: size }]);
  const backfill = await pass(result.state, undefined, false, { maxBytes: 262144 });
  expect(backfill.records).toMatchObject([{ key: 'claude-code:history' }]);
  expect(backfill.coverage_complete).toBe(true);
});

it('warm upgrade keeps a continuing interval blocked at the unread append until drained', async () => {
  const first = line('first');
  const { result, size } = await warmUpgrade(() =>
    appendFileSync(file, first + ' '.repeat(50000) + '\n' + line('last')),
  );
  expect(result.coverage_complete).toBe(true);
  const partial = await pass(result.state);
  expect(partial).toMatchObject({
    coverage_complete: false,
    backlog_files: 1,
    records: [{ key: 'claude-code:first' }],
  });
  const cursor = { split: size, o: size + Buffer.byteLength(first) };
  expect(Object.values(partial.state.files)).toMatchObject([cursor]);
  const retry = await pass(partial.state);
  expect(retry).toMatchObject({ coverage_complete: false, backlog_files: 1, records: [] });
  expect(Object.values(retry.state.files)).toMatchObject([cursor]);
  const drained = await pass(retry.state, undefined, false, { maxBytes: 524288 });
  expect(drained).toMatchObject({ coverage_complete: true, backlog_files: 0 });
  expect(drained.records).toMatchObject([
    { key: 'claude-code:last' },
    { key: 'claude-code:history' },
  ]);
});

it('a null start cannot turn a damaged forward checkpoint into upgrade history', async () => {
  const { state } = await pass();
  delete state.forward;
  appendFileSync(file, line('unread'));
  const result = await reader.collect(
    {
      state,
      reserve() {},
      settings: {
        enabled: true,
        workspaces: [cwd],
        session_check: null,
        inventory: { floor: state.inventory.attempt, basis: 'a'.repeat(64) },
        coverage_start_at: null,
      },
    },
    { roots, limits: { maxBytes: 8192 } },
  );
  expect(result).toMatchObject({ coverage_complete: false, backlog_files: 1 });
  expect(Object.values(result.state.files)).toMatchObject([{ split: 0, o: 0 }]);
});

it('splits mid-write exactly once and prioritizes appends over history', async () => {
  const turn = line('split');
  appendFileSync(file, turn.slice(0, 50));
  const first = await pass(undefined, () => appendFileSync(file, turn.slice(50)));
  expect(first.coverage_complete).toBe(false);
  expect(first.records).toEqual([]);
  appendFileSync(file, line('probe'));
  const next = await pass(first.state);
  expect(next.records.map((r: { key: string }) => r.key)).toEqual([
    'claude-code:split',
    'claude-code:probe',
  ]);
  expect(next.coverage_complete).toBe(true);
  expect((await pass(next.state)).records).toEqual([]);
});
it.each(['truncate', 'replace', 'rewrite', 'prefix', 'lost cursor'])(
  'breaks continuity after %s',
  async (change) => {
    const first = await pass();
    expect(first.coverage_complete).toBe(true);
    if (change === 'truncate') truncateSync(file, 0);
    if (change === 'replace') {
      renameSync(file, file + '.old');
      writeFileSync(file, ' '.repeat(100000) + '\n');
    }
    if (change === 'prefix') writeFileSync(file, 'x' + ' '.repeat(99999) + '\n');
    if (change === 'rewrite') writeFileSync(file, 'x'.repeat(100000) + '\n');
    if (change === 'lost cursor') first.state.files = {};
    expect((await pass(first.state)).coverage_complete).toBe(false);
  },
);
it.each([false, true])('deletion with unread forward bytes = %s', async (unread) => {
  const first = await pass();
  appendFileSync(file, unread ? 'partial' : line('ok'));
  const next = await pass(first.state);
  rmSync(file);
  expect((await pass(next.state)).coverage_complete).toBe(!unread);
});

it.each(['append', 'new file'])(
  'delivers a mid-catch-up turn on the next pass: %s',
  async (mode) => {
    writeFileSync(file, '');
    const step = (state?: Parameters<typeof pass>[0], reserve?: () => void) =>
      pass(state, reserve, false, { maxRecords: 1 });
    const baseline = await step();
    const older = Array.from({ length: 6 }, (_, i) => 'old-' + i);
    for (const [i, id] of older.entries()) {
      const path = join(roots.claude, id + '.jsonl');
      writeFileSync(path, line(id));
      utimesSync(path, 100000 + i, 100000 + i);
    }
    // The live turn is larger than every older obligation. Write after the
    // inventory snapshot so only the next pass can deliver it.
    const during = await step(baseline.state, () => {
      const live = mode === 'append' ? file : join(roots.claude, 'new.jsonl');
      appendFileSync(live, line('live-during-catch-up'));
      utimesSync(live, 200000, 200000);
    });
    const keys = (result: { records: { key: string }[] }) => result.records.map((row) => row.key);
    expect(during.coverage_complete).toBe(false);
    expect(during.backlog_files).toBeGreaterThan(0);
    expect(keys(during)).not.toContain('claude-code:live-during-catch-up');
    let next = await step(during.state);
    expect(keys(next)).toContain('claude-code:live-during-catch-up');
    expect(next.coverage_complete).toBe(false);
    expect(next.backlog_files).toBeGreaterThan(0);
    const delivered = [...keys(during), ...keys(next)];
    for (let i = 0; i < older.length && !next.coverage_complete; i++) {
      next = await step(next.state);
      delivered.push(...keys(next));
    }
    expect(next).toMatchObject({ coverage_complete: true, backlog_files: 0 });
    expect(delivered.sort()).toEqual(
      ['live-during-catch-up', ...older].map((id) => 'claude-code:' + id),
    );
  },
);

it('reads the shorter remaining tail first at equal modification times on either path', async () => {
  rmSync(file);
  const a = join(roots.claude, 'a.jsonl');
  const b = join(roots.claude, 'b.jsonl');
  function put(path: string, data: string, time: number) {
    appendFileSync(path, data);
    utimesSync(path, time, time);
  }
  const baseline = await pass();
  // The larger file has the shorter unread tail in the first pair.
  put(a, ' '.repeat(10000) + '\n', 100000);
  put(b, '', 100000);
  let result = await pass(baseline.state, undefined, false, { maxBytes: 65536 });
  expect(result.coverage_complete).toBe(true);
  for (const [short, long, first, second, time] of [
    [a, b, 'x', 'much-longer', 200000],
    [b, a, 'y', 'much-longer-again', 300000],
  ] as const) {
    put(short, line(first), time);
    put(long, line(second), time);
    result = await pass(result.state, undefined, false, { maxRecords: 1 });
    expect(result).toMatchObject({
      records: [{ key: 'claude-code:' + first }],
      coverage_complete: false,
      backlog_files: 1,
    });
    result = await pass(result.state, undefined, false, { maxRecords: 1 });
    expect(result).toMatchObject({
      records: [{ key: 'claude-code:' + second }],
      coverage_complete: true,
      backlog_files: 0,
    });
  }
});

it('reads a newly discovered file from zero over several budgets without losing a probe', async () => {
  const first = await pass();
  const added = join(roots.claude, 'added.jsonl');
  writeFileSync(added, Array.from({ length: 150 }, (_, i) => line('turn' + i)).join(''));
  let result = await pass(first.state);
  expect(result.coverage_complete).toBe(false);
  const keys = (r: { records: { key: string }[] }) => r.records.map((row) => row.key);
  const all = keys(result);
  appendFileSync(file, line('live'));
  result = await pass(result.state);
  expect(keys(result)).toContain('claude-code:live');
  all.push(...keys(result));
  for (let i = 0; i < 12 && !result.coverage_complete; i++) {
    result = await pass(result.state);
    all.push(...keys(result));
  }
  expect(result.coverage_complete).toBe(true);
  expect(all).toHaveLength(151);
  expect(new Set(all).size).toBe(151);
});

it('checks the inventory again after reservation and fails closed on replacement', async () => {
  const first = await pass(undefined, () => {
    renameSync(file, file + '.old');
    writeFileSync(file, ' '.repeat(100000) + '\n');
  });
  expect(first.coverage_complete).toBe(false);
});

it('uses bounded complete Codex context behind the snapshot', async () => {
  const log = join(roots.codex, 'probe.jsonl');
  writeFileSync(
    log,
    ' '.repeat(100000) +
      '\n' +
      JSON.stringify({ type: 'session_meta', payload: { id: 'probe-session', cwd } }) +
      '\n',
  );
  const first = await pass();
  appendFileSync(
    log,
    JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-12-01T12:00:00Z',
      payload: {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: 20 }, total_token_usage: { total_tokens: 20 } },
      },
    }) + '\n',
  );
  const next = await pass(first.state);
  expect(next.records).toMatchObject([{ workspace: cwd, session_id: 'probe-session' }]);
  expect(JSON.stringify(next.state)).not.toContain('probe-session');
  expect(next.coverage_complete).toBe(true);
});

// Simulate a filesystem without usable device and file identity. The
// existing verification and retry tests must exercise the open fallback.
const noIdentity = async (path: string) => ({ size: (await stat(path)).size });
it('cannot certify a partial metadata scan or a partial recheck', async () => {
  const settings = {
    enabled: true,
    workspaces: [cwd],
    session_check: null,
    inventory: { basis: 'b'.repeat(64), floor: 0 },
    coverage_start_at: null,
  };
  writeFileSync(join(roots.claude, 'next.jsonl'), ' '.repeat(100000) + '\n');
  for (const limits of [{ maxFiles: 1 }, { maxBytes: 1024 }]) {
    const result = await reader.collect(
      { settings, reserve: () => {} },
      { roots, limits, io: { open, opendir, stat: noIdentity } },
    );
    expect(result.coverage_complete).toBe(false);
  }
});

it('retains physical offsets and anonymous receipts through an atomic disk restart', async () => {
  writeFileSync(file, line('past').replace(cwd, 'c:/unknown'));
  const initial = await pass();
  const store = openStore(home);
  store.source('usage').state = initial.state;
  store.save();
  const next = await pass(openStore(home).source('usage').state);
  expect(next.coverage_complete).toBe(true);
  expect(next.records).toEqual([]);
  expect(next.outside_totals).toEqual([]);
});
it('never promotes partial history during downgrade to an old server', async () => {
  const initial = await pass();
  expect(initial.coverage_complete).toBe(true);
  expect((await pass(initial.state, () => {}, true)).coverage_complete).toBe(false);
});

it('keeps the read boundary across registry changes but places the append with the new registry', async () => {
  const first = await pass();
  appendFileSync(file, line('unplaced'));
  const next = await pass(first.state);
  appendFileSync(file, line('placed').replace(cwd, 'c:/other'));
  const result = await reader.collect(
    {
      state: next.state,
      reserve: () => {},
      settings: {
        enabled: true,
        session_check: null,
        workspaces: ['c:/other'],
        coverage_start_at: '2026-12-01T12:00:00Z',
        inventory: { floor: next.state.inventory.attempt, basis: 'b'.repeat(64) },
      },
    },
    { roots, limits: { maxBytes: 8192 } },
  );
  expect(result.coverage_complete).toBe(true);
  expect(result.records).toMatchObject([{ key: 'claude-code:placed', workspace: 'c:/other' }]);
});

it.each(['workspace change', 'unavailable', 'accepted'])(
  'resumes sealed positions after reservation: %s',
  async (mode) => {
    const { createRunner } = await import(
      /* @vite-ignore */ new URL('../../../tools/docket-sync/lib/runner.mjs', import.meta.url).href
    );
    const { createSessionCollector } = await import(
      /* @vite-ignore */ new URL(
        '../../../tools/docket-sync/sources/usage-session.mjs',
        import.meta.url,
      ).href
    );
    const launches = vi.fn();
    // Keep the small session first in newest-first backfill so it remains
    // fully placed after the registry changes, even under the tight budget.
    const placed = join(roots.claude, 'placed.jsonl');
    writeFileSync(placed, line('placed').replace('"one"', '"probe"'));
    utimesSync(placed, 200000, 200000);
    utimesSync(file, 100000, 100000);
    const db = openDb(':memory:');
    db.sqlite.exec(
      'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, created_at TEXT, updated_at TEXT)',
    );
    const start = '2026-12-01T12:00:00Z';
    let now = start;
    let workspaces = [cwd];
    let racing = false;
    const floor = () => inventoryBasis(db, workspaces).floor;
    const delivered: string[] = [];
    const docket = {
      reader: () => ({}),
      syncCapabilities: () => ({ usageRunMetadata: true }),
      readSource: () => ({
        settings: {
          enabled: true,
          session_check: now === start ? null : { client: 'claude-code', session_id: 'probe' },
          workspaces,
          inventory: inventoryBasis(db, workspaces),
          coverage_start_at: coverageStart(db),
        },
      }),
      post(_name: string, body: UsageSyncBody) {
        if (racing && mode === 'unavailable') throw Error('unavailable');
        if (racing && body.reservation && mode === 'workspace change') workspaces = [cwd, 'c:/new'];
        admitInventory(db, body, now, workspaces);
        if (body.inventory?.attempt === floor()) delivered.push(...body.records.map((r) => r.key));
      },
    };
    const source = {
      ...sourceModule,
      collect: (ctx: unknown) =>
        sourceModule.collect(ctx, {
          roots,
          now: Date.parse(now),
          limits: { maxBytes: 8192 },
          // A restart must enforce the hour using only the persisted check.
          collectSession: createSessionCollector(launches),
        }),
    };
    const step = async () => {
      const store = openStore(home);
      const runner = createRunner({ store, docket, sources: [source], log() {} });
      return runner.runSource(source, { force: true });
    };
    const saved = () => openStore(home).source('usage').state;
    try {
      expect(await step()).toBe('ran');
      expect(floor()).toBe(1);
      expect(delivered).toEqual(['claude-code:placed']);
      delivered.length = 0;
      expect(coverageStart(db)).toBe(now);
      const baseline = (await stat(file)).size;
      now = '2026-12-01T12:05:00Z';
      appendFileSync(file, line('during'));
      utimesSync(file, 100000, 100000);
      racing = true;
      expect(await step()).toBe(mode === 'unavailable' ? 'failed' : 'ran');
      expect(saved().forward.attempt).toBe(2);
      expect(floor()).toBe(mode === 'accepted' ? 2 : 1);
      expect(launches).toHaveBeenCalledTimes(mode === 'unavailable' ? 0 : 1);
      racing = false;
      now = '2026-12-01T12:10:00Z';
      appendFileSync(file, line('after'));
      utimesSync(file, 100000, 100000);
      expect(await step()).toBe('ran');
      expect(floor()).toBe(mode === 'accepted' ? 3 : 2);
      expect(saved().forward.attempt).toBe(floor());
      const placedSize = (await stat(placed)).size;
      const rows = Object.values(saved().files);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ o: (await stat(file)).size, split: baseline }),
          expect.objectContaining({ o: placedSize, split: placedSize, history: placedSize }),
        ]),
      );
      expect(delivered).toEqual([
        'claude-code:during',
        'claude-code:after',
        ...(mode === 'workspace change' ? ['claude-code:placed'] : []),
      ]);
      expect(saved().inventory.outcome).toBe('resolved');
      expect(coverageStart(db)).toBe(mode === 'workspace change' ? now : start);
      now = '2026-12-01T12:15:00Z';
      expect(await step()).toBe('ran');
      expect(launches).toHaveBeenCalledTimes(1);
    } finally {
      db.sqlite.close();
    }
  },
);

it('schedules 30 seconds start-to-start while blocked and five minutes after completion', async () => {
  const { createRunner } = await import(
    /* @vite-ignore */ new URL('../../../tools/docket-sync/lib/runner.mjs', import.meta.url).href
  );
  const store = openStore(home);
  const entry = store.source('usage');
  const start = Date.parse('2026-12-01T12:00:00Z');
  let now = start;
  const settings = {
    enabled: true,
    session_check: null,
    workspaces: [cwd],
    inventory: { floor: 0, basis: 'a'.repeat(64) },
    coverage_start_at: null as string | null,
  };
  appendFileSync(file, line('pending').slice(0, -1));
  const source = {
    ...reader,
    collect: (ctx: unknown) => reader.collect(ctx, { roots, limits: { maxBytes: 8192 } }),
  };
  const runner = createRunner({
    store,
    now: () => now,
    log: () => {},
    docket: {
      reader: () => ({}),
      readSource: () => ({ settings }),
      syncCapabilities: () => ({ usageRunMetadata: true }),
      post: () => {
        now += 1000;
      },
    },
    sources: [source],
  });
  expect(await runner.runSource(source, {})).toBe('ran');
  expect(entry.next_at).toBe(start + 30000);
  now = entry.next_at - 1;
  expect(await runner.runSource(source, {})).toBe('skipped');
  settings.inventory.floor = 1;
  settings.coverage_start_at = new Date(start).toISOString();
  now = entry.next_at;
  appendFileSync(file, '\n');
  expect(await runner.runSource(source, {})).toBe('ran');
  expect(entry.next_at).toBe(now - 1000 + 300000);
  now = entry.next_at - 1;
  expect(await runner.runSource(source, {})).toBe('skipped');
});

it('consumes a forward append even when the Codex history ends in malformed JSON', async () => {
  rmSync(file);
  const log = join(roots.codex, 'broken.jsonl');
  writeFileSync(log, 'bad\n');
  const initial = await pass();
  appendFileSync(log, '{}\n');
  const next = await pass(initial.state);
  expect(Object.values(next.state.files)).toMatchObject([{ o: 7, s: 7 }]);
  expect(next).toMatchObject({ backlog_files: 0, coverage_complete: true, records: [] });
});

it('does not borrow a placed identity across malformed Codex history', async () => {
  rmSync(file);
  const log = join(roots.codex, 'broken.jsonl');
  writeFileSync(
    log,
    JSON.stringify({ type: 'session_meta', payload: { id: 'prior', cwd } }) + '\nbad\n',
  );
  const initial = await pass();
  appendFileSync(
    log,
    JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-12-01T12:00:00Z',
      payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 20 } } },
    }) + '\n',
  );
  expect(await pass(initial.state)).toMatchObject({
    backlog_files: 0,
    coverage_complete: true,
    records: [],
  });
});

it.each([45, 65])(
  'bounds verification across five disk restarts at %i ms per open',
  async (delay) => {
    for (let n = 0; n < 64; n++)
      writeFileSync(join(roots.claude, n + '.jsonl'), ' '.repeat(1024) + '\n');
    let clock = 0;
    const timer = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const io = {
      opendir,
      stat: noIdentity,
      open: async (path: string) => {
        clock += delay;
        return open(path, 'r');
      },
    };
    const settings = {
      enabled: true,
      workspaces: [cwd],
      session_check: null,
      inventory: { basis: 'b'.repeat(64), floor: 0 },
      coverage_start_at: null as string | null,
    };
    const step = async () => {
      const store = openStore(home);
      const log = vi.fn();
      const result = await reader.collect(
        { settings, log, state: store.source('usage').state, reserve: () => {} },
        { roots, io },
      );
      store.source('usage').state = result.state;
      store.save();
      settings.inventory.floor = result.state.inventory.attempt;
      settings.coverage_start_at = '2026-12-01T12:00:00Z';
      return {
        checked: log.mock.calls.find(([event]) => event === 'usage_recheck')?.[1].files,
        complete: result.coverage_complete,
        catchUp: result.catchUp,
        records: result.records.length,
      };
    };
    try {
      const passes = [];
      for (let i = 0; i < 5; i++) passes.push(await step());
      if (delay === 45) {
        expect(passes.slice(1)).toEqual(
          Array(4).fill({ checked: 65, complete: true, catchUp: false, records: 0 }),
        );
      } else {
        expect(passes.map((p) => p.checked)).toEqual([32, 32, 0, 0, 0]);
        expect(passes.map((p) => p.catchUp)).toEqual([true, false, false, false, false]);
        expect(passes.every((p) => !p.complete)).toBe(true);
        appendFileSync(file, line('still-live'));
        expect(await step()).toEqual({ checked: 1, complete: false, catchUp: false, records: 1 });
        delay = 20;
        expect(await step()).toMatchObject({ checked: 65, complete: true, catchUp: false });
      }
    } finally {
      timer.mockRestore();
    }
  },
);

it('retires pre-prefix fingerprints once without making large unchanged history blocking', async () => {
  // A pre-prefix reader hashed the tail only for these untouched files.
  for (let n = 0; n < 64; n++)
    writeFileSync(join(roots.claude, n + '.jsonl'), ' '.repeat(100000) + '\n');
  const settings = {
    enabled: true,
    workspaces: [cwd],
    session_check: null,
    inventory: { basis: 'b'.repeat(64), floor: 0 },
    coverage_start_at: null as string | null,
  };
  const read = (state?: unknown) =>
    reader.collect(
      { settings, state, reserve: () => {} },
      { roots, limits: { maxBytes: 128 * 1024 } },
    );
  const { state } = await read();
  const legacy = createHash('sha256')
    .update(' '.repeat(127) + '\n')
    .digest('hex');
  const rows = Object.keys(state.files)
    .sort()
    .map((id) => {
      const e = state.files[id];
      delete e.stableId;
      delete e.fileId;
      delete e.stamp;
      e.boundary = legacy;
      return [
        id,
        e.i,
        e.s,
        e.o,
        e.split,
        e.history,
        e.skipHistory,
        e.x,
        e.boundary,
        e.receipt?.generation,
      ];
    });
  state.forward.seal = createHash('sha256')
    .update(JSON.stringify([state.forward.generation, state.forward.attempt, rows]))
    .digest('hex');
  settings.inventory.floor = 1;
  settings.coverage_start_at = '2026-12-01T12:00:00Z';
  appendFileSync(file, line('upgrade-probe'));
  const upgrade = await read(state);
  expect(upgrade.records).toMatchObject([{ key: 'claude-code:upgrade-probe' }]);
  expect(upgrade).toMatchObject({ coverage_complete: false, backlog_files: 0 });
  settings.inventory.floor = 2;
  settings.coverage_start_at = '2026-12-01T12:05:00Z';
  expect(await read(upgrade.state)).toMatchObject({ coverage_complete: true, backlog_files: 0 });
});

it('at 65 ms per open uses stat for unchanged files and fingerprints a change after reservation', async () => {
  for (let i = 0; i < 64; i++)
    writeFileSync(join(roots.claude, i + '.jsonl'), ' '.repeat(1024) + '\n');
  let clock = 0;
  const timer = vi.spyOn(Date, 'now').mockImplementation(() => clock);
  const io = {
    opendir,
    stat,
    open: async (path: string) => {
      clock += 65;
      return open(path, 'r');
    },
  };
  const settings = {
    enabled: true,
    workspaces: [cwd],
    session_check: null,
    inventory: { basis: 'b'.repeat(64), floor: 0 },
    coverage_start_at: null as string | null,
  };
  const log = vi.fn();
  try {
    const first = await reader.collect({ settings, log, reserve: () => {} }, { roots, io });
    expect(first).toMatchObject({ coverage_complete: true, backlog_files: 0 });
    expect(clock).toBeLessThan(8000);
    expect(log).toHaveBeenCalledWith(
      'usage_recheck',
      expect.objectContaining({ files: 65, stat_files: 65, bytes: 0 }),
    );
    settings.inventory.floor = first.state.inventory.attempt;
    settings.coverage_start_at = '2026-12-01T12:00:00Z';
    log.mockClear();
    const began = clock;
    const changed = await reader.collect(
      {
        settings,
        log,
        state: first.state,
        reserve: () => {
          writeFileSync(file, 'x' + ' '.repeat(99999) + '\n');
          utimesSync(file, 100000, 100000);
        },
      },
      { roots, io },
    );
    expect(clock - began).toBeLessThan(8000);
    expect(changed.coverage_complete).toBe(false);
    const check = log.mock.calls.find(([event]) => event === 'usage_recheck')?.[1];
    expect(check).toMatchObject({ files: 64, stat_files: 64 });
    expect(check.bytes).toBeGreaterThan(0);
  } finally {
    timer.mockRestore();
  }
});

it('verifies 1,101 unchanged files within budget at 65 ms per open and reopens a changed file', async () => {
  for (let i = 0; i < 1100; i++)
    writeFileSync(join(roots.claude, i + '.jsonl'), ' '.repeat(1024) + '\n');
  const settings = {
    enabled: true,
    workspaces: [cwd],
    session_check: null,
    inventory: { basis: 'b'.repeat(64), floor: 0 },
    coverage_start_at: null as string | null,
  };
  const log = vi.fn();
  let clock = 0;
  const timer = vi.spyOn(Date, 'now').mockImplementation(() => clock);
  const io = {
    opendir,
    stat,
    open: async (path: string) => {
      clock += 65;
      return open(path, 'r');
    },
  };
  const step = async (reserve = () => {}) => {
    log.mockClear();
    const store = openStore(home);
    const result = await reader.collect(
      { settings, log, state: store.source('usage').state, reserve },
      { roots, io },
    );
    store.source('usage').state = result.state;
    store.save();
    settings.inventory.floor = result.state.inventory.attempt;
    settings.coverage_start_at = '2026-12-01T12:00:00Z';
    return result;
  };
  try {
    // Start with real persisted fingerprints, then charge every open on
    // both the snapshot and the completing recheck.
    const initial = await reader.collect({ settings, reserve: () => {} }, { roots });
    const store = openStore(home);
    store.source('usage').state = initial.state;
    store.save();
    settings.inventory.floor = 1;
    settings.coverage_start_at = '2026-12-01T12:00:00Z';
    const stable = await step();
    expect(stable).toMatchObject({ coverage_complete: true, backlog_files: 0 });
    expect(clock).toBeLessThan(8000);
    expect(log).toHaveBeenCalledWith(
      'usage_recheck',
      expect.objectContaining({ files: 1101, stat_files: 1101, bytes: 0 }),
    );
    const changed = await step(() => {
      writeFileSync(file, 'x' + ' '.repeat(99999) + '\n');
      utimesSync(file, 100000, 100000);
    });
    expect(changed.coverage_complete).toBe(false);
    const check = log.mock.calls.find(([event]) => event === 'usage_recheck')?.[1];
    expect(check).toMatchObject({ files: 1100, stat_files: 1100 });
    expect(check.bytes).toBeGreaterThan(0);
  } finally {
    timer.mockRestore();
  }
});

it('prepares 1101 cold fingerprints across slow passes and requires one complete stat sweep', async () => {
  for (let i = 0; i < 1100; i++)
    writeFileSync(join(roots.claude, i + '.jsonl'), ' '.repeat(256) + '\n');
  const settings = {
    enabled: true,
    workspaces: [cwd],
    session_check: null,
    inventory: { basis: 'b'.repeat(64), floor: 0 },
    coverage_start_at: null as string | null,
  };
  let clock = 0;
  const timer = vi.spyOn(Date, 'now').mockImplementation(() => clock);
  const io = {
    opendir,
    stat,
    open: async (path: string) => {
      clock += 65;
      return open(path, 'r');
    },
  };
  try {
    // Keep the 14-pass preparation bound. Previously listed files that
    // missed that first snapshot now also need a read and a binding open.
    const readsPerPass = Math.floor(5600 / (2 * 65));
    let backlog = Infinity;
    for (let i = 0; i < 14 + Math.ceil(1101 / readsPerPass); i++) {
      const store = openStore(home);
      const log = vi.fn();
      const result = await reader.collect(
        { settings, log, state: store.source('usage').state, reserve: () => {} },
        { roots, io },
      );
      if (result.coverage_complete) {
        expect(backlog).toBeLessThan(Infinity);
        expect(log).toHaveBeenCalledWith(
          'usage_recheck',
          expect.objectContaining({ files: 1101, stat_files: 1101 }),
        );
        return;
      }
      if (result.state.forward.preparing) {
        expect(i).toBeLessThan(14);
        expect(backlog).toBe(Infinity);
        expect(result.state.forward.replay).toHaveLength(
          1101 - Object.keys(result.state.files).length,
        );
      } else {
        expect(result.backlog_files).toBeGreaterThan(0);
        expect(result.backlog_files).toBeLessThan(backlog);
        backlog = result.backlog_files;
      }
      store.source('usage').state = result.state;
      store.save();
      settings.inventory.floor = result.state.inventory.attempt;
      settings.coverage_start_at = '2026-12-01T12:00:00Z';
    }
    throw Error('cold preparation did not converge');
  } finally {
    timer.mockRestore();
  }
});

it('opens and verifies the fingerprint when path stat cannot establish identity', async () => {
  const first = await pass();
  const log = vi.fn();
  const settings = {
    enabled: true,
    workspaces: [cwd],
    session_check: null,
    inventory: { basis: 'b'.repeat(64), floor: 1 },
    coverage_start_at: '2026-12-01T12:00:00Z',
  };
  const result = await reader.collect(
    { settings, state: first.state, log, reserve: () => {} },
    { roots, io: { open, opendir, stat: noIdentity } },
  );
  const check = log.mock.calls.find(([event]) => event === 'usage_recheck')?.[1];
  expect(check).toMatchObject({ files: 1, stat_files: 0 });
  expect(check.bytes).toBeGreaterThan(0);
  expect(result.coverage_complete).toBe(true);
});

it('delivers four successive turns when libuv substitutes ctime for birth time', async () => {
  // Supply a deterministic ten-millisecond ctime tick per append even
  // on a filesystem whose native timestamp precision is coarser.
  let tick = 1700000000000000000n;
  function substitute<T extends { ctimeNs: bigint; birthtimeNs: bigint }>(info: T) {
    info.ctimeNs = tick;
    info.birthtimeNs = info.ctimeNs;
    return info;
  }
  const io = {
    opendir,
    stat: async (path: string) => substitute(await stat(path, { bigint: true })),
    open: async (path: string) => {
      const handle = await open(path, 'r');
      return {
        read: handle.read.bind(handle),
        close: () => handle.close(),
        stat: async (options?: { bigint?: boolean }) =>
          options?.bigint ? substitute(await handle.stat({ bigint: true })) : handle.stat(),
      };
    },
  };
  const step = async (floor: number) => {
    const store = openStore(home);
    const settings = {
      enabled: true,
      workspaces: [cwd],
      session_check: null,
      inventory: { basis: 'b'.repeat(64), floor },
      coverage_start_at: floor ? '2026-12-01T12:00:00Z' : null,
    };
    const result = await reader.collect(
      { settings, state: store.source('usage').state, reserve: () => {} },
      { roots, io, limits: { maxBytes: 8192 } },
    );
    store.source('usage').state = result.state;
    store.save();
    return result;
  };
  expect((await step(0)).coverage_complete).toBe(true);
  let end = 100001;
  for (let floor = 1; floor <= 4; floor++) {
    tick += 10000000n;
    const text = line('append' + floor);
    appendFileSync(file, text);
    end += Buffer.byteLength(text);
    const result = await step(floor);
    expect(result).toMatchObject({
      coverage_complete: true,
      backlog_files: 0,
      records: [{ key: 'claude-code:append' + floor }],
    });
    expect(Object.values(result.state.files)).toMatchObject([{ o: end, s: end }]);
  }
});

it.each(['missing', 'changed'])(
  'fingerprints %s birth evidence without declaring replacement',
  async (mode) => {
    let reserved = false;
    const inspect = async () => {
      const info = await stat(file, { bigint: true });
      info.birthtimeNs = mode === 'missing' ? 0n : reserved ? 200n : 100n;
      return info;
    };
    const io = {
      opendir,
      stat: inspect,
      open: async (path: string) => {
        const handle = await open(path, 'r');
        return { read: handle.read.bind(handle), close: () => handle.close(), stat: inspect };
      },
    };
    const log = vi.fn();
    const settings = {
      enabled: true,
      workspaces: [cwd],
      session_check: null,
      inventory: { basis: 'b'.repeat(64), floor: 0 },
      coverage_start_at: null,
    };
    const result = await reader.collect(
      {
        settings,
        log,
        reserve: () => {
          reserved = true;
        },
      },
      { roots, io, limits: { maxBytes: 8192 } },
    );
    expect(result).toMatchObject({ coverage_complete: true, backlog_files: 0 });
    const check = log.mock.calls.find(([event]) => event === 'usage_recheck')?.[1];
    expect(check).toMatchObject({ files: 1, stat_files: 0 });
    expect(check.bytes).toBeGreaterThan(0);
  },
);

// Captured from d41577fb34147f2eff6f7985e3884a7d2ffd96ba collect + openStore.save.
// Root ".", live.jsonl (100000 spaces + LF), 8192 bytes, time 1700000000000.
// Bigint stat at capture: dev 10, ino 2^53, birth 100, ctime and mtime 200.
// Keep the original combined fileId, generation and seal through disk reload.
// The preparing fixture also listed bad.jsonl whose open threw at floor zero.
it.each([
  'unchanged',
  'device',
  'preparing device',
  'interrupted preparing device',
  'full-width inode',
  'birth follows ctime',
])('starts a fresh reservation on d41577fb combined-seal migration: %s', async (change) => {
  const { deliver } = await import(
    /* @vite-ignore */ new URL(
      '../../../tools/docket-sync/sources/usage-outside.mjs',
      import.meta.url,
    ).href
  );
  const preparing = change.endsWith('preparing device');
  const fixture = preparing ? 'dkt836-d41577fb-preparing.json' : 'dkt836-d41577fb.json';
  copyFileSync(new URL('../fixtures/' + fixture, import.meta.url), join(home, 'state.json'));
  const store = openStore(home);
  const state = store.source('usage').state;
  expect(Object.values(state.files)).toMatchObject([
    { fileId: '1368bed884a330682bd6685580c69a692159dc2cce55f76f7d5cfd3b716c6270' },
  ]);
  expect(!!state.forward.preparing).toBe(preparing);
  const changed = change !== 'unchanged';
  if (changed) {
    writeFileSync(
      file,
      (' '.repeat(50000) + '\n' + line('replacement')).padEnd(100000, ' ') + '\n',
    );
  } else appendFileSync(file, line('after-upgrade'));
  const inspect = async () =>
    Object.assign(await stat(file, { bigint: true }), {
      dev: change.endsWith('device') ? 11n : 10n,
      ino: change === 'full-width inode' ? 9007199254740993n : 9007199254740992n,
      birthtimeNs: change === 'birth follows ctime' ? 10000200n : 100n,
      mtimeNs: 10000200n,
      ctimeNs: 10000200n,
    });
  const io = {
    stat: inspect,
    opendir: (path: string) => opendir(path === '.' ? roots.claude : path),
    open: async () => {
      const handle = await open(file, 'r');
      return { read: handle.read.bind(handle), close: () => handle.close(), stat: inspect };
    },
  };
  const settings = {
    enabled: true,
    workspaces: [cwd],
    session_check: null,
    inventory: { basis: 'a'.repeat(64), floor: 1 },
    coverage_start_at: '2026-12-01T12:00:00Z',
  };
  const post = vi.fn();
  const reserve = (key: unknown) => deliver({ key, docket: { post }, source: reader });
  const run = (prior: unknown, maxBytes: number) =>
    reader.collect(
      { settings, state: prior, reserve },
      { roots: { ...roots, claude: '.' }, io, limits: { maxBytes } },
    );
  if (change === 'interrupted preparing device') {
    const fail = vi.spyOn(io, 'open').mockRejectedValueOnce(Error('transient'));
    const partial = await run(state, 8192);
    fail.mockRestore();
    expect(partial.state.forward.preparing).toBe(true);
    expect(partial.state.files).toMatchObject(state.files);
    store.source('usage').state = partial.state;
    store.save();
    settings.inventory.floor++;
    post.mockClear();
  }
  const upgrade = await run(openStore(home).source('usage').state, 8192);
  expect(upgrade.coverage_complete).toBe(false);
  const fresh = createHash('sha256')
    .update(
      JSON.stringify([
        'forward',
        settings.inventory.basis,
        settings.inventory.floor,
        settings.coverage_start_at,
        null,
      ]),
    )
    .digest('hex');
  expect(post.mock.calls[0]?.[1].reservation.basis).toBe(fresh);
  if (changed) {
    expect(upgrade.backlog_files).toBe(1);
    expect(Object.values(upgrade.state.files)).toMatchObject([{ o: 0 }]);
  } else expect(upgrade.records).toMatchObject([{ key: 'claude-code:after-upgrade' }]);
  store.source('usage').state = upgrade.state;
  store.save();
  settings.inventory.floor++;
  settings.coverage_start_at = '2026-12-01T12:05:00Z';
  if (preparing) {
    const retry = await run(openStore(home).source('usage').state, 8192);
    expect(retry).toMatchObject({ coverage_complete: false, backlog_files: 1, records: [] });
    store.source('usage').state = retry.state;
    store.save();
    settings.inventory.floor++;
  }
  const next = await run(openStore(home).source('usage').state, 256 * 1024);
  expect(next.coverage_complete).toBe(true);
  if (changed) expect(next.records).toMatchObject([{ key: 'claude-code:replacement' }]);
  else expect(next.records).toEqual([]);
});

const interruptions = [
  'replay-list',
  'list-open',
  'split-list',
  'open-list',
  'list-open-list',
  'seal-open',
  'split-list-open:seal',
  'split-list-open:generation',
  'split-list-open:attempt',
  'split-list-open:subset',
  'split-list-open:subsetSeal',
  'split-list-open:validEdit',
  'split-list-open:noReplay',
  'split-list-open:files',
  'split-list-open:filesArray',
  'split-list-open:version',
  'split-list-open:forward',
  'split-list-open:nested',
  'split-list-open:missingForward',
  'split-list-open:nullState',
  'split:row',
];
it.each(interruptions)('keeps replay blocking through disk reloads after %s', async (scenario) => {
  const [mode = '', damage] = scenario.split(':');
  const log = vi.fn();
  const secondFile = join(roots.claude, 'second.jsonl');
  const pair = damage && !['seal', 'generation', 'attempt', 'row'].includes(damage);
  if (pair) writeFileSync(secondFile, '');
  let dev = 10n;
  let floor = 0;
  const inspect = async () =>
    Object.assign(await stat(file, { bigint: true }), {
      dev,
      ino: 9007199254740992n,
      birthtimeNs: 100n,
      mtimeNs: 200n,
      ctimeNs: 200n,
    });
  async function step(failure = '', maxBytes = 8192) {
    const store = openStore(home);
    const source = store.source('usage');
    const settings = {
      enabled: true,
      workspaces: [cwd],
      session_check: null,
      inventory: { basis: 'a'.repeat(64), floor },
      coverage_start_at: floor ? '2026-12-01T12:00:00Z' : null,
    };
    const io = {
      stat: (path: string) =>
        path.endsWith('second.jsonl') ? stat(secondFile, { bigint: true }) : inspect(),
      opendir(path: string) {
        if (failure === 'list' && path !== '.') throw Error('listing');
        return opendir(path === '.' ? roots.claude : path);
      },
      async open(path: string) {
        if (failure === 'open' || path.endsWith('bad.jsonl')) throw Error('open');
        if (path.endsWith('second.jsonl')) return open(secondFile, 'r');
        const handle = await open(file, 'r');
        return { read: handle.read.bind(handle), close: () => handle.close(), stat: inspect };
      },
    };
    const result = await reader.collect(
      { settings, log, state: source.state, reserve() {} },
      { roots: { ...roots, claude: '.' }, io, limits: { maxBytes } },
    );
    source.state = result.state;
    store.save();
    expect(result.state.inventory.attempt).toBe(++floor);
    return result;
  }
  if (mode.startsWith('split')) {
    const bad = join(roots.claude, 'bad.jsonl');
    writeFileSync(bad, '');
    expect((await step()).state.forward.preparing).toBe(true);
    rmSync(bad);
  } else {
    copyFileSync(
      new URL('../fixtures/dkt836-d41577fb-preparing.json', import.meta.url),
      join(home, 'state.json'),
    );
    floor = 1;
  }
  if (mode !== 'replay-list' && mode !== 'split')
    for (const failure of mode.replace('split-', '').split('-'))
      if (failure === 'seal') {
        const store = openStore(home);
        store.source('usage').state.forward.seal = '0'.repeat(64);
        store.save();
      } else expect((await step(failure)).coverage_complete).toBe(false);
  if (damage) {
    // Damage a cursor or replay membership on disk, then normalize twice.
    const path = join(home, 'state.json');
    const doc = JSON.parse(readFileSync(path, 'utf8'));
    const state = doc.sources.usage.state;
    const live = 'e417f8696e4c2097';
    if (damage === 'row') {
      expect(state.forward.replay ?? []).not.toContain(live);
      state.files[live].o = 'bad';
    } else if (pair) {
      expect(state.files).toEqual({});
      const replay = state.forward.replay;
      expect(replay).toHaveLength(2);
      expect(replay).toContain(live);
      if (damage === 'files') state.files = null;
      else if (damage === 'filesArray') state.files = [];
      else if (damage === 'version') state.v = '1';
      else if (damage === 'forward') state.forward = null;
      else if (damage === 'missingForward') delete state.forward;
      else if (damage === 'nullState') doc.sources.usage.state = null;
      else if (damage === 'nested') doc.sources.usage.state = { wrong: state };
      else if (damage === 'noReplay') delete state.forward.replay;
      else {
        replay[replay.indexOf(live)] = (damage === 'validEdit' ? '0' : 'z') + live.slice(1);
        if (damage === 'subsetSeal') state.forward.seal = 'z' + state.forward.seal.slice(1);
      }
    } else {
      expect(state.files).toEqual({});
      expect(state.forward.replay).toEqual([live]);
      state.forward[damage] = damage === 'attempt' ? -1 : 'z' + state.forward[damage].slice(1);
    }
    writeFileSync(path, JSON.stringify(doc));
    const reopened = openStore(home);
    if (!pair && damage !== 'row')
      expect(reopened.source('usage').state.forward?.attempt).toBeUndefined();
    reopened.save();
  }
  dev = 11n;
  writeFileSync(file, (' '.repeat(50000) + '\n' + line('replacement')).padEnd(100000, ' ') + '\n');
  if (mode === 'replay-list') {
    expect((await step()).backlog_files).toBe(1);
    expect((await step('list')).coverage_complete).toBe(false);
  }
  const first = await step();
  if (mode === 'list-open' || mode === 'seal-open') {
    // DKT-836 note 322137. The denied identity may have moved. The
    // replacement can only finish coverage after a visible interval break.
    expect(first).toMatchObject({ coverage_complete: false, backlog_files: 2 });
    expect(log).toHaveBeenCalledWith('usage_source_gap', { files: 1 });
  }
  const second = await step();
  expect(second).toMatchObject({ coverage_complete: false, backlog_files: 1, records: [] });
  for (const pass of [first, second]) {
    expect(Object.keys(pass.state.files)).toHaveLength(pair ? 2 : 1);
    expect(pass.state.files.e417f8696e4c2097).toMatchObject({ o: 0, split: 0 });
  }
  expect(await step('', 262144)).toMatchObject({
    coverage_complete: true,
    backlog_files: 0,
    records: [{ key: 'claude-code:replacement' }],
  });
});

// Exercise persisted state, including normalization on both sides of a restart.
function diskReader() {
  let floor = 0;
  return async (fault = '', maxBytes = 8192) => {
    const store = openStore(home);
    const source = store.source('usage');
    let triggered = false;
    function fail(point: string) {
      if (point === fault) {
        triggered = true;
        throw Error(point);
      }
    }
    let opens = 0;
    const io = {
      opendir(path: string) {
        if (path === roots.codex) fail('list');
        return opendir(path);
      },
      stat: async (path: string) => {
        fail('path stat');
        // Force handle verification when testing the final sweep.
        if (fault.startsWith('verify')) throw Error('no stat shortcut');
        return stat(path, { bigint: true });
      },
      async open(path: string) {
        const stage = ['snapshot', 'read', 'bind', 'verify'][opens++];
        fail(stage + ' open');
        const handle = await open(path, 'r');
        let reads = 0;
        return {
          stat: () => {
            fail(stage + ' stat');
            return handle.stat({ bigint: true });
          },
          read(buffer: Buffer, offset: number, length: number, position: number) {
            fail(stage + ' sample ' + ++reads);
            return handle.read(buffer, offset, length, position);
          },
          close: () => handle.close(),
        };
      },
    };
    const settings = {
      enabled: true,
      workspaces: [cwd],
      session_check: null,
      inventory: { floor, basis: 'a'.repeat(64) },
      coverage_start_at: floor ? '2026-12-01T12:00:00Z' : null,
    };
    const result = await reader.collect(
      {
        settings,
        state: source.state,
        reserve(_key: unknown, snapshot: unknown) {
          if (snapshot) {
            source.state = snapshot;
            store.save();
          }
          fail('reserve');
        },
      },
      { roots, io, limits: { maxBytes, chunkBytes: 512 } },
    );
    if (fault) expect(triggered, fault).toBe(true);
    source.state = result.state;
    store.save();
    floor++;
    return result;
  };
}

const unread = () => ' '.repeat(50000) + '\n' + line('unread');
async function expectReplay(step: ReturnType<typeof diskReader>) {
  for (let i = 0; i < 3; i++) {
    const result = await step();
    expect(result).toMatchObject({ coverage_complete: false, records: [] });
    expect(result.backlog_files).toBeGreaterThan(0);
  }
  expect(await step('', 262144)).toMatchObject({
    coverage_complete: true,
    backlog_files: 0,
    records: [{ key: 'claude-code:unread' }],
  });
}

const initialFailures = [
  'carry',
  'reissue',
  'newAfterSeal',
  'budget',
  'snapshot stat',
  'snapshot sample 1',
  'snapshot sample 2',
  'snapshot sample 3',
  'list',
  'reserve',
];
it.each(initialFailures)('listed obligation survives initial %s', async (failure) => {
  const step = diskReader();
  if (failure === 'reserve') {
    await expect(step('reserve', 180)).rejects.toThrow('reserve');
  } else if (failure === 'newAfterSeal') {
    rmSync(file);
    await step();
  } else {
    const fault = failure === 'carry' || failure === 'reissue' ? 'snapshot open' : failure;
    const first = failure === 'budget' ? await step('', 180) : await step(fault);
    expect(first.coverage_complete).toBe(false);
    if (failure === 'reissue') await step(fault);
  }
  appendFileSync(file, unread());
  await expectReplay(step);
});

const laterFailures = [
  'path stat',
  'snapshot open',
  'snapshot stat',
  'read open',
  'read stat',
  'read sample 1',
  'read sample 2',
  'bind open',
  'verify open',
  'verify stat',
  ...Object.entries({ snapshot: 5, bind: 7, verify: 4 }).flatMap(([stage, length]) =>
    Array.from({ length }, (_, n) => stage + ' sample ' + (n + 1)),
  ),
];
it.each(laterFailures)('verified offset survives %s during append', async (fault) => {
  const step = diskReader();
  expect((await step()).coverage_complete).toBe(true);
  appendFileSync(file, line('unread') + ' '.repeat(50000) + '\n');
  const pass = await step(fault);
  expect(pass.coverage_complete).toBe(false);
  expect(Object.values(pass.state.files)).toMatchObject([
    { o: pass.records.length ? 100001 + Buffer.byteLength(line('unread')) : 100001 },
  ]);
  const drained = await step('', 262144);
  expect(drained.coverage_complete).toBe(true);
  expect([...pass.records, ...drained.records]).toMatchObject([{ key: 'claude-code:unread' }]);
});

const checkpointFields = {
  state:
    'v files forward inventory listed_ids pending_new waiting scan_after urgent_after next session',
  forward: 'seal generation attempt preparing replay cold identities hold retryCheck',
  inventory: 'scope generation reader attempt time outcome',
  row: 'i o s split history skipHistory x replayUntil stableId fileId stamp boundary revision receipt proof pin attempts ambiguous needsBytes sid code pathVersion workspaceCode u',
  receipt: 'source interpretation generation offset inode anchor members due misses',
  proof: 'inode size anchor seal placed',
  pin: 'at observedSize proof',
  session: 'key at',
  hold: 'ms files',
};
const fields = Object.entries(checkpointFields).flatMap(([name, keys]) =>
  keys.split(' ').map((key) => name + '.' + key),
);
const structural = [
  'residual',
  'legacyNoSplit',
  'missingBoth',
  'badInventory',
  'legacyNext',
  'sibling',
  'nullSibling',
];
it.each([...fields, ...structural])('keeps unread bytes after damage to %s', async (damage) => {
  const step = diskReader();
  await step();
  if (structural.includes(damage) && !['residual', 'legacyNoSplit'].includes(damage)) {
    await step('list');
    await step('snapshot open');
  }
  const path = join(home, 'state.json');
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const state = doc.sources.usage.state;
  const [id] = Object.keys(state.files);
  const row = state.files[id!];
  if (damage === 'sibling' || damage === 'nullSibling') {
    doc.sources.other = damage === 'sibling' ? { state: null } : null;
    expect(state.forward.replay).toHaveLength(1);
  } else if (structural.includes(damage)) {
    delete state.forward;
    if (damage === 'badInventory') state.inventory = null;
    else if (damage.startsWith('legacy')) state.next = 'recent';
    else delete state.inventory;
    if (row) delete row.split;
  } else {
    const [section, key] = damage.split('.');
    // For optional objects construct only the parent under test, leaving
    // its other fields well formed and every unrelated section untouched.
    const digest = 'a'.repeat(64);
    const proof = { inode: row.i, size: row.o, anchor: digest, seal: digest, placed: [id] };
    const targets = {
      state,
      row,
      forward: state.forward,
      inventory: state.inventory,
      get receipt() {
        return (row.receipt ??= {
          source: id,
          interpretation: digest,
          generation: digest,
          offset: row.o,
          inode: row.i,
          anchor: null,
          members: {},
          due: [],
          misses: 0,
        });
      },
      get proof() {
        return (row.proof ??= proof);
      },
      get pin() {
        return (row.pin ??= { at: 1, observedSize: row.s, proof });
      },
      get session() {
        return (state.session ??= { key: digest, at: 1 });
      },
      get hold() {
        return (state.forward.hold ??= { ms: 20, files: 2 });
      },
    };
    targets[section as keyof typeof targets][key!] = 'bad';
  }
  writeFileSync(path, JSON.stringify(doc));
  appendFileSync(file, unread());
  await expectReplay(step);
  if (damage === 'sibling' || damage === 'nullSibling') {
    expect(openStore(home).state.sources.other).toBeUndefined();
  }
});

// Inventory races use real entries. Only the read-handle swap substitutes
// device/inode metadata. Reopen the durable checkpoint on every pass.
function inventoryReader(module = reader) {
  let floor = 0;
  return async (overrides: object = {}, maxBytes = 8192) => {
    const store = openStore(home);
    const source = store.source('usage');
    const settings = {
      enabled: true,
      workspaces: [cwd],
      session_check: null,
      inventory: { floor, basis: 'a'.repeat(64) },
      coverage_start_at: floor ? '2026-12-01T12:00:00Z' : null,
    };
    const log = vi.fn();
    const result = await module.collect(
      { settings, log, state: source.state, reserve() {} },
      { roots, io: { open, opendir, stat, ...overrides }, limits: { maxBytes } },
    );
    source.state = result.state;
    store.save();
    floor++;
    return {
      ...result,
      interrupted: log.mock.calls.some(([name]) => name === 'usage_listing_incomplete'),
      sourceGap: log.mock.calls.some(([name]) => name === 'usage_source_gap'),
    };
  };
}

it('322137 breaks the interval once when a denied bad.jsonl disappears', async () => {
  const step = inventoryReader();
  const bad = join(roots.claude, 'bad.jsonl');
  writeFileSync(bad, unread());
  const denied = await step({
    open(path: string) {
      if (path === bad) throw Error('denied');
      return open(path, 'r');
    },
  });
  expect(denied).toMatchObject({ coverage_complete: false, sourceGap: false });
  expect(denied.state.forward.replay).toHaveLength(1);
  rmSync(bad);
  expect(await step()).toMatchObject({
    coverage_complete: false,
    sourceGap: true,
    backlog_files: 1,
  });
  expect(await step()).toMatchObject({
    coverage_complete: true,
    sourceGap: false,
    backlog_files: 0,
  });
});

function interruptedListing() {
  return {
    opendir(path: string) {
      if (path === roots.codex) throw Error('listing');
      return opendir(path);
    },
  };
}

// Run these wire-behavior regressions independently of the enumeration so
// the old revision fails at the decision on the complete traversal.
it('322396 mixed: unrelated open failure and interrupted list preserve historical EOF', async () => {
  const step = inventoryReader(sourceModule);
  writeFileSync(file, ' '.repeat(50000) + '\n');
  await step();
  const baseline = await step();
  expect(baseline.coverage_complete).toBe(true);
  expect(Object.values(baseline.state.files)).toMatchObject([
    { o: 50001, s: 50001, split: 50001, history: 0 },
  ]);
  const other = join(roots.claude, 'other.jsonl');
  writeFileSync(other, '');
  const failed = await step({
    open(path: string) {
      if (path === other) throw Error('open');
      return open(path, 'r');
    },
  });
  expect(failed.coverage_complete).toBe(false);
  expect((await step(interruptedListing())).coverage_complete).toBe(false);
  rmSync(file);
  expect(await step()).toMatchObject({
    coverage_complete: true,
    backlog_files: 0,
    sourceGap: false,
  });
});

it('322396 firstList: a newly observed identity survives reuse of its name', async () => {
  rmSync(file);
  const child = join(roots.claude, 'child');
  mkdirSync(child);
  const original = join(child, 'a.jsonl');
  const step = inventoryReader(sourceModule);
  await step();
  await step();
  writeFileSync(original, ' \n' + unread());
  const opened = vi.fn(open);
  const partial = await step({ ...interruptedListing(), open: opened });
  expect(opened).toHaveBeenCalledWith(original, 'r');
  expect(partial).toMatchObject({
    coverage_complete: false,
    records: [],
    sourceGap: false,
  });
  const moved = await step({
    opendir(path: string) {
      if (path === child) {
        renameSync(original, file);
        writeFileSync(original, '');
      }
      return opendir(path);
    },
  });
  expect(moved).toMatchObject({ coverage_complete: false, backlog_files: 1, sourceGap: true });
  expect(await step({}, 262144)).toMatchObject({
    coverage_complete: true,
    records: [{ key: 'claude-code:unread' }],
  });
});

it.each(['kept', 'skipped floor'])(
  '322396 historical prefix after interruption: %s',
  async (mode) => {
    const initial = await sourceModule.collect(
      {
        settings: {
          enabled: true,
          workspaces: [cwd],
          session_check: null,
          inventory: { basis: 'a'.repeat(64), floor: 0 },
          coverage_start_at: null,
        },
        reserve() {},
      },
      { roots, limits: { maxBytes: 8192 } },
    );
    const read = (state: unknown, floor: number, io: object) =>
      sourceModule.collect(
        {
          state,
          reserve() {},
          settings: {
            enabled: true,
            workspaces: [cwd],
            session_check: null,
            inventory: { basis: 'a'.repeat(64), floor },
            coverage_start_at: '2026-12-01T12:00:00Z',
          },
        },
        { roots, limits: { maxBytes: 8192 }, io: { open, stat, opendir, ...io } },
      );
    const partial = await read(initial.state, 1, interruptedListing());
    if (mode === 'kept') {
      // The second interrupted listing was saved but never accepted.
      const rejected = await read(partial.state, 2, interruptedListing());
      const resumed = await read(rejected.state, 2, {});
      expect(resumed).toMatchObject({ coverage_complete: true, backlog_files: 0 });
      expect(Object.values(resumed.state.files)).toMatchObject([{ o: 100001, split: 100001 }]);
    }
    const next = await read(partial.state, mode === 'kept' ? 2 : 3, {});
    expect(next.coverage_complete).toBe(mode === 'kept');
    expect(next.backlog_files).toBe(mode === 'kept' ? 0 : 1);
    expect(Object.values(next.state.files)).toMatchObject([{ o: mode === 'kept' ? 100001 : 0 }]);
  },
);

it('322396 listing interrupted at each point keeps successive observations until completion', async () => {
  const step = inventoryReader(sourceModule);
  const baseline = await step();
  const first = join(roots.claude, 'first.jsonl');
  writeFileSync(first, unread());
  const hold = async () => {
    const result = await step(interruptedListing());
    expect(result).toMatchObject({
      interrupted: true,
      coverage_complete: false,
      records: [],
      sourceGap: false,
    });
    expect(result.state.files).toEqual(baseline.state.files);
    expect(result.state.forward.seal).toBe(baseline.state.forward.seal);
    expect(result.state.forward.attempt).toBe(baseline.state.forward.attempt);
  };
  await hold();
  renameSync(first, join(home, 'removed'));
  writeFileSync(first, '');
  await hold();
  appendFileSync(file, 'part');
  await hold();
  rmSync(file);
  expect(await step()).toMatchObject({
    coverage_complete: false,
    backlog_files: 2,
    sourceGap: true,
  });
  expect(await step()).toMatchObject({
    coverage_complete: true,
    backlog_files: 0,
    sourceGap: false,
  });
});

// Ruling 322137, clauses 2 and 3. Only bytes beyond the certified
// historical prefix create a forward obligation when the file disappears.
it.each(['pruneList', 'pruneOpen', 'pruneRepeatList', 'straddle', 'straddleList', 'straddleOpen'])(
  'distinguishes history from an unread suffix after %s',
  async (mode) => {
    const step = inventoryReader();
    const suffix = mode.startsWith('straddle') ? 'part' : '';
    writeFileSync(file, ' '.repeat(50000) + '\n' + suffix);
    for (let i = 0; i < 2; i++) {
      const result = await step();
      expect(result.coverage_complete).toBe(!suffix);
      expect(Object.values(result.state.files)).toMatchObject([
        { o: 50001, s: 50001 + suffix.length, split: 50001, history: 0 },
      ]);
    }
    if (mode.endsWith('List')) {
      const interrupted = {
        opendir(path: string) {
          if (path === roots.codex) throw Error('listing');
          return opendir(path);
        },
      };
      expect((await step(interrupted)).coverage_complete).toBe(false);
      if (mode === 'pruneRepeatList')
        expect((await step(interrupted)).coverage_complete).toBe(false);
    }
    if (mode.endsWith('Open')) {
      const deny = async () => {
        throw Error('unavailable');
      };
      expect((await step({ open: deny, stat: deny })).coverage_complete).toBe(false);
    }
    rmSync(file);
    expect(await step()).toMatchObject({
      coverage_complete: !suffix,
      sourceGap: !!suffix,
      backlog_files: suffix ? 1 : 0,
    });
    expect(await step()).toMatchObject({ coverage_complete: true, sourceGap: false });
  },
);

it.each(['denied', 'preparing', 'partial', 'visible', 'reused', 'interrupted'])(
  'F1 keeps the unread identity across a rename: %s',
  async (mode) => {
    rmSync(file);
    const child = join(roots.claude, 'child');
    mkdirSync(child);
    const original = join(child, 'a.jsonl');
    const step = inventoryReader();
    await step();
    await step();
    const deny = {
      open: async () => {
        throw Error('denied');
      },
    };
    const prefix = mode === 'denied' ? '' : line('first');
    writeFileSync(original, prefix + unread());
    const first = await step(mode === 'denied' ? deny : {});
    expect(first.coverage_complete).toBe(false);
    if (mode !== 'denied') expect(first.records).toMatchObject([{ key: 'claude-code:first' }]);
    if (mode === 'preparing') {
      appendFileSync(original, '\n');
      expect((await step(deny)).coverage_complete).toBe(false);
    }
    if (mode === 'interrupted') {
      const interrupted = await step({
        opendir(path: string) {
          if (path === roots.codex) throw Error('listing');
          return opendir(path);
        },
      });
      expect(interrupted.coverage_complete).toBe(false);
      expect(Object.values(interrupted.state.files)).toMatchObject([
        { o: Buffer.byteLength(prefix) },
      ]);
    }
    if (mode === 'visible') renameSync(original, file);
    else {
      const moved = await step({
        opendir(path: string) {
          if (path === child) {
            renameSync(original, file);
            if (mode === 'reused' || mode === 'interrupted') writeFileSync(original, '');
          }
          return opendir(path);
        },
      });
      expect(moved.coverage_complete).toBe(false);
      expect(moved.backlog_files).toBeGreaterThan(0);
      if (mode === 'reused' || mode === 'interrupted') rmSync(original);
      // Note 322137. A missed rename breaks the interval. A subsequent
      // discovery in the fresh interval must read the whole file again.
      expect(moved.sourceGap).toBe(true);
      expect(await step({}, 262144)).toMatchObject({
        coverage_complete: true,
        backlog_files: 0,
        records: [...(prefix ? [{ key: 'claude-code:first' }] : []), { key: 'claude-code:unread' }],
      });
      return;
    }
    const found = await step();
    expect(found).toMatchObject({ coverage_complete: false, backlog_files: 1, records: [] });
    expect(Object.values(found.state.files)).toMatchObject([{ o: Buffer.byteLength(prefix) }]);
    expect(await step({}, 262144)).toMatchObject({
      coverage_complete: true,
      backlog_files: 0,
      records: [{ key: 'claude-code:unread' }],
    });
  },
);

it.skipIf(process.platform === 'win32').each(['single', 'collision'])(
  'F2 rejects non-round-tripping POSIX names: %s',
  async (mode) => {
    rmSync(file);
    const step = inventoryReader();
    await step();
    const raw = Buffer.concat([
      Buffer.from(roots.claude + '/'),
      Buffer.from([255]),
      Buffer.from('.jsonl'),
    ]);
    writeFileSync(raw, line('unread'));
    if (mode === 'collision') writeFileSync(join(roots.claude, '\uFFFD.jsonl'), '');
    const attempts = vi.fn(open);
    for (let i = 0; i < 2; i++)
      expect((await step({ open: attempts })).coverage_complete).toBe(false);
    if (mode === 'single') expect(attempts).not.toHaveBeenCalled();
    renameSync(raw, file);
    expect(await step()).toMatchObject({
      coverage_complete: false,
      records: [{ key: 'claude-code:unread' }],
    });
    expect((await step()).coverage_complete).toBe(true);
  },
);

it('F2 rejects repeated inventory IDs even with round-tripping names', async () => {
  const step = inventoryReader();
  roots.codex = roots.claude;
  const result = await step();
  expect(result.coverage_complete).toBe(false);
});

it.each(['device', 'differentInode'])(
  'F3 rejects data from a different read handle: %s',
  async (mode) => {
    rmSync(file);
    const step = inventoryReader();
    await step();
    const other = join(home, 'alternate');
    writeFileSync(file, line('unread'));
    writeFileSync(other, ' '.repeat(Buffer.byteLength(line('unread')) - 1) + '\n');
    let opens = 0;
    const result = await step({
      async open(path: string) {
        if (++opens !== 2) return open(path, 'r');
        const h = await open(other, 'r');
        const info = await stat(path, { bigint: true });
        info.dev += 1n;
        if (mode === 'differentInode') info.ino += 1n;
        return { stat: async () => info, read: h.read.bind(h), close: () => h.close() };
      },
    });
    expect(result).toMatchObject({ coverage_complete: false, backlog_files: 1, records: [] });
    expect(Object.values(result.state.files)).toMatchObject([{ o: 0 }]);
    expect(await step()).toMatchObject({
      coverage_complete: true,
      records: [{ key: 'claude-code:unread' }],
    });
  },
);

const contextLine = JSON.stringify({ type: 'turn_context', payload: { cwd } }) + '\n';
async function radarPass() {
  rmSync(file);
  const path = join(roots.codex, 'large.jsonl');
  writeFileSync(path, contextLine.repeat(5000));
  const initial = await pass();
  const domain = startDomain();
  onTestFinished(() => domain.cleanup());
  const at = '2026-12-01T16:00:00.000Z';
  domain.write(OWNER_ACTOR, (w, services) => services.usage.setSettings(w, { enabled: true }));
  const settings = domain.services.usage.syncConfig(domain.read()).settings;
  const read = (state: Parameters<typeof pass>[0], limits = {}) =>
    pass(state, undefined, false, limits, { codex_parse_status: settings.codex_parse_status });
  function check(result: Awaited<ReturnType<typeof pass>>, time = at) {
    runNotices(domain.read(), undefined, {
      at: time,
      state: result.coverage_complete ? 'complete' : 'partial',
      coverage_start_at: result.coverage_complete ? '2026-12-01T12:00:00.000Z' : null,
      backlog_files: result.backlog_files,
      provider_scan:
        usageSyncBody.parse({
          records: [],
          run: { ok: true, interval_ms: 300000, provider_scan: result.provider_scan },
        }).run.provider_scan ?? null,
    });
    return JSON.parse(
      domain.sql
        .prepare("SELECT value FROM settings WHERE key='usage_notice_progress'")
        .pluck()
        .get() as string,
    );
  }
  return { path, initial, check, at, read };
}

it.each([1, 5000])(
  'DKT-888 distinguishes %i valid forward lines from unreadable growth',
  async (count) => {
    const { path, initial, check, at, read } = await radarPass();
    appendFileSync(path, contextLine.repeat(count));
    const next = await read(initial.state);
    expect(next.provider_scan).toContainEqual(
      expect.objectContaining({ client: 'codex', logs_grew: 1, usage_lines: 0 }),
    );
    const [entry] = Object.values(next.state.files) as {
      history: number;
      split: number;
      o: number;
      s: number;
    }[];
    expect(entry!.history).toBeLessThan(entry!.split);
    expect(next.records).toEqual([]);
    if (count === 1) {
      expect(next).toMatchObject({ coverage_complete: true, backlog_files: 0 });
      expect(entry!.o).toBe(entry!.s);
      const [before] = Object.values(initial.state.files) as { history: number }[];
      expect(entry!.history).toBeGreaterThan(before!.history);
      expect(check(next)).toMatchObject({ gaps: [], through: Date.parse(at) });
    } else {
      expect(next.coverage_complete).toBe(false);
      expect(next.backlog_files).toBeGreaterThan(0);
      expect(entry!.o).toBeLessThan(entry!.s);
      expect(check(next)).toEqual({ gaps: [], seen: at });
    }
  },
);

it('DKT-888 opens a gap for malformed forward JSON and closes it after repair', async () => {
  const { path, initial, check, at, read } = await radarPass();
  const size = (await stat(path)).size;
  appendFileSync(path, 'broken\n');
  const broken = await read(initial.state);
  expect(broken.coverage_complete).toBe(false);
  expect(check(broken).gaps).toEqual([{ start: at, end: null, cause: 'unreadable' }]);
  truncateSync(path, size);
  appendFileSync(path, contextLine);
  // Replacing the damaged bytes breaks the saved boundary. A full replay
  // verifies the replacement before the next scan can certify coverage.
  const replay = await read(broken.state, { maxBytes: 1048576 });
  expect(replay.coverage_complete).toBe(false);
  const repaired = await read(replay.state);
  expect(repaired.coverage_complete).toBe(true);
  const end = '2026-12-01T16:05:00.000Z';
  expect(check(repaired, end)).toMatchObject({
    gaps: [{ start: at, end, cause: 'unreadable' }],
    through: Date.parse(at),
  });
});

it.each([false, true])(
  'DKT-888 sends Codex parse status only when advertised (%s)',
  async (supported) => {
    const { deliver, deliveryKey } = await import(
      /* @vite-ignore */ new URL(
        '../../../tools/docket-sync/sources/usage-outside.mjs',
        import.meta.url,
      ).href
    );
    const { path, initial, read } = await radarPass();
    appendFileSync(path, 'broken\n');
    const result = supported ? await read(initial.state) : await pass(initial.state);
    const post = vi.fn();
    await deliver({
      docket: { post },
      source: sourceModule,
      key: deliveryKey(sourceModule, result),
      capabilities: { usageRunMetadata: true },
      confirm: true,
    });
    const body = usageSyncBody.parse(post.mock.calls[0]![1]);
    expect(body.run.provider_scan).toContainEqual({
      client: 'codex',
      logs_grew: 0,
      usage_lines: 0,
      ...(supported ? { malformed: true } : {}),
    });
  },
);

it('DKT-888 preserves unknown for a legacy complete report with growth and no usage', async () => {
  const { path, initial, check, at } = await radarPass();
  appendFileSync(path, contextLine);
  const legacy = await pass(initial.state);
  expect(legacy.coverage_complete).toBe(true);
  expect(legacy.provider_scan).toContainEqual({ client: 'codex', logs_grew: 1, usage_lines: 0 });
  expect(check(legacy).gaps).toEqual([{ start: at, end: null, cause: 'unreadable' }]);
});
