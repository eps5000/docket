/**
 * The token-use collector (owner decision 48; B63; BUILD_SPEC §5.34), called
 * directly with synthetic logs built from the documented field names. It never
 * reads a real log: every test passes its own temporary roots.
 */
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { open, opendir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeWorkspace as sharedNormalize, usageRecordSchema } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const source = await import(
  /* @vite-ignore */ pathToFileURL(join(ROOT, 'tools', 'docket-sync', 'sources', 'usage.mjs')).href
);
const { collect, enabled, intervalMs, name, normalizeWorkspace, registeredWorktrees } = source;

const SECRET = 'PLANTED-SECRET-do-not-store-7f3a';
const WORK = 'C:/work/app-feature';
const OTHER = 'C:/private/other-project';
const AT = '2026-11-20T10:00:00.000Z';

interface Rec {
  key: string;
  client: string;
  session_id: string;
  at: string;
  workspace: string;
  model: string | null;
  fresh_input: number;
  cached_input: number;
  cache_write: number;
  cache_write_1h: number;
  output: number;
}
interface Result {
  records: Rec[];
  state: unknown;
  coverage_complete: boolean;
  backlog_files: number;
}

it('reports incomplete inventory before unread bytes become measured coverage', async () => {
  write(roots.claude, 'coverage.jsonl', [claudeLine('coverage_1', usage(4, 2))]);
  const partial = await run(undefined, { limits: { maxRecords: 0 } });
  expect(partial.coverage_complete).toBe(false);
  expect(partial.backlog_files).toBeGreaterThan(0);
  const complete = await run(partial.state);
  expect(complete.coverage_complete).toBe(true);
  expect(complete.backlog_files).toBe(0);
});

it('does not report complete coverage when a listed log cannot be inspected', async () => {
  write(roots.claude, 'unreadable.jsonl', [claudeLine('unreadable', usage(4, 2))]);
  const result = await collect(
    {
      state: undefined,
      log: logTo,
      signal: new AbortController().signal,
      settings: settingsFor(),
      docket: { get: () => Promise.reject(new Error('No Docket route read.')) },
    },
    {
      roots,
      now: Date.parse('2026-11-21T00:00:00.000Z'),
      io: {
        open,
        opendir,
        stat: async () => {
          throw new Error('EACCES');
        },
      },
    },
  );
  expect(result.coverage_complete).toBe(false);
});

let dir: string;
let roots: { codex: string; claude: string };
let logs: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'docket-usage-'));
  roots = { codex: join(dir, 'codex'), claude: join(dir, 'claude') };
  mkdirSync(roots.codex, { recursive: true });
  mkdirSync(roots.claude, { recursive: true });
  logs = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const settingsFor = (workspaces: string[] = [WORK], on = true) => ({
  enabled: on,
  workspaces: on ? workspaces : [],
});
const logTo = (event: string, fields: unknown) => logs.push(JSON.stringify({ event, fields }));

const run = (
  state: unknown = undefined,
  over: { workspaces?: string[]; limits?: Record<string, number>; on?: boolean } = {},
): Promise<Result> =>
  collect(
    {
      state,
      log: logTo,
      signal: new AbortController().signal,
      settings: settingsFor(over.workspaces, over.on ?? true),
      docket: { get: () => Promise.reject(new Error('The usage source reads no Docket route.')) },
    },
    { roots, now: Date.parse('2026-11-21T00:00:00.000Z'), limits: over.limits },
  );

const write = (root: string, file: string, lines: unknown[]) => {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return path;
};

const claudeLine = (
  id: string,
  usage: Record<string, unknown>,
  over: Record<string, unknown> = {},
) => ({
  type: 'assistant',
  sessionId: 'sess-claude-1',
  cwd: WORK,
  timestamp: AT,
  gitBranch: `feature/${SECRET}`,
  message: {
    id,
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: `The answer is ${SECRET}` }],
    usage,
  },
  ...over,
});

const usage = (input: number, output: number, read = 0, write = 0, oneHour = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  cache_creation: {
    ephemeral_5m_input_tokens: write - oneHour,
    ephemeral_1h_input_tokens: oneHour,
  },
});

const codexMeta = (cwd = WORK, id = 'sess-codex-1') => ({
  timestamp: AT,
  type: 'session_meta',
  payload: { session_id: id, cwd, instructions: `Be careful with ${SECRET}` },
});
const codexContext = (model = 'gpt-5.5', cwd = WORK) => ({
  timestamp: AT,
  type: 'turn_context',
  payload: { model, cwd, user_instructions: SECRET },
});
const tokens = (input: number, cached: number, output: number, extra = {}) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  output_tokens: output,
  reasoning_output_tokens: 3,
  total_tokens: input + output,
  ...extra,
});
const codexCount = (last: unknown, total: unknown, at = AT) => ({
  timestamp: at,
  type: 'event_msg',
  payload: { type: 'token_count', info: { last_token_usage: last, total_token_usage: total } },
});

it('collects numeric fixture logs from dedicated Orca planning, design, review and producer worktrees', async () => {
  const repo = '48ca27d0-4847-4d2e-a2e5-6c6c74a2133e';
  const folders = [
    'dkt-190-planner',
    'dkt-15-design',
    'dkt-7-verifier',
    'dkt-191-review',
    'dkt-7-producer',
    'dkt-7-producer-2',
  ];
  const worktrees = [
    { id: `${repo}::${WORK}`, path: WORK, branch: 'refs/heads/eps5000/dkt-191-impl' },
    ...folders.map((folder) => ({
      id: `${repo}::C:/work/${folder}`,
      path: `C:/work/${folder}`,
      branch: folder.endsWith('-review') ? '' : `refs/heads/eps5000/${folder}`,
    })),
    {
      id: `${repo}::C:/work/dkt-7-mismatch`,
      path: 'C:/work/dkt-7-mismatch',
      branch: 'refs/heads/eps5000/dkt-8-other',
    },
    {
      id: '11111111-1111-1111-1111-111111111111::C:/work/dkt-9-foreign',
      path: 'C:/work/dkt-9-foreign',
      branch: 'refs/heads/eps5000/dkt-9-foreign',
    },
  ];
  // DKT-833: only explicitly local rows can prove dedicated worktrees.
  const reply = {
    ok: true,
    result: {
      truncated: false,
      worktrees: worktrees.map((row) => ({ ...row, hostId: 'local' })),
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
    },
  };
  expect(registeredWorktrees(reply, [WORK])).toEqual(folders.map((f) => `c:/work/${f}`));
  for (const folder of folders) {
    const cwd = `C:/work/${folder}`;
    if (folder === 'dkt-190-planner' || folder === 'dkt-7-verifier') {
      write(roots.codex, `${folder}.jsonl`, [
        { type: 'session_meta', timestamp: AT, payload: { session_id: `session-${folder}`, cwd } },
        { type: 'turn_context', timestamp: AT, payload: { model: 'gpt-5.5', cwd } },
        codexCount(tokens(3, 0, 2), tokens(3, 0, 2)),
      ]);
      continue;
    }
    write(roots.claude, `${folder}.jsonl`, [
      {
        type: 'assistant',
        sessionId: `session-${folder}`,
        cwd,
        timestamp: AT,
        message: { id: `msg_${folder}`, model: 'claude-opus-5-5', usage: usage(3, 2) },
      },
    ]);
  }
  const settings = { ...settingsFor([WORK]), orca_worktrees: true };
  const result = await collect(
    { state: undefined, log: logTo, signal: new AbortController().signal, settings },
    { roots, now: Date.parse('2026-11-21T00:00:00.000Z'), orcaReply: reply },
  );
  expect(result.records).toHaveLength(folders.length);
  expect(result.records.map((r: Rec) => r.workspace).sort()).toEqual(
    folders.map((f) => `c:/work/${f}`).sort(),
  );
  expect(result.records.every((r: Rec) => r.fresh_input === 3 && r.output === 2)).toBe(true);
});

/**
 * Synthetic logs behind the collector's io seam. With `batchMs`, each pass runs
 * on a virtual clock (DKT-163): it starts at 0 and moves forward `batchMs` once
 * per metadata batch (the stat calls a batch starts together), so a partial
 * pass doesn't depend on how fast the runner lists, hashes or stats.
 */
const virtualLogs = (statDelayMs = 0, { batchMs }: { batchMs?: number } = {}) => {
  let clock = 0;
  let ticking = false;
  const tick = () => {
    if (batchMs === undefined || ticking) return;
    ticking = true;
    queueMicrotask(() => {
      clock += batchMs;
      ticking = false;
    });
  };
  const files = new Map<string, { bytes: Buffer; mtimeMs: number; ino: number }>();
  const add = (name: string, id: string, mtimeMs: number, turns = 1) => {
    files.set(join(roots.claude, name), {
      bytes: Buffer.from(
        Array.from(
          { length: turns },
          (_, i) => `${JSON.stringify(claudeLine(turns === 1 ? id : `${id}_${i}`, usage(1, 2)))}\n`,
        ).join(''),
      ),
      mtimeMs,
      ino: files.size + 1,
    });
  };
  const addPartial = (name: string, id: string, mtimeMs: number) => {
    files.set(join(roots.claude, name), {
      bytes: Buffer.from(JSON.stringify(claudeLine(id, usage(1, 2))).slice(0, 80)),
      mtimeMs,
      ino: files.size + 1,
    });
  };
  const io = {
    opendir: async (root: string) => ({
      async *[Symbol.asyncIterator]() {
        if (root === roots.claude) {
          for (const path of files.keys()) {
            yield {
              name: path.slice(root.length + 1),
              isDirectory: () => false,
              isFile: () => true,
            };
          }
        }
      },
    }),
    stat: async (path: string) => {
      tick();
      if (statDelayMs) await new Promise((resolve) => setTimeout(resolve, statDelayMs));
      const file = files.get(path)!;
      return { size: file.bytes.length, mtimeMs: file.mtimeMs, ino: file.ino };
    },
    open: async (path: string) => ({
      read: async (buffer: Buffer, offset: number, length: number, position: number) => ({
        bytesRead: files.get(path)!.bytes.copy(buffer, offset, position, position + length),
      }),
      close: async () => {},
    }),
  };
  const pass = async (state?: unknown, limits: Record<string, number> = { maxRecords: 5 }) => {
    clock = 0;
    const virtual =
      batchMs === undefined ? null : vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      return (await collect(
        { state, log: logTo, settings: settingsFor() },
        { roots, io, now: Date.parse('2026-11-21T00:00:00.000Z'), limits },
      )) as Result;
    } finally {
      virtual?.mockRestore();
    }
  };
  return { add, addPartial, pass };
};

describe('the source contract', () => {
  it('has the runner interface, and is off unless Settings turned it on', () => {
    expect(name).toBe('usage');
    expect(intervalMs).toBeGreaterThan(0);
    expect(enabled({ enabled: true, workspaces: [] })).toBe(true);
    expect(enabled({ enabled: false, workspaces: [WORK] })).toBe(false);
    expect(enabled({ enabled: true })).toBe(false);
    expect(enabled({})).toBe(false);
    expect(enabled(undefined)).toBe(false);
  });

  it('normalizes a folder exactly as the server does', () => {
    for (const path of [
      'C:\\Users\\Me\\Work\\',
      'c:/users/me/work',
      '/home/me/Work/',
      '/home//me///Work',
      '  /srv/app  ',
      '/',
      'D:\\',
    ]) {
      expect(normalizeWorkspace(path), path).toBe(sharedNormalize(path));
    }
  });
});

describe('with the source off', () => {
  it('opens, lists and stats no log file', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2))]);
    const calls: string[] = [];
    const io = {
      open: (...a: Parameters<typeof open>) => (calls.push('open'), open(...a)),
      opendir: (...a: Parameters<typeof opendir>) => (calls.push('opendir'), opendir(...a)),
      stat: (...a: Parameters<typeof stat>) => (calls.push('stat'), stat(...a)),
    };
    const rootsRead: string[] = [];
    const watched = new Proxy(roots, {
      get: (t, k: 'codex' | 'claude') => (rootsRead.push(String(k)), t[k]),
    });
    const state = { v: 1, files: { keep: { o: 5, i: '1' } } };
    const out = (await collect(
      { state, log: logTo, settings: settingsFor([WORK], false) },
      { roots: watched, io },
    )) as Result;
    expect(out.records).toEqual([]);
    expect(out.state).toEqual(state);
    expect(calls).toEqual([]);
    expect(rootsRead).toEqual([]);
    expect(logs).toEqual([]);

    // The same fixture with it on does read the file, so the check above can fail.
    const on = (await collect(
      { state: undefined, log: () => {}, settings: settingsFor([WORK], true) },
      { roots, io, now: Date.parse(AT) },
    )) as Result;
    expect(on.records).toHaveLength(1);
    expect(calls).toContain('open');
  });

  it('reads nothing when no folder is known yet', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2))]);
    expect((await run(undefined, { workspaces: [] })).records).toEqual([]);
  });
});

describe('Claude Code logs', () => {
  it('keeps the four token kinds apart', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(10, 20, 3000, 400, 100))]);
    const { records } = await run();
    expect(records).toEqual([
      {
        key: 'claude-code:msg_1',
        client: 'claude-code',
        session_id: 'sess-claude-1',
        at: AT,
        workspace: normalizeWorkspace(WORK),
        model: 'claude-opus-5-5',
        fresh_input: 10,
        cached_input: 3000,
        cache_write: 400,
        cache_write_1h: 100,
        output: 20,
      },
    ]);
    expect(usageRecordSchema.safeParse(records[0]).success).toBe(true);
  });

  it('counts one API response once across several lines, with its largest numbers', async () => {
    write(roots.claude, 'p/a.jsonl', [
      claudeLine('msg_1', usage(10, 1, 500)),
      claudeLine('msg_1', usage(10, 7, 500)),
      claudeLine('msg_1', usage(10, 42, 500)),
      claudeLine('msg_2', usage(5, 5)),
    ]);
    const { records } = await run();
    expect(records.map((r) => [r.key, r.output])).toEqual([
      ['claude-code:msg_1', 42],
      ['claude-code:msg_2', 5],
    ]);
  });

  it('counts a response in a subagent log and its parent once', async () => {
    write(roots.claude, 'p/parent.jsonl', [claudeLine('msg_1', usage(10, 20))]);
    write(roots.claude, 'p/parent/subagents/agent-a.jsonl', [
      claudeLine('msg_1', usage(10, 20)),
      claudeLine('msg_sub', usage(7, 8), { isSidechain: true }),
    ]);
    const { records } = await run();
    expect(records.map((r) => r.key).sort()).toEqual(['claude-code:msg_1', 'claude-code:msg_sub']);
  });

  it('matches a subfolder to its workspace and reports only the workspace', async () => {
    write(roots.claude, 'p/a.jsonl', [
      claudeLine('msg_1', usage(1, 2), { cwd: `${WORK}\\src\\deep` }),
    ]);
    expect((await run()).records[0]!.workspace).toBe(normalizeWorkspace(WORK));
  });

  it('skips a response with no tokens', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_0', usage(0, 0))]);
    expect((await run()).records).toEqual([]);
  });
});

describe('Codex logs', () => {
  it('uses each turn, never the cumulative totals', async () => {
    write(roots.codex, '2026/11/20/rollout.jsonl', [
      codexMeta(),
      codexContext(),
      codexCount(tokens(100, 80, 10), tokens(100, 80, 10)),
      codexCount(tokens(200, 150, 20), tokens(300, 230, 30)),
    ]);
    const { records } = await run();
    expect(records.map((r) => [r.fresh_input, r.cached_input, r.output])).toEqual([
      [20, 80, 10],
      [50, 150, 20],
    ]);
    expect(records.reduce((n, r) => n + r.output, 0)).toBe(30);
    expect(records[0]!.model).toBe('gpt-5.5');
    expect(records[0]!.session_id).toBe('sess-codex-1');
    for (const r of records) expect(usageRecordSchema.safeParse(r).success).toBe(true);
  });

  it('counts a repeated token_count event once', async () => {
    const event = codexCount(tokens(100, 80, 10), tokens(100, 80, 10));
    write(roots.codex, 'a.jsonl', [codexMeta(), codexContext(), event, event, event]);
    expect((await run()).records).toHaveLength(1);
  });

  it('accepts the short field names, and separates cache writes from fresh input', async () => {
    const last = { input: 100, cached_input: 50, cache_write_input: 20, output: 5, total: 105 };
    write(roots.codex, 'a.jsonl', [codexMeta(), codexContext(), codexCount(last, last)]);
    const [r] = (await run()).records;
    expect([r!.fresh_input, r!.cached_input, r!.cache_write, r!.output]).toEqual([30, 50, 20, 5]);
  });

  it('keeps input as it is when the total shows cached tokens were counted on top', async () => {
    const last = tokens(30, 50, 5, { total_tokens: 85 });
    write(roots.codex, 'a.jsonl', [codexMeta(), codexContext(), codexCount(last, last)]);
    const [r] = (await run()).records;
    expect([r!.fresh_input, r!.cached_input]).toEqual([30, 50]);
  });

  it('ignores a token_count with only cumulative numbers', async () => {
    const event = {
      timestamp: AT,
      type: 'event_msg',
      payload: { type: 'token_count', info: { total_token_usage: tokens(9, 0, 9) } },
    };
    write(roots.codex, 'a.jsonl', [codexMeta(), codexContext(), event]);
    expect((await run()).records).toEqual([]);
  });

  it('keeps the session and model across passes', async () => {
    const path = write(roots.codex, 'a.jsonl', [
      codexMeta(),
      codexContext('gpt-5.4'),
      codexCount(tokens(10, 0, 1), tokens(10, 0, 1)),
    ]);
    const first = await run();
    appendFileSync(path, `${JSON.stringify(codexCount(tokens(20, 0, 2), tokens(30, 0, 3)))}\n`);
    const second = await run(first.state);
    expect(second.records.map((r) => [r.session_id, r.model, r.output])).toEqual([
      ['sess-codex-1', 'gpt-5.4', 2],
    ]);
  });
});

describe('reading incrementally', () => {
  it('collects a new known log within two passes of a 1,500-file backlog while draining old logs', async () => {
    const { add, pass } = virtualLogs();
    const oldTime = Date.parse('2026-11-19T00:00:00.000Z');
    for (let i = 0; i < 1_500; i += 1) {
      add(`${i}.jsonl`, `old_${i}`, oldTime);
    }

    const before = await pass();
    expect(before.records).toHaveLength(5);

    add('gameflow.jsonl', 'recent_gameflow', Date.parse('2026-11-21T00:00:00.000Z'));
    const first = await pass(before.state);
    const second = await pass(first.state);
    const after = [...first.records, ...second.records];
    expect(after.map((record) => record.key)).toContain('claude-code:recent_gameflow');
    expect(
      after.filter((record) => record.key.startsWith('claude-code:old_')).length,
    ).toBeGreaterThan(0);
    expect((await pass(second.state)).records.map((record) => record.key)).not.toContain(
      'claude-code:recent_gameflow',
    );
  });

  it('reaches a recent log within two passes when 1,500 older stat calls are slow', async () => {
    const { add, pass } = virtualLogs(3);
    const oldTime = Date.parse('2026-11-19T00:00:00.000Z');
    for (let i = 0; i < 1_500; i += 1) add(`${i}.jsonl`, `old_${i}`, oldTime);
    const limits = { maxRecords: 5, maxMs: 150 };
    const before = await pass(undefined, limits);
    add('gameflow.jsonl', 'recent_gameflow', Date.parse('2026-11-21T00:00:00.000Z'));
    const first = await pass(before.state, limits);
    const second = await pass(first.state, limits);
    const keys = [...first.records, ...second.records].map((record) => record.key);
    expect(keys).toContain('claude-code:recent_gameflow');
    expect(keys.some((key) => key.startsWith('claude-code:old_'))).toBe(true);
  });

  it('reaches a recent log beyond two partial hash batches in a 10,000-file backlog', async () => {
    const { add, pass } = virtualLogs(1_510);
    const oldTime = Date.parse('2026-11-19T00:00:00.000Z');
    const hash = (name: string) =>
      createHash('sha256').update(join(roots.claude, name)).digest('hex').slice(0, 16);
    const oldHashes = Array.from({ length: 10_000 }, (_, i) => {
      const name = `${i}.jsonl`;
      add(name, `old_${i}`, oldTime);
      return hash(name);
    });
    let recentName = '';
    for (let i = 0; i < 100; i += 1) {
      const candidate = `gameflow-${i}.jsonl`;
      const rank = oldHashes.filter((old) => old < hash(candidate)).length;
      if (rank > 5_000 && rank < 9_000) {
        recentName = candidate;
        break;
      }
    }
    expect(recentName).not.toBe('');

    const limits = { maxRecords: 5, maxMs: 2_000 };
    const before = await pass(undefined, limits);
    expect(before.records).toHaveLength(5);
    expect((before.state as { scan_after?: string }).scan_after).toMatch(/^[0-9a-f]{16}$/);
    add(recentName, 'recent_gameflow', Date.parse('2026-11-21T00:00:00.000Z'), 20);
    const first = await pass(before.state, limits);
    const second = await pass(first.state, limits);
    const keys = [...first.records, ...second.records].map((record) => record.key);
    expect(keys.some((key) => key.startsWith('claude-code:recent_gameflow_'))).toBe(true);
    expect(keys.some((key) => key.startsWith('claude-code:old_'))).toBe(true);
    expect((second.state as { pending_new?: string[] }).pending_new).toHaveLength(1);
    expect((second.state as { scan_after?: string }).scan_after).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(second.state)).not.toContain(recentName);
  }, 20_000);

  it('rotates unfinished new logs so a later known log arrives within two passes', async () => {
    const { add, addPartial, pass } = virtualLogs(1_510);
    const oldTime = Date.parse('2026-11-19T00:00:00.000Z');
    const partialTime = Date.parse('2026-11-20T00:00:00.000Z');
    const recentTime = Date.parse('2026-11-21T00:00:00.000Z');
    const hash = (name: string) =>
      createHash('sha256').update(join(roots.claude, name)).digest('hex').slice(0, 16);
    for (let i = 0; i < 1_500; i += 1) add(`old-${i}.jsonl`, `old_${i}`, oldTime);
    const limits = { maxRecords: 5, maxMs: 2_000 };
    const before = await pass(undefined, limits);

    const partialHashes = Array.from({ length: 1_100 }, (_, i) => {
      const name = `partial-${i}.jsonl`;
      addPartial(name, `partial_${i}`, partialTime);
      return hash(name);
    });
    let target = '';
    for (let i = 0; i < 1_000; i += 1) {
      const name = `gameflow-burst-${i}.jsonl`;
      const rank = partialHashes.filter((old) => old < hash(name)).length;
      if (rank > 1_040 && rank < 1_090) {
        target = name;
        break;
      }
    }
    expect(target).not.toBe('');
    add(target, 'recent_gameflow', recentTime);

    const first = await pass(before.state, limits);
    const second = await pass(first.state, limits);
    const keys = [...first.records, ...second.records].map((record) => record.key);
    expect(keys).toContain('claude-code:recent_gameflow');
    expect(keys.some((key) => key.startsWith('claude-code:old_'))).toBe(true);
    expect((first.state as { urgent_after?: string }).urgent_after).toMatch(/^[0-9a-f]{16}$/);
    expect((second.state as { urgent_after?: string }).urgent_after).not.toBe(
      (first.state as { urgent_after?: string }).urgent_after,
    );
    expect(JSON.stringify(second.state)).not.toContain(target);
  }, 20_000);

  it('advances its private scan cursor when metadata cannot all fit in a pass', async () => {
    // DKT-163: a virtual clock, not a wall-clock race. Each metadata batch
    // costs 40 ms, past the scan's half-budget (35 ms) but inside the read
    // budget (70 ms), so every pass stats exactly one batch and still reads.
    const { add, pass } = virtualLogs(0, { batchMs: 40 });
    const oldTime = Date.parse('2026-11-19T00:00:00.000Z');
    for (let i = 0; i < 5_000; i += 1) add(`${i}.jsonl`, `old_${i}`, oldTime);
    const limits = { maxRecords: 5, maxMs: 70 };
    const first = await pass(undefined, limits);
    expect(first.records).toHaveLength(5);
    const firstCursor = (first.state as { scan_after?: string }).scan_after;
    expect(firstCursor).toMatch(/^[0-9a-f]{16}$/);
    add('gameflow.jsonl', 'recent_gameflow', Date.parse('2026-11-21T00:00:00.000Z'));
    let state = first.state;
    const seen: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const result = await pass(state, limits);
      seen.push(...result.records.map((record) => record.key));
      state = result.state;
      if (i === 0) {
        const cursor = (state as { scan_after?: string }).scan_after;
        expect(cursor).toMatch(/^[0-9a-f]{16}$/);
        expect(cursor! > firstCursor!).toBe(true);
      }
      if (seen.includes('claude-code:recent_gameflow')) break;
    }
    expect(seen).toContain('claude-code:recent_gameflow');
    expect(JSON.stringify(state)).not.toContain('gameflow.jsonl');
  });

  it('keeps draining old logs when each pass also gets enough new logs to fill the record budget', async () => {
    const oldTime = new Date('2026-11-19T00:00:00.000Z');
    for (let i = 0; i < 20; i += 1) {
      const path = write(roots.claude, `old/${i}.jsonl`, [claudeLine(`old_${i}`, usage(1, 2))]);
      utimesSync(path, oldTime, oldTime);
    }
    let state: unknown;
    const seen: string[] = [];
    for (let pass = 0; pass < 4; pass += 1) {
      for (let i = 0; i < 5; i += 1) {
        const path = write(roots.claude, `new/${pass}-${i}.jsonl`, [
          claudeLine(`new_${pass}_${i}`, usage(1, 2)),
        ]);
        const at = new Date(Date.parse('2026-11-20T00:00:00.000Z') + pass * 1000 + i);
        utimesSync(path, at, at);
      }
      const result = await run(state, { limits: { maxRecords: 5 } });
      seen.push(...result.records.map((record) => record.key));
      state = result.state;
    }
    expect(seen.filter((key) => key.startsWith('claude-code:old_')).length).toBeGreaterThan(0);
    expect(seen.filter((key) => key.startsWith('claude-code:new_')).length).toBeGreaterThan(0);
  });

  it('leaves a partial last line for the next pass', async () => {
    const whole = JSON.stringify(claudeLine('msg_2', usage(3, 4)));
    const path = write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2))]);
    appendFileSync(path, whole.slice(0, 40));
    const first = await run();
    expect(first.records.map((r) => r.key)).toEqual(['claude-code:msg_1']);
    appendFileSync(path, `${whole.slice(40)}\n`);
    const second = await run(first.state);
    expect(second.records.map((r) => r.key)).toEqual(['claude-code:msg_2']);
    expect((await run(second.state)).records).toEqual([]);
  });

  it('starts a rotated file again', async () => {
    const path = write(roots.claude, 'p/a.jsonl', [
      claudeLine('msg_1', usage(1, 2)),
      claudeLine('msg_2', usage(3, 4)),
    ]);
    const first = await run();
    writeFileSync(path, `${JSON.stringify(claudeLine('msg_3', usage(5, 6)))}\n`);
    expect(statSync(path).size).toBeGreaterThan(0);
    expect((await run(first.state)).records.map((r) => r.key)).toEqual(['claude-code:msg_3']);
  });

  it('skips a line over the limit without keeping it, and carries on', async () => {
    const path = write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2))]);
    appendFileSync(path, `{"usage":"${'x'.repeat(5000)}"}\n`);
    appendFileSync(path, `${JSON.stringify(claudeLine('msg_2', usage(3, 4)))}\n`);
    const { records } = await run(undefined, {
      limits: { maxLineBytes: 2000, chunkBytes: 512 },
    });
    expect(records.map((r) => r.key)).toEqual(['claude-code:msg_1', 'claude-code:msg_2']);
    expect(logs.join('\n')).toContain('"long_lines":1');
  });

  it('stays inside a very long unfinished line between passes', async () => {
    const path = write(roots.claude, 'p/a.jsonl', []);
    appendFileSync(path, `{"usage":"${'x'.repeat(5000)}`);
    const first = await run(undefined, { limits: { maxLineBytes: 1000, chunkBytes: 512 } });
    appendFileSync(path, `"}\n${JSON.stringify(claudeLine('msg_1', usage(1, 2)))}\n`);
    const second = await run(first.state, { limits: { maxLineBytes: 1000, chunkBytes: 512 } });
    expect(second.records.map((r) => r.key)).toEqual(['claude-code:msg_1']);
  });

  it('stops at the byte budget and resumes without losing or repeating a turn', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => claudeLine(`msg_${i}`, usage(1, 2)));
    write(roots.claude, 'p/a.jsonl', lines);
    const seen: string[] = [];
    let state: unknown;
    for (let pass = 0; pass < 60; pass += 1) {
      const out = await run(state, { limits: { maxBytes: 1024, chunkBytes: 512 } });
      seen.push(...out.records.map((r) => r.key));
      state = out.state;
      if (new Set(seen).size === 40) break;
    }
    expect(new Set(seen).size).toBe(40);
    expect(seen).toHaveLength(40);
  });

  it('stops a slow scan at the time budget and resumes on the next pass', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2))]);
    const opened: string[] = [];
    const io = {
      open: (...args: Parameters<typeof open>) => (opened.push('open'), open(...args)),
      opendir: async (...args: Parameters<typeof opendir>) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return opendir(...args);
      },
      stat,
    };
    const first = (await collect(
      { state: undefined, log: logTo, settings: settingsFor() },
      { roots, io, now: Date.parse('2026-11-21T00:00:00.000Z'), limits: { maxMs: 5 } },
    )) as Result;
    expect(first.records).toEqual([]);
    expect(opened).toEqual([]);
    expect((await run(first.state)).records.map((record) => record.key)).toEqual([
      'claude-code:msg_1',
    ]);
  });

  it('stops at the record limit and resumes', async () => {
    const lines = Array.from({ length: 10 }, (_, i) => claudeLine(`msg_${i}`, usage(1, 2)));
    write(roots.claude, 'p/a.jsonl', lines);
    const first = await run(undefined, { limits: { maxRecords: 4 } });
    expect(first.records).toHaveLength(4);
    const second = await run(first.state, { limits: { maxRecords: 100 } });
    expect(second.records).toHaveLength(6);
  });

  it('leaves an old file it has not seen before alone', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2))]);
    const out = (await collect(
      { log: () => {}, settings: settingsFor() },
      { roots, now: Date.now() + 90 * 86_400_000 },
    )) as Result;
    expect(out.records).toEqual([]);
  });

  it('forgets a file that is gone', async () => {
    const path = write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2))]);
    const first = await run();
    expect(Object.keys((first.state as { files: object }).files)).toHaveLength(1);
    rmSync(path);
    const second = await run(first.state);
    expect(Object.keys((second.state as { files: object }).files)).toHaveLength(0);
  });
});

describe('unknown workspaces', () => {
  it('sends nothing for a session outside every known workspace', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2), { cwd: OTHER })]);
    write(roots.codex, 'b.jsonl', [
      codexMeta(OTHER),
      codexContext('gpt-5.5', OTHER),
      codexCount(tokens(10, 0, 1), tokens(10, 0, 1)),
    ]);
    expect((await run()).records).toEqual([]);
  });

  it('does not match a folder that only starts with the same letters', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2), { cwd: `${WORK}-2` })]);
    expect((await run()).records).toEqual([]);
  });

  it('keeps no trace of the folder in its state', async () => {
    write(roots.claude, 'other-project/a.jsonl', [
      claudeLine('msg_1', usage(1, 2), { cwd: OTHER }),
    ]);
    const { state } = await run();
    const text = JSON.stringify(state).toLowerCase();
    expect(text).not.toContain('private');
    expect(text).not.toContain('other-project');
  });

  it('picks the turns up when the folder becomes known', async () => {
    write(roots.claude, 'p/a.jsonl', [claudeLine('msg_1', usage(1, 2), { cwd: `${OTHER}/sub` })]);
    const first = await run();
    expect(first.records).toEqual([]);
    const second = await run(first.state, { workspaces: [WORK, OTHER] });
    expect(second.records.map((r) => r.workspace)).toEqual([normalizeWorkspace(OTHER)]);
  });
});

describe('privacy', () => {
  it('lets no planted text reach a record, the state or the log', async () => {
    write(roots.claude, 'p/a.jsonl', [
      claudeLine('msg_1', usage(1, 2)),
      // In every string field a line can carry, including ones the collector reads.
      claudeLine('msg_2', usage(3, 4), { sessionId: `s ${SECRET}` }),
      claudeLine(`msg ${SECRET}`, usage(5, 6)),
      claudeLine('msg_3', usage(7, 8), { timestamp: SECRET }),
      claudeLine('msg_4', usage(9, 10), { cwd: `C:/${SECRET}/folder` }),
      {
        ...claudeLine('msg_5', usage(11, 12)),
        message: {
          id: 'msg_5',
          model: `model ${SECRET}`,
          content: SECRET,
          usage: { ...usage(11, 12), note: SECRET, input_tokens: 11 },
        },
      },
      { type: 'user', sessionId: 'sess-claude-1', cwd: WORK, message: { content: SECRET } },
    ]);
    const path = write(roots.codex, 'a.jsonl', [
      codexMeta(),
      codexContext(`model ${SECRET}`),
      { timestamp: AT, type: 'response_item', payload: { type: 'message', content: SECRET } },
      codexCount(tokens(10, 0, 1), tokens(10, 0, 1)),
    ]);
    // Broken lines: a JSON error message can quote the input.
    appendFileSync(path, `{"type":"token_count","broken":"${SECRET}\n`);
    appendFileSync(path, `not json usage ${SECRET}\n`);

    const out = await run();
    expect(out.records.length).toBeGreaterThan(0);
    const everything = JSON.stringify({ records: out.records, state: out.state, logs });
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain('PLANTED');

    const allowed = [
      'key',
      'client',
      'session_id',
      'at',
      'workspace',
      'model',
      'fresh_input',
      'cached_input',
      'cache_write',
      'cache_write_1h',
      'output',
    ].sort();
    for (const r of out.records) {
      expect(Object.keys(r).sort()).toEqual(allowed);
      expect(usageRecordSchema.safeParse(r).success).toBe(true);
    }
    const bad = out.records.find((r) => r.key === 'claude-code:msg_5');
    expect(bad?.model).toBeNull();
  });
});
