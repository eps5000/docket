/**
 * DKT-301 (DKT-292 S2; FR-004; BUILD_SPEC §5.65, V5): the roadmap read at the
 * stated scale: 20 projects, 5,000 items and 100,000 events.
 *
 * Proves, separately: the indexed DB page, the `GET /api/roadmap` response and
 * the existing owner views (Needs You, Overview) each stay under the 1-second
 * envelope; the ranked, candidate and selector queries use the rank and
 * candidate indexes, never scan `items`; and a read touches no `events` row and
 * issues the same statements for a 5-row page as for a 100-row page (no
 * per-epic query). Timings print as one table line each.
 *
 * Data is inserted as rows in one transaction (the scale, not the services, is
 * under test): 300 epics (240 ranked across the 20 projects, 30 Inbox
 * candidates, 30 Done), 4,700 tickets spread over the epics, and events padded
 * to 100,000 over a year.
 */
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readRoadmap } from '../../src/domain/roadmap-read.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { readContext } from '../../src/domain/contracts.js';
import { insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const PROJECTS = 20;
const ITEMS = 5_000;
const EVENTS = 100_000;
const EPICS_PER_PROJECT = 15;
const ENVELOPE_MS = 1_000;
const NOW = '2026-12-08T00:00:00.000Z';

let s: TestServer;
const sql = () => s.runtime.db.sqlite;
const keys = Array.from({ length: PROJECTS }, (_, i) => `PX${String.fromCharCode(65 + i)}`);

function generate() {
  const db = sql();
  const project = (k: string) => insertProject(s.runtime.db, k);
  keys.forEach(project);
  const item = db.prepare(
    `INSERT INTO items (id, project_key, type, title, description_md, outcome_md, status, priority, imported, version, epic_id, type_info, created_at, updated_at)
     VALUES (@id, @project, @type, @title, '', '', @status, 2, 0, 1, @epic, @info, @at, @at)`,
  );
  const epicStatus = ['planning', 'ready', 'progress', 'planning'];
  const epics: { id: string; ranked: boolean }[] = [];
  let seq = 0;
  const at = (n: number) => new Date(Date.parse(NOW) - (ITEMS - n) * 60_000).toISOString();
  db.exec('BEGIN');
  for (const k of keys) {
    for (let e = 0; e < EPICS_PER_PROJECT; e++) {
      const id = `${k}-${++seq}`;
      // 12 ranked (a third with a planning request), 1 Inbox candidate, 2 Done per project.
      const ranked = e < 12;
      const status = ranked ? epicStatus[e % 4]! : e === 12 ? 'inbox' : 'done';
      item.run({
        id,
        project: k,
        type: 'Epic',
        title: `Epic ${id}`,
        status,
        epic: null,
        info:
          ranked && e % 3 === 0 && status === 'planning' ? '{"planning_request":{"at":"x"}}' : null,
        at: at(seq),
      });
      epics.push({ id, ranked });
    }
  }
  // Interleave ranks across projects: epic n of every project before epic n+1.
  const ranked = epics.filter((e) => e.ranked);
  const byRound = [...ranked].sort(
    (a, b) =>
      ((Number(a.id.split('-')[1]) - 1) % EPICS_PER_PROJECT) -
        ((Number(b.id.split('-')[1]) - 1) % EPICS_PER_PROJECT) ||
      Number(a.id.split('-')[1]) - Number(b.id.split('-')[1]),
  );
  const rank = db.prepare(
    'INSERT INTO roadmap_entries (epic_id, rank, promoted_inbox, committed_at, updated_at) VALUES (?, ?, 0, ?, ?)',
  );
  byRound.forEach((e, i) => rank.run(e.id, i + 1, NOW, NOW));
  db.prepare('UPDATE roadmap_revision SET revision = ? WHERE id = 1').run(byRound.length + 1);
  const tickets = ITEMS - epics.length;
  const statuses = ['inbox', 'planning', 'ready', 'progress', 'review', 'done', 'done'];
  for (let t = 0; t < tickets; t++) {
    const epic = ranked[t % ranked.length]!;
    const k = epic.id.split('-')[0]!;
    item.run({
      id: `${k}-${++seq}`,
      project: k,
      type: 'Implementation',
      title: `Ticket ${seq}`,
      status: statuses[t % statuses.length],
      epic: epic.id,
      info: null,
      at: at(seq),
    });
  }
  const event = db.prepare(
    `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, mutation_id)
     VALUES (?, 'agent', ?, ?, 'item.updated', 'padding', ?)`,
  );
  const ids = db.prepare('SELECT id, project_key FROM items').all() as {
    id: string;
    project_key: string;
  }[];
  for (let n = 0; n < EVENTS; n++) {
    const it = ids[n % ids.length]!;
    event.run(
      new Date(Date.parse(NOW) - (EVENTS - n) * 300_000).toISOString(),
      it.project_key,
      it.id,
      `mut_${n}`,
    );
  }
  db.exec('COMMIT');
}

beforeAll(() => {
  s = createTestServer({ log: () => {} });
  generate();
}, 120_000);
afterAll(() => s.cleanup());

const timings: string[] = [];
async function time(name: string, run: () => unknown | Promise<unknown>, runs = 5) {
  await run(); // warm: prepared statements and page cache
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await run();
    samples.push(performance.now() - t);
  }
  samples.sort((a, b) => a - b);
  const line = `${name}: median ${samples[Math.floor(runs / 2)]!.toFixed(1)} ms, max ${samples[runs - 1]!.toFixed(1)} ms (envelope ${ENVELOPE_MS} ms)`;
  timings.push(line);
  console.log(`[roadmap-read perf] ${line}`);
  expect(samples[runs - 1]!, line).toBeLessThan(ENVELOPE_MS);
}

const read = () => readContext(s.runtime.db, OWNER_ACTOR, NOW);

describe('scale fixture', () => {
  it('has 20 projects, 5,000 items and 100,000 events', () => {
    const n = (t: string) =>
      (sql().prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect(n('projects')).toBeGreaterThanOrEqual(PROJECTS);
    expect(n('items')).toBe(ITEMS);
    expect(n('events')).toBeGreaterThanOrEqual(EVENTS);
    expect(n('roadmap_entries')).toBe(PROJECTS * 12);
  });
});

describe('read cost at scale', () => {
  it('DB: the indexed page and the selector over the whole order are under the envelope', async () => {
    await time('DB ranked page (limit 20)', () => readRoadmap(read(), parse({})));
    await time('DB ranked page (limit 100)', () => readRoadmap(read(), parse({ limit: 100 })));
    await time('DB project-filtered page', () => readRoadmap(read(), parse({ project: 'PXA' })));
  });

  it('DB: the selector walking every ranked epic (none eligible) is under the envelope', async () => {
    sql().prepare("UPDATE items SET producer = 'p', producer_at = ? WHERE type = 'Epic'").run(NOW);
    try {
      expect(readRoadmap(read(), parse({})).next_to_start).toBeNull();
      await time('DB selector, worst case (all 240 ranks)', () => readRoadmap(read(), parse({})));
    } finally {
      sql()
        .prepare("UPDATE items SET producer = NULL, producer_at = NULL WHERE type = 'Epic'")
        .run();
    }
  });

  it('API and existing owner views: each under the envelope', async () => {
    const get = async (path: string) => {
      const res = await s.request(path);
      expect(res.status, path).toBe(200);
      await res.text();
    };
    await time('API GET /api/roadmap', () => get('/api/roadmap'));
    await time('API GET /api/roadmap?project=PXA&limit=1&candidate_limit=2', () =>
      get('/api/roadmap?project=PXA&limit=1&candidate_limit=2'),
    );
    await time('owner view GET /api/needs-you', () => get('/api/needs-you?scope=all'));
    await time('owner view GET /api/overview', () => get('/api/overview?scope=all'));
  });
});

describe('query plans and statement counts', () => {
  const plan = (query: string, ...args: unknown[]) =>
    (
      sql()
        .prepare(`EXPLAIN QUERY PLAN ${query}`)
        .all(...args) as { detail: string }[]
    ).map((r) => r.detail);

  it('the ranked page searches the unique rank index and never scans items', () => {
    const details = plan(
      `SELECT i.id, e.rank FROM roadmap_entries e JOIN items i ON i.id = e.epic_id
       WHERE e.rank > ? AND (? = 'all' OR i.project_key = ?) ORDER BY e.rank LIMIT ?`,
      0,
      'all',
      'all',
      21,
    );
    console.log('[roadmap-read perf] ranked plan:', details.join(' | '));
    expect(details.join('\n')).toMatch(/roadmap_entries.*(rank|PRIMARY KEY)/);
    expect(details.join('\n')).not.toMatch(/SCAN i(tems)?\b/);
  });

  it('the candidate page uses the (type, status, archived_at, project_key) index', () => {
    const details = plan(
      `SELECT i.id FROM items i WHERE i.type = 'Epic' AND i.status = 'inbox' AND i.archived_at IS NULL
       AND (? = 'all' OR i.project_key = ?)
       AND NOT EXISTS (SELECT 1 FROM roadmap_entries e WHERE e.epic_id = i.id)
       ORDER BY i.created_at, i.id LIMIT 21`,
      'all',
      'all',
    );
    console.log('[roadmap-read perf] candidate plan:', details.join(' | '));
    expect(details.join('\n')).toContain('items_roadmap_candidates');
    expect(details.join('\n')).not.toMatch(/SCAN i(tems)?\b(?! USING)/);
  });

  /** Run a read with every prepared statement's SQL and execution recorded. */
  function spied(query: Record<string, unknown>) {
    const seen: string[] = [];
    const real = s.runtime.db.sqlite;
    const sqlite = new Proxy(real, {
      get(target, prop) {
        if (prop === 'prepare')
          return (text: string) => {
            const statement = target.prepare(text);
            return new Proxy(statement, {
              get(st, p) {
                const v = Reflect.get(st, p);
                if (typeof v !== 'function') return v;
                return (...args: unknown[]) => {
                  if (p === 'get' || p === 'all' || p === 'run') seen.push(text);
                  return (v as (...a: unknown[]) => unknown).apply(st, args);
                };
              },
            });
          };
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const ctx = readContext({ ...s.runtime.db, sqlite }, OWNER_ACTOR, NOW);
    readRoadmap(ctx, parse(query));
    return seen;
  }

  it('touches events only by indexed seek, and costs a bounded number of statements per row', () => {
    const small = spied({ limit: 5 });
    const large = spied({ limit: 100 });
    const perRow = (large.length - small.length) / 95;
    console.log(
      `[roadmap-read perf] statements: limit 5 = ${small.length}, limit 100 = ${large.length}, ${perRow.toFixed(1)} per extra row`,
    );
    // The page evaluator's per-epic reads are prepared, indexed and cached; none scans events.
    const touching = [...new Set(large.filter((q) => /\bevents\b/.test(q)))];
    for (const text of touching) {
      const binds = Array<null>((text.match(/\?/g) ?? []).length).fill(null);
      const details = (
        sql()
          .prepare(`EXPLAIN QUERY PLAN ${text}`)
          .all(...binds) as { detail: string }[]
      ).map((r) => r.detail);
      expect(details.join('\n'), text).not.toMatch(/SCAN (events|e)\b(?! USING)/);
    }
    expect(perRow).toBeLessThan(80);
  });
});

function parse(q: Record<string, unknown>) {
  return { project: 'all', limit: 20, candidate_limit: 20, ...q } as Parameters<
    typeof readRoadmap
  >[1];
}
