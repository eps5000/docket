import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import ts from 'typescript';
import { open, opendir, stat } from 'node:fs/promises';
import { appendFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
  symlinkSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain } from '../us1-helpers.js';

const helper = async (path: string) =>
  import(/* @vite-ignore */ new URL('../../../tools/docket-sync/' + path, import.meta.url).href);
const reader = await helper('sources/usage.mjs');
const { openStore } = await helper('lib/store.mjs');
const { createRunner } = await helper('lib/runner.mjs');
const at = '2026-12-18T12:01:00.000Z';
const start = '2026-12-18T12:00:00.000Z';
const folder = 'c:/fixture/hidden-folder';
const known = 'c:/fixture/work';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
let home: string;
let roots: { claude: string; codex: string };
let logs: unknown[];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dkt590-'));
  roots = { claude: join(home, 'claude'), codex: join(home, 'codex') };
  for (const root of Object.values(roots)) mkdirSync(root);
  logs = [];
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const line = (n: number, cwd = folder, timestamp = at) => ({
  type: 'assistant',
  sessionId: 'hidden-claude',
  timestamp,
  cwd,
  message: {
    id: 'hidden-msg-' + n,
    content: 'hidden-text',
    usage: {
      input_tokens: 3,
      cache_read_input_tokens: 7,
      cache_creation_input_tokens: 2,
      output_tokens: 5,
    },
  },
});
const meta = { type: 'session_meta', payload: { id: 'hidden-codex', cwd: folder } };
const count = {
  type: 'event_msg',
  timestamp: at,
  payload: {
    type: 'token_count',
    info: {
      last_token_usage: { input_tokens: 10, cached_input_tokens: 7, output_tokens: 5 },
      total_token_usage: { total_tokens: 15 },
    },
  },
};
function write(root: string, lines: unknown[], file = 'hidden-file.jsonl') {
  const path = join(root, file);
  writeFileSync(path, lines.map((v) => JSON.stringify(v) + '\n').join(''));
  return path;
}
const pass = (state?: unknown, workspaces = [known], limits = {}) =>
  reader.collect(
    {
      settings: { enabled: true, session_check: null, workspaces },
      state,
      log: (...args: unknown[]) => logs.push(args),
    },
    { roots, limits, now: Date.parse(at) },
  );

it('counts both providers once per response and UTC quarter even with no known folders', async () => {
  write(roots.claude, [line(1), line(1), line(2), line(3, folder, '2026-12-18T12:15:00.000Z')]);
  write(roots.codex, [meta, count, count]);
  const result = await pass(undefined, []);
  const expected = {
    client: 'claude-code',
    session_code: sha('hidden-claude'),
    quarter_start: start,
    responses: 1,
    fresh_input: 3,
    cached_input: 7,
    cache_write: 2,
    output: 5,
  };
  expect(result.outside_totals).toHaveLength(3);
  expect(result.outside_totals).toEqual(
    expect.arrayContaining([
      { ...expected, responses: 2, fresh_input: 6, cached_input: 14, cache_write: 4, output: 10 },
      { ...expected, quarter_start: '2026-12-18T12:15:00.000Z' },
      { ...expected, client: 'codex', session_code: sha('hidden-codex'), cache_write: 0 },
    ]),
  );
  expect(result.records).toEqual([]);
  expect(JSON.stringify([result, logs])).not.toContain('hidden-');
});

it('forwards unknown counts without raw Codex metadata, even across a pass boundary', async () => {
  write(roots.codex, [
    meta,
    { type: 'turn_context', payload: { model: 'hidden-model', cwd: folder } },
    count,
  ]);
  const first = await pass();
  expect(JSON.stringify([first, logs])).not.toContain('hidden-');
  expect(first.outside_totals).toMatchObject([{ session_code: sha('hidden-codex'), responses: 1 }]);
  write(roots.codex, [
    meta,
    { type: 'turn_context', payload: { model: 'hidden-model', cwd: folder } },
    count,
    {
      ...count,
      payload: {
        ...count.payload,
        info: { ...count.payload.info, total_token_usage: { total_tokens: 30 } },
      },
    },
  ]);
  const next = await pass(first.state);
  expect(next.outside_totals).toMatchObject([{ responses: 2, output: 10 }]);
  expect(JSON.stringify([next, logs])).not.toContain('hidden-');
});

it('removes legacy raw session IDs from saved reader state even for unchanged logs', async () => {
  const store = openStore(home);
  const files: Record<string, unknown> = {};
  for (const [i, ws] of [null, known].entries()) {
    const path = write(roots.codex, [meta, count], 'hidden-' + i + '.jsonl');
    const info = statSync(path);
    files[sha(path).slice(0, 16)] = {
      o: info.size,
      s: info.size,
      i: String(info.ino),
      sid: 'hidden-legacy-' + i,
      ws,
    };
  }
  store.source('usage').state = { v: 1, files };
  writeFileSync(store.path, JSON.stringify(store.state));
  expect(readFileSync(store.path, 'utf8')).toContain('hidden-legacy');
  const runner = createRunner({
    store,
    sources: [{ ...reader, collect: (ctx: unknown) => reader.collect(ctx, { roots }) }],
    docket: {
      readSource: async () => ({
        settings: { enabled: true, session_check: null, workspaces: [known] },
      }),
      syncCapabilities: async () => ({ usageRunMetadata: true }),
      post: async () => {},
      reader: () => ({}),
    },
    log: (...args: unknown[]) => logs.push(args),
    now: () => Date.parse(at),
  });
  expect(await runner.once()).toEqual({ usage: 'ran' });
  expect(readFileSync(store.path, 'utf8')).not.toContain('hidden-');
});

it('keeps placed plus outside stable through lost state, replay, and one-record placement passes', async ({
  onTestFinished,
}) => {
  const d = startDomain({ seed: false });
  onTestFinished(() => d.cleanup());
  addProject(d, 'OV');
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: [{ project: 'OV', path: folder }],
    }),
  );
  write(roots.claude, [line(1), line(2), line(3, folder, '2026-12-18T12:17:00.000Z')]);
  const sync = async (state?: unknown, workspaces = [known], maxRecords = 10) => {
    const r = await pass(state, workspaces, { maxRecords });
    for (let i = 0; i < 2; i++) {
      d.services.usage.ingest(d.read(), {
        records: r.records,
        outside_totals: r.outside_totals,
        run: { ok: true, interval_ms: 300000 },
      });
      expect(
        d.rows(
          'SELECT sum(output) AS n FROM (SELECT output FROM usage_turns UNION ALL SELECT output FROM usage_outside)',
        ),
      ).toEqual([{ n: 15 }]);
    }
    return r;
  };
  await sync();
  expect(JSON.stringify([d.rows('SELECT * FROM usage_outside'), logs])).not.toContain('hidden-');
  let state;
  for (let i = 0; i < 3; i++) state = (await sync(state, [known], 1)).state;
  for (let i = 0; i < 3; i++) {
    const r = await sync(state, [folder], 1);
    expect(r.records).toHaveLength(1);
    state = r.state;
  }
  expect(d.rows('SELECT * FROM usage_outside')).toEqual([]);
  await sync(undefined, [folder]);
});

it('reads a small placed session before a large unknown log spends the byte budget', async () => {
  const small = write(roots.claude, [line(1, known)], 'placed.jsonl');
  const large = write(
    roots.claude,
    Array.from({ length: 2000 }, (_, i) => line(i)),
  );
  utimesSync(small, new Date(at), new Date(at));
  utimesSync(large, new Date(Date.parse(at) + 1000), new Date(Date.parse(at) + 1000));
  const r = await pass(undefined, [known], { maxBytes: 4096, chunkBytes: 512 });
  expect(r.records).toHaveLength(1);
  expect(r.outside_totals).toHaveLength(1);
  expect(r.outside_totals[0].responses).toBeLessThan(20);
  expect(r.coverage_complete).toBe(false);
});

it('resumes beyond the upload limit without dropping the next anonymous quarter', async () => {
  write(
    roots.claude,
    Array.from({ length: 501 }, (_, i) =>
      line(i, folder, new Date(Date.parse(at) + i * 900000).toISOString()),
    ),
  );
  const first = await pass();
  expect(first.outside_totals).toHaveLength(500);
  expect(first.coverage_complete).toBe(false);
  const next = await pass(first.state);
  expect(next.outside_totals).toHaveLength(1);
  expect(next.coverage_complete).toBe(true);
});

it('processes the last complete line when a single chunk fills the byte allowance exactly', async () => {
  const path = write(roots.claude, [line(1), line(2)]);
  const maxBytes = statSync(path).size;
  const result = await pass(undefined, [known], { maxBytes, chunkBytes: maxBytes });
  expect(result.outside_totals).toMatchObject([{ responses: 2, output: 10 }]);
  expect(result.coverage_complete).toBe(true);
});

it('gives a placed log a turn before a large new file can fill the response allowance', async () => {
  const small = write(roots.claude, [line(1, known)], 'placed.jsonl');
  const large = write(
    roots.claude,
    Array.from({ length: 2000 }, (_, i) => line(i)),
  );
  utimesSync(small, new Date(at), new Date(at));
  utimesSync(large, new Date(Date.parse(at) + 1000), new Date(Date.parse(at) + 1000));
  const result = await pass(undefined, [known], { maxRecords: 3 });
  expect(result.records).toHaveLength(1);
  expect(result.outside_totals).toMatchObject([{ responses: 2 }]);
});

it('B1 keeps raw legacy IDs out of recovery files after a truncated store is reopened', async () => {
  const store = openStore(home);
  store.source('usage').state = { v: 1, files: { a: { sid: 'hidden-legacy', o: 42 } } };
  const raw = JSON.stringify(store.state);
  writeFileSync(store.path, raw.slice(0, -1));
  writeFileSync(store.path + '.corrupt-122', raw.slice(0, -2));
  writeFileSync(store.path + '.456.tmp', raw);
  writeFileSync(store.path + '.bak', raw);
  const restored = openStore(home, () => 123);
  expect(restored.recovered).toBe(true);
  restored.source('usage').state = (await pass(restored.source('usage').state)).state;
  restored.save();
  for (const name of readdirSync(home).filter((name) => name.startsWith('state.json')))
    expect(readFileSync(join(home, name), 'utf8')).not.toContain('hidden-legacy');
});

it('B2 keeps distinct known and unknown responses in the same session and quarter', async ({
  onTestFinished,
}) => {
  const d = startDomain({ seed: false });
  onTestFinished(() => d.cleanup());
  addProject(d, 'OV');
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: [{ project: 'OV', path: known }],
    }),
  );
  write(roots.claude, [line(1, known), line(2)]);
  const sync = async (state?: unknown, workspaces = [known], maxRecords = 10) => {
    const r = await pass(state, workspaces, { maxRecords });
    d.services.usage.ingest(d.read(), {
      records: r.records,
      outside_totals: r.outside_totals,
      run: { ok: true, interval_ms: 300000 },
    });
    expect(
      d.rows(
        'SELECT sum(output) AS n FROM (SELECT output FROM usage_turns UNION ALL SELECT output FROM usage_outside)',
      ),
    ).toEqual([{ n: 10 }]);
    return r.state;
  };
  await sync();
  const state = await sync(undefined, [known], 1);
  await sync(state, [known], 1);
  expect(d.rows('SELECT output FROM usage_outside')).toEqual([{ output: 5 }]);
});

it('B3 migrates a legacy unknown EOF cursor even after a failed stat on the first pass', async () => {
  const path = write(roots.claude, [line(1)]);
  const { size, ino } = statSync(path);
  const state = {
    v: 1,
    files: {
      [sha(path).slice(0, 16)]: { i: String(ino), o: size, s: size, u: [sha(folder).slice(0, 16)] },
    },
  };
  const partial = await reader.collect(
    { settings: { enabled: true, session_check: null, workspaces: [known] }, state },
    {
      roots,
      io: {
        opendir,
        open,
        stat: async () => {
          throw Error();
        },
      },
    },
  );
  expect(partial.coverage_complete).toBe(false);
  const restored = await pass(partial.state);
  expect(restored.outside_totals).toMatchObject([{ responses: 1, output: 5 }]);
  expect(restored.coverage_complete).toBe(true);
});

it('B4 restores placement on an append after one unchanged pass without the workspace', async () => {
  const path = write(roots.codex, [meta, count]);
  const first = await pass(undefined, [folder]);
  expect(first.records).toHaveLength(1);
  const absent = await pass(first.state);
  expect(JSON.stringify(absent.state)).not.toContain('hidden-');
  appendFileSync(
    path,
    JSON.stringify({
      ...count,
      payload: {
        ...count.payload,
        info: { ...count.payload.info, total_token_usage: { total_tokens: 30 } },
      },
    }) + '\n',
  );
  const back = await pass(absent.state, [folder]);
  expect(back.records.some((r: { key: string }) => r.key === 'codex:hidden-codex:30')).toBe(true);
  expect(back.outside_totals).toEqual([]);
});

it('B5 makes progress on a large known log beside a newer large unplaced log at default limits', async () => {
  const placed = write(
    roots.claude,
    Array.from({ length: 1400 }, (_, i) => line(i, known)),
    'placed.jsonl',
  );
  const outside = write(
    roots.claude,
    Array.from({ length: 2800 }, (_, i) => line(i + 2000)),
  );
  utimesSync(placed, new Date(at), new Date(at));
  utimesSync(outside, new Date(Date.parse(at) + 1000), new Date(Date.parse(at) + 1000));
  const result = await pass();
  expect(result.records.length).toBeGreaterThan(0);
  expect(result.coverage_complete).toBe(false);
});

it('B5 advances both backlogs when fresh unknown files keep arriving', async () => {
  write(
    roots.claude,
    Array.from({ length: 12 }, (_, i) => line(i, known)),
    'placed.jsonl',
  );
  write(
    roots.claude,
    Array.from({ length: 12 }, (_, i) => line(i + 20)),
    'older.jsonl',
  );
  // Force the old outside log to be classified before the arrival stream.
  const oldPath = join(roots.claude, 'older.jsonl');
  utimesSync(oldPath, new Date('2030-01-01'), new Date('2030-01-01'));
  let state = (await pass(undefined, [known], { maxRecords: 1 })).state;
  const oldKey = sha(oldPath).slice(0, 16);
  const original = state.files[oldKey].o;
  const keys = new Set();
  for (let i = 0; i < 10; i++) {
    write(roots.claude, [line(i + 100)], 'arrival-' + i + '.jsonl');
    const r = await pass(state, [known], { maxRecords: 2 });
    for (const record of r.records) keys.add(record.key);
    state = r.state;
  }
  expect(keys.size).toBeGreaterThan(1);
  const cursor = state.files[sha(join(roots.claude, 'older.jsonl')).slice(0, 16)];
  expect(cursor.o).toBeGreaterThan(original);
});

it('B5 gives a complete line larger than a byte share a full turn', async () => {
  write(
    roots.claude,
    Array.from({ length: 30 }, (_, i) => line(i)),
    'small-lines.jsonl',
  );
  const big = { ...line(100, known), padding: 'x'.repeat(600) };
  const path = write(roots.claude, [big], 'big-line.jsonl');
  const limits = { maxBytes: statSync(path).size };
  // Classify the shorter lines first, then keep both logs eligible.
  const smaller = join(roots.claude, 'small-lines.jsonl');
  const state = { v: 1, files: {}, waiting: [sha(smaller).slice(0, 16), sha(path).slice(0, 16)] };
  const first = await pass(state, [known], limits);
  const second = await pass(first.state, [known], limits);
  expect([...first.records, ...second.records]).toHaveLength(1);
});

it('B1 sweeps every state artifact regardless of its name and keeps unrelated files intact', () => {
  const store = openStore(home);
  const legacy = () => ({
    v: 1,
    files: { a: { sid: 'hidden-first' }, b: { sid: 'hidden-second' } },
  });
  store.source('usage').state = legacy();
  const raw = JSON.stringify(store.state);
  store.save();
  expect(readFileSync(store.path, 'utf8')).not.toContain('hidden-');
  for (const name of [
    'state.json.tmp',
    'state.json.456.tmp',
    'state.json.bak',
    'state.json.copied-cursor',
  ])
    writeFileSync(join(home, name), raw);
  writeFileSync(store.path + '.corrupt-121', JSON.stringify({ ...JSON.parse(raw), version: 0 }));
  writeFileSync(store.path + '.corrupt-120', JSON.stringify(legacy()));
  // V3 #1: identical bytes cannot confer ownership. A prefix lacking any
  // recognizable state shape is still owned by location.
  writeFileSync(join(home, 'copied-cursor'), raw);
  writeFileSync(store.path + '.corrupt-119', '{"sid":"hidden-first","sources":{');
  writeFileSync(join(home, 'unrelated'), 'keep me');
  writeFileSync(store.path + '.corrupt-122', raw.slice(0, -2));
  writeFileSync(store.path, raw.slice(0, -1));
  const recovered = openStore(home, () => 123);
  expect(recovered.recovered).toBe(true);
  recovered.source('usage').state = legacy();
  recovered.save();
  expect(readFileSync(join(home, 'unrelated'), 'utf8')).toBe('keep me');
  expect(readFileSync(join(home, 'copied-cursor'), 'utf8')).toBe(raw);
  const leaks = readdirSync(home, { withFileTypes: true })
    .filter((f) => f.name !== 'copied-cursor')
    .filter(
      (file) =>
        file.isFile() && /hidden-(first|second)/.test(readFileSync(join(home, file.name), 'utf8')),
    )
    .map((file) => file.name);
  expect(leaks).toEqual([]);
});

it.for(['placed first', 'outside first'] as const)(
  'B2 reconciles distinct responses across capability and cursor loss, %s',
  async (order, { onTestFinished }) => {
    const d = startDomain({ seed: false });
    onTestFinished(() => d.cleanup());
    addProject(d, 'OV');
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, {
        enabled: true,
        coordinator_folders: [{ project: 'OV', path: known }],
      }),
    );
    const placed = line(1, known);
    const outside = line(2);
    const rows = order === 'placed first' ? [placed, outside] : [outside, placed];
    let placedSeen = false;
    let outsideSeen = false;
    const upload = (r: Awaited<ReturnType<typeof pass>>) => {
      placedSeen ||= r.records.length > 0;
      outsideSeen ||= !!r.outside_totals?.length;
      for (let retry = 0; retry < 2; retry++) {
        d.services.usage.ingest(d.read(), {
          records: r.records,
          outside_totals: r.outside_totals,
          run: { ok: true, interval_ms: 300000, coverage_complete: r.coverage_complete },
        });
        const amounts = { fresh_input: 3, cached_input: 7, cache_write: 2, output: 5 };
        expect(
          d.rows('SELECT fresh_input,cached_input,cache_write,output FROM usage_turns'),
        ).toEqual(placedSeen ? [amounts] : []);
        expect(
          d.rows('SELECT responses,fresh_input,cached_input,cache_write,output FROM usage_outside'),
        ).toEqual(outsideSeen ? [{ responses: 1, ...amounts }] : []);
      }
    };
    const path = write(roots.claude, [rows[0]]);
    const first = await reader.collect(
      { settings: { enabled: true, workspaces: [known] }, state: undefined },
      { roots },
    );
    expect(first.outside_totals).toBeUndefined();
    expect(first.records).toHaveLength(order === 'placed first' ? 1 : 0);
    upload(first);
    appendFileSync(path, JSON.stringify(rows[1]) + '\n');
    for (const initial of [first.state, undefined]) {
      let state = initial;
      let complete = false;
      for (let i = 0; i < 6 && !complete; i++) {
        const r = await pass(state, [known], { maxRecords: 1 });
        upload(r);
        state = r.state;
        complete = r.coverage_complete;
        if (complete) expect([placedSeen, outsideSeen]).toEqual([true, true]);
      }
      expect(complete).toBe(true);
    }
  },
);

it.for(['placed first', 'outside first'] as const)(
  'B2 preserves a prior outside contribution on cold one-record passes, %s',
  async (order, { onTestFinished }) => {
    const d = startDomain({ seed: false });
    onTestFinished(() => d.cleanup());
    addProject(d, 'OV');
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, {
        enabled: true,
        coordinator_folders: [{ project: 'OV', path: known }],
      }),
    );
    const outside = line(2);
    const placed = line(1, known);
    write(roots.claude, [outside]);
    const upload = (r: Awaited<ReturnType<typeof pass>>) =>
      d.services.usage.ingest(d.read(), {
        records: r.records,
        outside_totals: r.outside_totals,
        run: { ok: true, interval_ms: 300000, coverage_complete: r.coverage_complete },
      });
    function conserve(seen: number) {
      const turns = d.rows(
        'SELECT 1 AS responses,fresh_input,cached_input,cache_write,output FROM usage_turns',
      ) as Record<string, number>[];
      const envelope = JSON.parse(
        d.row<{ value: string }>("SELECT value FROM settings WHERE key GLOB 'usage_ambiguous:*'")
          .value,
      );
      for (const [key, n] of Object.entries({
        responses: 1,
        fresh_input: 3,
        cached_input: 7,
        cache_write: 2,
        output: 5,
      })) {
        expect(turns.reduce((sum, row) => sum + row[key]!, 0) + envelope[key]).toBe(seen * n);
      }
    }
    upload(await pass());
    conserve(1);
    write(roots.claude, order === 'placed first' ? [placed, outside] : [outside, placed]);
    let state;
    for (let i = 0; i < 6; i++) {
      const r = await pass(state, [known], { maxRecords: 1 });
      upload(r);
      conserve(1 + Number(i > 0 || order === 'placed first'));
      // V3 #3: historical floor plus unresolved evidence. Even when a
      // larger placed floor hides the residual, the envelope must survive.
      expect(
        d.rows(
          "SELECT json_extract(value,'$.multiplicity') AS m FROM settings WHERE key GLOB 'usage_ambiguous:*'",
        ),
      ).toEqual([{ m: 'unavailable' }]);
      expect(
        d.rows(
          'SELECT sum(output) AS n FROM (SELECT output FROM usage_turns UNION ALL SELECT output FROM usage_outside)',
        ),
      ).toEqual([{ n: r.coverage_complete ? 10 : 5 }]);
      if (r.coverage_complete) {
        expect(d.rows('SELECT output FROM usage_outside')).toEqual([{ output: 5 }]);
        expect(d.rows('SELECT output FROM usage_turns')).toEqual([{ output: 5 }]);
        return;
      }
      state = r.state;
    }
    throw Error('Reader did not reconcile two rows');
  },
);

it.each([false, true])(
  'B3 replays legacy EOF without cwd, failed first stat = %s',
  async (failStat) => {
    const path = write(roots.claude, [{ ...line(1), cwd: undefined }]);
    const { size, ino } = statSync(path);
    const legacy = {
      v: 1,
      files: { [sha(path).slice(0, 16)]: { i: String(ino), o: size, s: size } },
    };
    let state = legacy;
    if (failStat) {
      const partial = await reader.collect(
        { settings: { enabled: true, session_check: null, workspaces: [known] }, state },
        {
          roots,
          io: {
            open,
            opendir,
            stat: async () => {
              throw Error();
            },
          },
        },
      );
      expect(partial.coverage_complete).toBe(false);
      state = partial.state;
    }
    const fresh = await pass();
    expect(fresh.outside_totals).toMatchObject([{ responses: 1, output: 5 }]);
    const restored = await pass(state);
    expect(restored.outside_totals).toEqual(fresh.outside_totals);
    expect(restored.coverage_complete).toBe(true);
  },
);

it('B1 serializes inside the only atomic writer, with no state copy bypass', () => {
  const src = readFileSync(
    new URL('../../../tools/docket-sync/lib/store.mjs', import.meta.url),
    'utf8',
  );
  // V3 #1: pin the import boundary as well as the physical writes. Aliasing
  // a filesystem capability cannot bypass this guard.
  const fsImports = src.match(/import[^;]+from ['"](?:node:)?fs[^'"]*['"]/g) ?? [];
  expect(fsImports).toHaveLength(1);
  // Cover assignments to a second local binding as well as import aliases.
  expect(src.match(/\b(?:appendFileSync|writeSync)\b/g)).toEqual([
    'appendFileSync',
    'writeSync',
    'writeSync',
    'appendFileSync',
  ]);
  expect(fsImports[0]).not.toMatch(/\bas\b|\*/);
  expect(src).not.toMatch(/(?:require|import)\(['"](?:node:)?fs/);
  expect(
    src
      .replace(/(?:process\.stdout|socket)\.write\(/g, '')
      .match(/\b(?:write(?:File|v)?|copyFile|cp|createWriteStream|appendFile)(?:Sync)?\s*\(/g),
  ).toEqual(['writeSync(', 'appendFileSync(']);
  expect(src).toContain('appendFileSync(path, line, { mode: 0o600 })');
  expect(src.slice(src.indexOf('function writeAtomic'), src.indexOf('writeSync('))).toContain(
    'serialize',
  );
});

it.for([false, true])(
  'B3 binds a no-cwd prefix to content even with matching metadata = %s',
  async (same) => {
    const event = (n: number) => ({ ...line(n), cwd: undefined });
    const path = write(roots.claude, [event(1)]);
    const first = await pass();
    const info = statSync(path);
    write(roots.claude, [event(2)]);
    utimesSync(path, new Date(at), new Date(at));
    const collect = (state: unknown) =>
      reader.collect(
        { settings: { enabled: true, session_check: null, workspaces: [known] }, state },
        { roots, io: { opendir, open, stat: async () => (same ? info : statSync(path)) } },
      );
    let r = await collect(first.state);
    if (!r.coverage_complete) r = await collect(r.state);
    expect(r.coverage_complete).toBe(true);
    expect(r.outside_totals).toMatchObject([{ responses: 1, output: 5 }]);
    expect(JSON.stringify(r.state.files)).not.toContain(sha('hidden-msg-1').slice(0, 32));
  },
);

it('B3 a prefix that cannot be verified in the spare budget stays partial without blocking an append', async () => {
  const path = write(roots.claude, [line(1), line(2), line(3)]);
  const first = await pass();
  const append = JSON.stringify(line(4, known)) + '\n';
  appendFileSync(path, append);
  const partial = await pass(first.state, [known], { maxBytes: Buffer.byteLength(append) });
  expect(partial.records).toHaveLength(1);
  expect(partial.coverage_complete).toBe(false);
  expect((await pass(partial.state)).coverage_complete).toBe(true);
  write(roots.claude, [line(5)]);
  const shorter = await pass(partial.state);
  expect(shorter.outside_totals).toMatchObject([{ responses: 1, output: 5 }]);
});

// V3 #7: scope registration and rewrite must select a single generation.
it.for([false, true])('B3 registration after equal-size rewrite, placed = %s', async (placed) => {
  const path = write(roots.claude, [line(1)]);
  const first = await pass();
  const old = statSync(path);
  write(roots.claude, [line(2)]);
  expect(statSync(path).size).toBe(old.size);
  let current = await pass(first.state, placed ? [folder] : [known]);
  if (!current.coverage_complete) current = await pass(current.state, placed ? [folder] : [known]);
  expect(current.coverage_complete).toBe(true);
  expect(current.records).toHaveLength(placed ? 1 : 0);
  expect(
    current.outside_totals.reduce((sum: number, t: { responses: number }) => sum + t.responses, 0),
  ).toBe(placed ? 0 : 1);
  expect(JSON.stringify(current.state.files)).not.toContain(sha('hidden-msg-1').slice(0, 32));
});

it('B3 two missed verification opportunities settle as unavailable without a third read', async () => {
  write(roots.claude, [line(1)]);
  const first = await pass();
  const second = await pass(first.state, [known], { maxBytes: 1 });
  const third = await pass(second.state, [known], { maxBytes: 1 });
  let reads = 0;
  const final = await reader.collect(
    { settings: { enabled: true, workspaces: [known], session_check: null }, state: third.state },
    {
      roots,
      io: {
        opendir,
        stat: async (p: string) => statSync(p),
        open: async (p: string) => {
          reads++;
          return open(p, 'r');
        },
      },
    },
  );
  expect([second, third, final].map((r) => r.coverage_complete)).toEqual([false, false, false]);
  expect(reads).toBe(0);
});

it('B3 persists an unresolved reader attempt before scanning and retains it if the upload fails', async () => {
  const store = openStore(home);
  const seen: unknown[] = [];
  const runner = createRunner({
    store,
    sources: [
      {
        ...reader,
        collect: async (ctx: unknown) => {
          seen.push(JSON.parse(readFileSync(store.path, 'utf8')).sources.usage.state.inventory);
          return reader.collect(ctx, { roots });
        },
      },
    ],
    docket: {
      readSource: async () => ({
        settings: { enabled: true, session_check: null, workspaces: [known] },
      }),
      syncCapabilities: async () => ({ usageRunMetadata: true }),
      post: async () => {
        throw Error();
      },
      reader: () => ({}),
    },
    log: () => {},
  });
  await runner.once();
  expect(seen).toMatchObject([{ scope: 'inventory', outcome: 'unresolved' }]);
  expect(openStore(home).source('usage').state.inventory).toEqual(seen[0]);
});

it('attempt save failure diagnoses without exposing the error or blocking a modern collect', async () => {
  const store = openStore(home);
  const save = store.save;
  let saves = 0;
  store.save = () => {
    if (!saves++) throw Error('hidden-error');
    save();
  };
  const posts: { run: { coverage_complete: boolean } }[] = [];
  const runner = createRunner({
    store,
    sources: [{ ...reader, collect: (ctx: unknown) => reader.collect(ctx, { roots }) }],
    docket: {
      readSource: async () => ({
        settings: { enabled: true, session_check: null, workspaces: [known] },
      }),
      syncCapabilities: async () => ({ usageRunMetadata: true }),
      post: async (_name: string, body: (typeof posts)[number]) => posts.push(body),
      reader: () => ({}),
    },
    log: (...args: unknown[]) => logs.push(args),
  });
  expect(await runner.once()).toEqual({ usage: 'ran' });
  expect(posts).toHaveLength(1);
  expect(posts[0]!.run.coverage_complete).toBe(false);
  expect(JSON.stringify(logs)).toContain('usage_attempt_unavailable');
  expect(JSON.stringify(logs)).not.toContain('hidden-error');
});

it('B1 reconstructs primary state even without an intact usage section', () => {
  const path = openStore(home).path;
  writeFileSync(path, JSON.stringify({ version: 1, sources: {}, sid: 'hidden-first' }));
  openStore(home);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 1, sources: {} });
});

it.skipIf(process.platform === 'win32')('B1 never follows state links to an external copy', () => {
  const store = openStore(home);
  const external = join(home, 'external');
  writeFileSync(external, 'keep me');
  symlinkSync(external, store.path + '.' + process.pid + '.tmp');
  store.save();
  expect(readFileSync(external, 'utf8')).toBe('keep me');
  rmSync(store.path);
  symlinkSync(external, store.path);
  expect(() => openStore(home)).toThrow('state_unavailable');
  expect(readFileSync(external, 'utf8')).toBe('keep me');
});

it('B3 an appended complete line supplies new content after terminal uncertainty', async () => {
  const path = write(roots.claude, [line(1)]);
  let r = await pass();
  for (let i = 0; i < 2; i++) r = await pass(r.state, [known], { maxBytes: 1 });
  appendFileSync(path, JSON.stringify(line(2)) + '\n');
  r = await pass(r.state);
  expect(r.outside_totals).toMatchObject([{ responses: 2 }]);
  expect((await pass(r.state)).coverage_complete).toBe(true);
});

it('B3 never inherits members from a cursor reset to zero', async () => {
  write(roots.claude, [line(1)]);
  const r = await pass();
  const file = Object.keys(r.state.files)[0]!;
  r.state.files[file].o = 0;
  write(roots.claude, [line(2)]);
  const next = await pass(r.state);
  expect(next.outside_totals).toMatchObject([{ responses: 1 }]);
});

async function runnerPass(
  store: ReturnType<typeof openStore>,
  modern = true,
  workspaces = [known],
  orcaReply?: unknown,
) {
  const posts: { records: { model: string }[] }[] = [];
  const runner = createRunner({
    store,
    sources: [{ ...reader, collect: (ctx: unknown) => reader.collect(ctx, { roots, orcaReply }) }],
    docket: {
      readSource: async () => ({
        settings: {
          enabled: true,
          ...(modern ? { session_check: null } : {}),
          workspaces,
          orca_worktrees: !!orcaReply,
        },
      }),
      syncCapabilities: async () => ({ usageRunMetadata: true }),
      post: async (_: string, body: (typeof posts)[number]) => posts.push(body),
      reader: () => ({}),
    },
    log: (...args: unknown[]) => logs.push(args),
  });
  expect(await runner.once()).toEqual({ usage: 'ran' });
  return posts;
}

it.for([true, false])(
  'v3.1 Codex restart derives a placed model from current context, modern = %s',
  async (modern) => {
    const path = write(roots.codex, [
      { ...meta, payload: { ...meta.payload, cwd: known } },
      { type: 'turn_context', payload: { model: 'gpt-5' } },
    ]);
    await runnerPass(openStore(home), modern);
    appendFileSync(path, JSON.stringify(count) + '\n');
    expect(await runnerPass(openStore(home), modern)).toMatchObject([
      { records: [{ model: 'gpt-5' }] },
    ]);
  },
);

it.for([true, false])(
  'v3.1 rewritten Codex context cannot construct a placed POST, modern = %s',
  async (modern) => {
    const prefix = (cwd: string) => [
      { ...meta, payload: { ...meta.payload, cwd } },
      { type: 'turn_context', payload: { model: 'gpt-5' } },
    ];
    const path = write(roots.codex, prefix(known));
    const size = statSync(path).size;
    await runnerPass(openStore(home), modern);
    const store = openStore(home);
    write(roots.codex, prefix('c:/fixture/hide'));
    expect(statSync(path).size).toBe(size);
    appendFileSync(path, JSON.stringify(count) + '\n');
    const posts = await runnerPass(store, modern);
    expect(posts).toMatchObject([{ records: [] }]);
    expect(JSON.stringify(posts)).not.toMatch(/hidden-codex|fixture\/work/);
  },
);

it('v3.1 never combines an unread prefix with a verified contribution', async () => {
  write(roots.claude, [line(1)], 'old.jsonl');
  const first = await pass();
  write(roots.claude, [line(2)], 'new.jsonl');
  const next = await reader.collect(
    { settings: { enabled: true, workspaces: [known], session_check: null }, state: first.state },
    {
      roots,
      io: {
        open,
        opendir,
        stat: async (p: string) => {
          if (p.endsWith('old.jsonl')) throw Error();
          return statSync(p);
        },
      },
    },
  );
  expect(next.coverage_complete).toBe(false);
  expect(next.outside_totals).toMatchObject([{ responses: 1, output: 5 }]);
});

it('v3.1 retries and synchronous backoff cannot delay collection after a failed reservation', async () => {
  const store = openStore(home);
  let attempts = 0;
  const original = fs.renameSync;
  const rename = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    attempts++;
    if (attempts === 1) throw Object.assign(Error(), { code: 'EBUSY' });
    original(from, to);
  });
  const wait = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
  syncBuiltinESMExports();
  try {
    await runnerPass(store);
    expect(wait).not.toHaveBeenCalled();
    expect(attempts).toBe(2);
    expect(JSON.stringify(logs)).toContain('usage_attempt_unavailable');
  } finally {
    rename.mockRestore();
    wait.mockRestore();
    syncBuiltinESMExports();
  }
});

it('keeps filesystem writer imports inside the reader state serializer', () => {
  const visited = new Set<string>();
  const exits: string[] = [];
  const root = new URL('../../../tools/docket-sync/', import.meta.url);
  const projection = new URL('sources/usage-outside.mjs', root).href;
  const raw = new Set(['session_id', 'sessionId', 'sid', 'workspace', 'ws', 'cwd']);
  const check = (text: string, file?: URL) => {
    if (file) {
      if (visited.has(file.href)) return;
      visited.add(file.href);
    }
    const tree = ts.createSourceFile(
      'reader.mjs',
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    // DKT-590 ruling 260212. Only the locked DKT-585 protocol may
    // handle identity independently. Its network exits are still counted.
    const independent = file?.href === new URL('sources/usage-session.mjs', root).href;
    function follow(specifier: string) {
      if (!file || !specifier.startsWith('.')) return;
      const child = new URL(specifier, file);
      check(readFileSync(child, 'utf8'), child);
    }
    const identity = file?.href === new URL('lib/usage-paths.mjs', root).href;
    function visit(node: ts.Node) {
      if (!identity) {
        if (
          ts.isIdentifier(node) &&
          node.text === 'resolve' &&
          (ts.isPropertyAccessExpression(node.parent) ||
            ts.isImportSpecifier(node.parent) ||
            ts.isBindingElement(node.parent))
        )
          throw Error('path resolution');
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          /^(node:)?path/.test(node.moduleSpecifier.text)
        ) {
          const names = node.importClause?.namedBindings;
          if (
            !names ||
            !ts.isNamedImports(names) ||
            node.importClause?.name ||
            names.elements.some((e) => e.propertyName || !['join', 'dirname'].includes(e.name.text))
          )
            throw Error('path import');
        }
        if (
          ts.isIdentifier(node) &&
          [
            'resolvePath',
            'normalize',
            'relative',
            'isAbsolute',
            'startsWith',
            'lastIndexOf',
            'dirnameOfWorkspace',
          ].includes(node.text)
        )
          throw Error('path operation');
        if (
          ts.isIdentifier(node) &&
          node.text === 'endsWith' &&
          ![
            "f.endsWith('.mjs')",
            "path.endsWith('.jsonl')",
            "item.name.endsWith('.jsonl')",
          ].includes(node.parent.parent.getText(tree))
        )
          throw Error('path suffix');
        if (ts.isCallExpression(node) && node.expression.getText(tree) === 'normalizeWorkspace')
          throw Error('path normalization');
        if (
          ts.isBinaryExpression(node) &&
          /^(===?|!==?|[<>]=?)$/.test(node.operatorToken.getText(tree)) &&
          /\b(cwd|workspace|ws|folder|path)\b/.test(node.getText(tree)) &&
          !(
            file?.href === new URL('sources/orca-presence.mjs', root).href &&
            node.getText(tree) === 'path.length > 1024'
          ) &&
          !node.getText(tree).endsWith('=== undefined') &&
          !node.getText(tree).endsWith('!== undefined')
        )
          throw Error('path comparison ' + node.getText(tree));
      }
      if (ts.isElementAccessExpression(node)) {
        const target = node.expression.getText(tree);
        if (
          // Permit only the indexed data containers in this graph. An
          // arbitrary alias of a module or file handle gets no capability.
          !(
            identity && ['volume[0]', 'seed[i]', 'current.parts[i]'].includes(node.getText(tree))
          ) &&
          ![
            'out',
            'parts',
            'a.parts',
            'budget.providerScan',
            'files',
            'urgent',
            'regular',
            'verifiedFiles',
            'members',
            'prior',
            'counts',
            'receipt.members',
            'values',
            'old',
            'row',
            'clean',
            'had',
            'record',
            'usage',
            'indexed',
            'facts',
            'process.argv',
            'matches',
            'iso.exec(line.timestamp)',
            'keys',
          ].includes(target)
        )
          throw Error('computed capability ' + target);
        if (
          !independent &&
          file?.href !== projection &&
          ts.isStringLiteral(node.argumentExpression) &&
          raw.has(node.argumentExpression.text)
        )
          throw Error('computed wire field');
      }
      if (!independent && file?.href !== projection) {
        if (
          (ts.isIdentifier(node) || ts.isStringLiteral(node)) &&
          raw.has(node.text) &&
          !(
            identity &&
            ts.isIdentifier(node) &&
            node.text === 'cwd' &&
            ((ts.isParameter(node.parent) &&
              ts.isFunctionDeclaration(node.parent.parent) &&
              node.parent.parent.name?.text === 'isWithin' &&
              node.parent.getText(tree) === 'cwd') ||
              node.parent.getText(tree) === 'canonicalize(cwd, platform)')
          )
        )
          throw Error('wire identity ' + node.text);
        if (
          (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
          ['outside_totals', 'records', 'plan_limits', 'run'].includes(
            ts.isStringLiteral(node.name) ? node.name.text : node.name.getText(tree),
          ) &&
          // A sent-count diagnostic and a local presence result are not bodies.
          ![
            'records: sent',
            'records: projectWorkingAgents(reply, new Date().toISOString())',
          ].includes(node.getText(tree))
        )
          throw Error('wire body');
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'post') {
        if (file?.href !== projection || node.getText(tree) !== 'docket.post')
          throw Error('wire bypass');
        exits.push(node.getText(tree));
      }
      if (
        ts.isStringLiteral(node) &&
        ['node:http', 'http', 'https', 'node:https', 'net', 'node:net', 'undici'].includes(
          node.text,
        )
      )
        throw Error('transport');

      if (
        file &&
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text.startsWith('.')
      ) {
        follow(node.moduleSpecifier.text);
      }
      if (
        ts.isIdentifier(node) &&
        node.text === 'open' &&
        !ts.isImportSpecifier(node.parent) &&
        !ts.isShorthandPropertyAssignment(node.parent)
      ) {
        const target = ts.isPropertyAccessExpression(node.parent) ? node.parent : node;
        if (!ts.isCallExpression(target.parent) || target.parent.expression !== target)
          throw Error('open binding');
      }
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        /^(node:)?fs(\/promises)?$/.test(node.moduleSpecifier.text)
      ) {
        if (!ts.isImportDeclaration(node) || node.importClause?.name) throw Error('fs namespace');
        const bindings = node.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) throw Error('fs namespace');
        for (const el of bindings.elements) {
          const name = (el.propertyName ?? el.name).text;
          if (
            ![
              'open',
              'constants',
              'opendir',
              'stat',
              'statSync',
              'readdirSync',
              'readFile',
              'existsSync',
              'accessSync',
              'lstatSync',
            ].includes(name)
          )
            throw Error('fs writer');
          if (name === 'open' && el.propertyName) throw Error('aliased open');
        }
      }
      if (ts.isIdentifier(node) && ['createRequire', 'getBuiltinModule'].includes(node.text))
        throw Error('alternate loader');
      if (ts.isCallExpression(node)) {
        const fn = node.expression.getText(tree);
        if (['fetch', 'request', 'navigator.sendBeacon'].includes(fn)) throw Error('transport');
        if (['require', 'import'].includes(fn)) {
          const arg = node.arguments[0];
          // Ruling 260212 permits exactly the shared source-discovery
          // expression at runner.mjs:40. It never writes to the network.
          const discovery =
            file?.href === new URL('lib/runner.mjs', root).href &&
            tree.getLineAndCharacterOfPosition(node.getStart(tree)).line === 39 &&
            node.getText(tree) === 'import(pathToFileURL(join(dir, file)).href)';
          if (!discovery) {
            if (!arg || !ts.isStringLiteral(arg) || !arg.text.startsWith('.'))
              throw Error('unbounded loader');
            follow(arg.text);
          }
        }
        if (fn === 'open' || fn === 'io.open') {
          const flags = node.arguments[1]?.getText(tree);
          if (
            flags !== "'r'" &&
            flags !==
              'constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)'
          )
            throw Error('write mode');
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  };
  for (const file of [
    'lib/runner.mjs',
    ...readdirSync(new URL('sources/', root))
      .filter((n) => /^usage.*\.mjs$/.test(n))
      .map((n) => 'sources/' + n),
  ]) {
    check(readFileSync(new URL(file, root), 'utf8'), new URL(file, root));
  }
  expect(exits).toEqual(['docket.post']);
  for (const fixture of [
    'import(resolve(name))',
    'require(moduleName)',
    'io[key](file)',
    'docket.post(name, body)',
    'const b={records:[]}',
    'const b={records,run}',
    'const b={"records":[]}',
    "obj['cwd']",
    'fetch(url)',
    'const alias=io; alias[method](file)',
    "process.getBuiltinModule('fs')",
    'p.startsWith(root)',
    'x===workspace',
    'path.resolve(x)',
    "import {normalize as safe} from 'node:path'",
    "import {writeFileSync as safe} from 'node:fs'",
    "import * as safe from 'fs'",
    "import {open} from 'fs/promises'; const alias=open;",
    "import {open} from 'fs/promises'; open('x','w')",
  ])
    expect(() => check(fixture)).toThrow();
});

it('v3.1 a deferred anonymous union is projected when its prefix becomes verified', async () => {
  const path = write(roots.claude, [line(1)]);
  const first = await pass();
  const append = JSON.stringify(line(2)) + '\n';
  appendFileSync(path, append);
  const partial = await pass(first.state, [known], { maxBytes: Buffer.byteLength(append) });
  expect(partial.coverage_complete).toBe(false);
  expect(partial.outside_totals).toEqual([]);
  const verified = await pass(partial.state);
  expect(verified.coverage_complete).toBe(true);
  expect(verified.outside_totals).toMatchObject([{ responses: 2, output: 10 }]);
  expect((await pass(verified.state)).outside_totals).toEqual([]);
});

const contextPrefix = (padding = 0) => [
  { ...meta, payload: { ...meta.payload, cwd: known } },
  {
    type: 'turn_context',
    payload: { model: 'gpt-5', ...(padding ? { padding: 'x'.repeat(padding) } : {}) },
  },
];

it('v3.2 skipping an oversized context ends Codex placement before the next token count', async () => {
  const path = write(roots.codex, contextPrefix());
  await runnerPass(openStore(home));
  const reopened = openStore(home);
  const skipped = {
    type: 'turn_context',
    payload: { cwd: 'c:/fixture/hide', padding: 'x'.repeat(4194304) },
  };
  appendFileSync(path, [skipped, count].map((x) => JSON.stringify(x) + '\n').join(''));
  const posts = await runnerPass(reopened);
  expect(JSON.stringify(posts)).not.toMatch(/hidden-codex|fixture\/work/);
  expect(posts).toMatchObject([{ records: [], run: { coverage_complete: false } }]);
});

it.for([[2], [2, 3], [2, 4], []])(
  'v3.2 delivers the verified union after every interrupted cut %j',
  async (misses, { onTestFinished }) => {
    const d = startDomain({ seed: false });
    onTestFinished(() => d.cleanup());
    addProject(d, 'OV');
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, {
        enabled: true,
        coordinator_folders: [{ project: 'OV', path: known }],
      }),
    );
    const event = (n: number) => ({
      ...line(n),
      cwd: undefined,
      message: { id: 'hidden-msg-' + n, usage: { input_tokens: 3, output_tokens: 5 } },
    });
    let state: unknown,
      delivered = 0;
    for (let i = 1; i <= Math.max(4, ...misses.map((n) => n + 2)); i++) {
      if (i <= 2) write(roots.claude, [event(i)], i + '.jsonl');
      const read = () =>
        reader.collect(
          { settings: { enabled: true, workspaces: [known], session_check: null }, state },
          {
            roots,
            now: Date.parse(at),
            io: {
              open,
              opendir,
              stat: async (p: string) => {
                if (misses.includes(i) && p.endsWith('/1.jsonl')) throw Error();
                return stat(p);
              },
            },
          },
        );
      const probe = await read();
      // Simulate interruption between projection and saving the posted cursor.
      const r = await read();
      expect(r.outside_totals).toEqual(probe.outside_totals);
      const outputs = r.outside_totals.map((row: { output: number }) => row.output);
      if (outputs.includes(10)) delivered++;
      const upload = () =>
        d.services.usage.ingest(d.read(), {
          records: r.records,
          outside_totals: r.outside_totals,
          run: { ok: true, interval_ms: 300000, coverage_complete: r.coverage_complete },
        });
      for (let retry = 0; retry < 2; retry++) {
        upload();
        const historical = d.row<{ output: number }>('SELECT output FROM usage_outside').output;
        expect(historical).toBe(delivered ? 10 : 5);
        if (i > 1 && r.coverage_complete) expect(historical).toBe(10);
        if (i > 1 && !delivered)
          expect(
            Object.values(r.state.files).some(
              (f: unknown) => (f as { receipt?: { due?: string[] } }).receipt?.due?.length,
            ),
          ).toBe(true);
      }
      state = r.state;
    }
    expect(delivered).toBe(1);
  },
);

it.for([
  [0, 0, 0, 0],
  [-1, -1, -1, -1],
  [0, -1, 0, -1],
  [-1, 1000, 0, 0],
])('v3.2 prefix budget advances or becomes explicitly ambiguous %j', async (schedule) => {
  const path = write(roots.codex, contextPrefix(512));
  const n = statSync(path).size;
  let r = await pass(undefined, [known], schedule[0] === 0 ? { maxBytes: n } : {});
  const append = JSON.stringify(count) + '\n';
  expect(Buffer.byteLength(append)).toBeLessThan(n - 1);
  appendFileSync(path, append);
  let sent = 0;
  for (const delta of schedule) {
    r = await pass(r.state, [known], { maxBytes: n + delta });
    sent += r.records.length;
    if (!sent) expect(r.coverage_complete).toBe(false);
  }
  const cursor = r.state.files[Object.keys(r.state.files)[0]!];
  expect(cursor.o).toBe(statSync(path).size);
  if (schedule.includes(1000)) expect(sent).toBe(1);
  else {
    expect(sent).toBe(0);
    expect(cursor.ambiguous).toBe(true);
  }
});

it('v3.2 a missed content check also retains the joint delivery obligation', async () => {
  write(roots.claude, [line(1)], '1.jsonl');
  const first = await pass();
  write(roots.claude, [line(2)], '2.jsonl');
  const partial = await reader.collect(
    { settings: { enabled: true, workspaces: [known], session_check: null }, state: first.state },
    {
      roots,
      io: {
        opendir,
        stat,
        open: async (p: string) => {
          if (p.endsWith('1.jsonl')) throw Error();
          return open(p, 'r');
        },
      },
    },
  );
  expect(partial.coverage_complete).toBe(false);
  const next = await pass(partial.state);
  expect(next.outside_totals).toMatchObject([{ output: 10 }]);
  expect(next.coverage_complete).toBe(true);
});

it('v3.2 an untrusted diagnostic view cannot supply wire content or coverage', async () => {
  write(roots.codex, [...contextPrefix(), count]);
  const posts: unknown[] = [];
  const runner = createRunner({
    store: openStore(home),
    log: () => {},
    sources: [
      {
        ...reader,
        collect: async (ctx: unknown) => {
          const view = await reader.collect(ctx, { roots });
          view.records[0].session_id = 'forged';
          view.coverage_complete = false;
          return view;
        },
      },
    ],
    docket: {
      readSource: async () => ({
        settings: { enabled: true, workspaces: [known], session_check: null },
      }),
      syncCapabilities: async () => ({ usageRunMetadata: true }),
      reader: () => ({}),
      post: async (_: string, body: unknown) => posts.push(body),
    },
  });
  expect(await runner.once()).toEqual({ usage: 'ran' });
  expect(posts).toMatchObject([
    { records: [{ session_id: 'hidden-codex' }], run: { coverage_complete: true } },
  ]);
});

it('v3.2 a chunk smaller than the appended line cannot trap the cursor behind its prefix', async () => {
  const path = write(roots.codex, contextPrefix(512));
  const n = statSync(path).size;
  let r = await pass();
  appendFileSync(path, JSON.stringify(count) + '\n');
  for (let i = 0; i < 4; i++) {
    r = await pass(r.state, [known], { maxBytes: n + 40, chunkBytes: 32 });
    expect(r.records).toEqual([]);
  }
  expect(r.state.files[Object.keys(r.state.files)[0]!]).toMatchObject({
    o: statSync(path).size,
    ambiguous: true,
  });
});

it('v3.2 an explicit unregistered cwd on the event cannot inherit old placement', async () => {
  write(roots.codex, [
    ...contextPrefix(),
    { ...count, payload: { ...count.payload, cwd: 'c:/fixture/hide' } },
  ]);
  const posts = await runnerPass(openStore(home));
  expect(JSON.stringify(posts)).not.toMatch(/hidden-codex|fixture\/work/);
});

it.for([true, false])(
  'v3.2 a bounded Codex prefix and a growing Claude peer both advance, placed = %s',
  async (placed) => {
    const path = write(roots.codex, contextPrefix(512));
    const n = statSync(path).size;
    let r = await pass();
    appendFileSync(path, JSON.stringify(count) + '\n');
    const peer = write(roots.claude, []);
    let progressed = false;
    for (let i = 1; i <= 6; i++) {
      appendFileSync(peer, JSON.stringify(line(i, placed ? known : folder)) + '\n');
      const store = openStore(home);
      store.source('usage').state = r.state;
      store.save();
      r = await pass(openStore(home).source('usage').state, [known], { maxBytes: n - 1 });
      expect(JSON.stringify(r.records)).not.toContain('hidden-codex');
      progressed ||= !!(placed ? r.records.length : r.outside_totals.length);
    }
    expect(progressed).toBe(true);
    expect(r.state.files[sha(path).slice(0, 16)]).toMatchObject({
      ambiguous: true,
      o: statSync(path).size,
    });
  },
);

it('v3.2 a rejected final POST keeps the complete union due across restart', async () => {
  write(roots.claude, [line(1)], '1.jsonl');
  await runnerPass(openStore(home));
  write(roots.claude, [line(2)], '2.jsonl');
  const posts: number[][] = [];
  for (const fail of [true, false, false]) {
    const runner = createRunner({
      store: openStore(home),
      log: () => {},
      sources: [{ ...reader, collect: (ctx: unknown) => reader.collect(ctx, { roots }) }],
      docket: {
        readSource: async () => ({
          settings: { enabled: true, workspaces: [known], session_check: null },
        }),
        syncCapabilities: async () => ({ usageRunMetadata: true }),
        reader: () => ({}),
        post: async (_: string, body: { outside_totals?: { output: number }[] }) => {
          if (body.outside_totals) posts.push(body.outside_totals.map((row) => row.output));
          if (fail) throw Object.assign(Error(), { code: 'unreachable' });
        },
      },
    });
    expect(await runner.once()).toEqual({ usage: fail ? 'failed' : 'ran' });
  }
  expect(posts).toEqual([[10], [10], []]);
});

it.for([
  [known, known + '/../hide'],
  [known, 'C:\\FIXTURE\\work/./..\\hide/'],
  [known, known + '-copy/'],
  [known, 'c:fixture/work'],
  [known, '\\\\?\\c:\\fixture\\work'],
  [known, known + '/bad\0part'],
  ['/server/share', '/server/share/private'],
  ['/server/share', '/server\\share/private'],
  ['/work/app-feature', '/work/app-feature'],
  ['/srv/app', '/srv/app/child'],
])(
  'v3.3 ambiguous or escaping registration %s never authorizes either provider',
  async ([registration, cwd]) => {
    const p = write(roots.codex, contextPrefix());
    await runnerPass(openStore(home), true, [registration!]);
    appendFileSync(
      p,
      JSON.stringify({ type: 'turn_context', payload: { cwd } }) +
        '\n' +
        JSON.stringify(count) +
        '\n',
    );
    write(roots.claude, [line(1, cwd)]);
    const posts = await runnerPass(openStore(home), true, [registration!]);
    expect(posts).toMatchObject([{ records: [] }]);
    expect(JSON.stringify([posts, logs, openStore(home).state])).not.toMatch(
      /hidden-(codex|claude)|fixture\/work|server\/share/,
    );
    expect((await runnerPass(openStore(home), false, [registration!]))[0]!.records).toEqual([]);
  },
);

it('v3.3 seed and embedded paths must agree before any dependent row can place a record', async () => {
  const repo = '11111111-1111-1111-1111-111111111111';
  const child = 'c:/other/dkt-7-review';
  const reply = {
    ok: true,
    result: {
      truncated: false,
      // DKT-833: prove locality so this exercises DKT-820 path evidence.
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      worktrees: [
        { id: repo + '::c:/other', path: known, branch: null, hostId: 'local' },
        { id: repo + '::' + child, path: child, branch: null, hostId: 'local' },
      ],
    },
  };
  write(roots.claude, [line(1, child)]);
  const posts = await runnerPass(openStore(home), true, [known], reply);
  expect(posts).toMatchObject([{ records: [] }]);
  expect(JSON.stringify(logs)).toContain('usage_registration_ambiguous');
  expect(JSON.stringify([posts, logs])).not.toMatch(/hidden-claude|other|fixture\/work/);
});

it('v3.3 equivalent roots and registrations have one inventory generation and deepest placement', async () => {
  const child = known + '/child';
  write(roots.claude, [line(1, 'C:\\Fixture\\Work\\a/../CHILD/./')]);
  const r = await pass(undefined, [known, child]);
  expect(r.records).toMatchObject([{ workspace: child }]);
  const next = await pass(r.state, ['C:\\fixture\\work\\.\\CHILD\\', known + '/./', known]);
  expect(next.state.inventory.generation).toBe(r.state.inventory.generation);
  expect(next.records).toEqual([]);
});

it('v3.3 inventory is scoped to the reader, with equal reserved and committed generations', async () => {
  const one = await pass();
  const two = await pass();
  expect(one.state.inventory.generation).not.toBe(two.state.inventory.generation);
  const next = reader.attempt(one.state, { workspaces: [known] }, Date.parse(at));
  expect(next.generation).toBe(one.state.inventory.generation);
});

it('v3.3 a previous cursor cannot restore pre-canonical placement authority', async () => {
  const path = write(roots.codex, [...contextPrefix(), count]);
  const r = await pass();
  const key = sha(path).slice(0, 16);
  const file = r.state.files[key];
  delete file.pathVersion;
  file.workspaceCode = sha(known);
  file.pin = { at: 1, observedSize: file.o, proof: file.proof };
  write(roots.codex, [
    ...contextPrefix(),
    { type: 'turn_context', payload: { cwd: known + '/../hide' } },
    count,
  ]);
  const replay = await pass(r.state);
  expect(replay.records).toEqual([]);
  expect(replay.state.files[key].pin).toBeUndefined();
  expect(replay.state.files[key].proof).toBeFalsy();
  expect(JSON.stringify(replay)).not.toContain('hidden-codex');
});

it('v3.3 only a live registry proof can render a canonical workspace', async () => {
  // DKT-820 covers Windows compare, POSIX root boundaries and tagged originals
  // in dkt820-usage-paths.test.ts. The caller owns only registry authority.
  const { canonicalize } = await helper('lib/usage-paths.mjs');
  const { registry } = await helper('sources/usage-outside.mjs');
  const a = registry([known]);
  const b = registry([known]);
  const { proof } = a.admit(known + '/child');
  expect(a.render(proof)).toBe(known);
  for (const invalid of [
    known,
    {},
    structuredClone(proof),
    a.restore(a.code(proof)),
    b.admit(known).proof,
    canonicalize(known, 'win32'),
  ])
    expect(() => a.render(invalid)).toThrow();
});

// DKT-820 note 261027 #1. A rewritten prefix must never authorize an append.
it.for([
  [known, 'c:/fixture/hide'],
  ['C:/Fixture/WORK/.', 'C:/Fixture/HIDE'],
])(
  'uses fresh Codex cwd after a same-length skip-path rewrite and restart %s',
  async ([registration, fresh]) => {
    const path = write(roots.codex, contextPrefix());
    await runnerPass(openStore(home), true, [registration!]);
    const reopened = openStore(home);
    const paths = await helper('lib/usage-paths.mjs');
    const observe = vi.spyOn(paths, 'isWithin');
    const before = readFileSync(path, 'utf8');
    const after = before.replace(known, fresh!);
    expect(after).not.toBe(before);
    expect(after.length).toBe(before.length);
    writeFileSync(path, after);
    appendFileSync(path, JSON.stringify(count) + '\n');
    const posts = await runnerPass(reopened, true, [registration!]);
    const observed = observe.mock.calls;
    observe.mockRestore();
    expect(observed.length).toBeGreaterThan(0);
    for (const args of observed) expect(args).toStrictEqual([fresh, registration]);
    expect(posts).toMatchObject([{ records: [] }]);
    expect(JSON.stringify([posts, logs])).not.toMatch(/hidden-codex|fixture/i);
  },
);

// DKT-820 note 261027 #3. Include an explicitly missing fourth argument.
it.for(['c:/fixture/hide', undefined, '', 'C:\\fixture\\WORK\\.'])(
  'checks the original repo-ID seed %s',
  async (embedded) => {
    const repo = '11111111-1111-1111-1111-111111111111';
    const child = 'c:/other/dkt-7-review';
    const fresh = 'C:/other/./dkt-7-review/child';
    const seed = embedded === undefined ? repo : repo + '::' + embedded;
    const reply = {
      ok: true,
      result: {
        truncated: false,
        // DKT-833: prove locality so this exercises DKT-820 path evidence.
        hostScope: { hostIds: ['local'], omittedHostIds: [] },
        worktrees: [
          { id: seed, path: known, branch: null, hostId: 'local' },
          { id: repo + '::' + child, path: child, branch: null, hostId: 'local' },
        ],
      },
    };
    write(roots.claude, [line(1, fresh)]);
    const paths = await helper('lib/usage-paths.mjs');
    const check = vi.spyOn(paths, 'isWithin');
    const posts = await runnerPass(openStore(home), true, [known], reply);
    const calls = check.mock.calls;
    check.mockRestore();
    expect(calls.at(0)).toStrictEqual([known, known, undefined, embedded]);
    if (embedded?.includes('WORK')) {
      expect(calls).toContainEqual([fresh, child, undefined, child]);
      expect(posts).toMatchObject([{ records: [{ workspace: child }] }]);
    } else {
      expect(posts).toMatchObject([{ records: [], outside_totals: [{ output: 5 }] }]);
      expect(JSON.stringify(logs)).toContain('usage_registration_ambiguous');
      expect(JSON.stringify([posts, logs])).not.toMatch(/hidden-claude|fixture|other/);
    }
  },
);

// Note 261027 #2's escaping parent remains in the denial matrix above.
it.for(['/../../../../fixture/work', '/.. /hide'])(
  'places Windows cwd normalized within the root %s',
  async (suffix) => {
    const cwd = known + suffix;
    write(roots.claude, [line(1, cwd)]);
    write(roots.codex, [...contextPrefix(), { type: 'turn_context', payload: { cwd } }, count]);
    expect((await pass()).records).toMatchObject([{ workspace: known }, { workspace: known }]);
  },
);

// Note 261027 #3 and #4, including exact matches.
it.for([
  ['/server/share', '/server/share/private'],
  ['/work', '/work/private'],
  ['/work', '/work'],
])('counts untagged POSIX %s anonymously', async ([registration, cwd]) => {
  write(roots.claude, [line(1, cwd)]);
  const posts = await runnerPass(openStore(home), true, [registration!]);
  expect(posts).toMatchObject([
    { records: [], outside_totals: [{ session_code: sha('hidden-claude'), output: 5 }] },
  ]);
  expect(JSON.stringify([posts, logs])).not.toMatch(/hidden-claude|server\/share|\/work/);
});
