import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const reader = await import(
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
function pass(state?: { inventory: { attempt: number } }, reserve = () => {}, legacy = false) {
  return reader.collect(
    {
      state,
      reserve,
      settings: {
        enabled: true,
        workspaces: [cwd],
        session_check: null,
        inventory: { floor: state?.inventory.attempt ?? 0, basis: 'a'.repeat(64) },
        ...(legacy ? {} : { coverage_start_at: state ? '2026-12-01T12:00:00Z' : null }),
      },
    },
    { roots, limits: { maxBytes: 8192 } },
  );
}
it('leaves old servers on full reads', async () => {
  expect((await pass(undefined, () => {}, true)).coverage_complete).toBe(false);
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
it.each(['truncate', 'replace', 'rewrite', 'lost cursor'])(
  'breaks continuity after %s',
  async (change) => {
    const first = await pass();
    expect(first.coverage_complete).toBe(true);
    if (change === 'truncate') truncateSync(file, 0);
    if (change === 'replace') {
      renameSync(file, file + '.old');
      writeFileSync(file, '');
    }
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

it('cannot certify a partial metadata scan or a partial recheck', async () => {
  const settings = {
    enabled: true,
    workspaces: [cwd],
    session_check: null,
    inventory: { basis: 'b'.repeat(64), floor: 0 },
    coverage_start_at: null,
  };
  writeFileSync(join(roots.claude, 'next.jsonl'), ' '.repeat(100000) + '\n');
  for (const limits of [{ maxFiles: 1 }, { maxBytes: 600 }]) {
    const result = await reader.collect({ settings, reserve: () => {} }, { roots, limits });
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
    sources: [
      {
        ...reader,
        collect: (ctx: unknown) => reader.collect(ctx, { roots, limits: { maxBytes: 8192 } }),
      },
    ],
  });
  expect(await runner.once()).toEqual({ usage: 'ran' });
  expect(entry.next_at).toBe(start + 30000);
  settings.inventory.floor = 1;
  settings.coverage_start_at = new Date(start).toISOString();
  now = entry.next_at;
  appendFileSync(file, '\n');
  expect(await runner.once()).toEqual({ usage: 'ran' });
  expect(entry.next_at).toBe(now - 1000 + 300000);
});
