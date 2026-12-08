/**
 * DKT-301 (FR-004, FR-005; BUILD_SPEC §5.65, V5): the roadmap read and the
 * next-to-start selector at the stated scale, 20 projects, 5,000 items and
 * 100,000 events, with the owner views they touch.
 *
 * The data is bulk-inserted in one transaction (so this runs in CI, unlike the
 * on-demand tests/perf/scale.test.ts): 20 projects of 250 items, each with 10
 * committed epics (200 ranked, interleaved across projects in global order),
 * 2 Inbox candidates and 238 tickets; `blocks` links; and an event log padded
 * to 100,000 rows, most of them on the ranked epics, so a per-epic event scan
 * would show. The selector's worst case is built in: every ranked epic but the
 * last is ineligible, a third of them by a cheap fact (lead run, owner question,
 * status pin or open blocker) and the rest only by the workflow engine (no
 * planning request, so the owner acts next), and the last-ranked epic is the
 * one that needs a producer.
 *
 * Checked: every statement the DB read runs that touches `events` uses an index
 * (no SCAN of events); the DB read, the API pages, Needs You, Overview and
 * get_digest each answer under the 1-second envelope; the digest keeps its text
 * cap. Timings print for the PR.
 */
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import { nextToStart, roadmapPage } from '../../src/domain/roadmap-read.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { insertProject } from '../helpers.js';
import { expectOk, startHarness, tokens, type ContractHarness } from './harness.js';

const PROJECTS = 20;
const ITEMS = 5_000;
const EVENTS = 100_000;
const EPICS_PER_PROJECT = 10;
const CANDIDATES_PER_PROJECT = 2;
const ENVELOPE_MS = 1_000;

let h: ContractHarness;
let lastEpic = '';
const sql = () => h.server.runtime.db.sqlite;
const count = (table: string) =>
  (sql().prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const timings: { name: string; ms: number; unit?: string }[] = [];

function keyOf(p: number): string {
  return p === 0 ? 'DKT' : p === 1 ? 'GF' : `P${String.fromCharCode(63 + p)}`;
}

function generate(): void {
  const now = h.server.runtime.clock().toISOString();
  const db = sql();
  const item = db.prepare(
    `INSERT INTO items (id, project_key, type, title, status, priority, epic_id, type_info,
       status_pin, status_pin_at, status_pin_by, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 2, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  const rank = db.prepare(
    `INSERT INTO roadmap_entries (epic_id, rank, promoted_inbox, committed_at, updated_at)
     VALUES (?, ?, 0, ?, ?)`,
  );
  const link = db.prepare(
    `INSERT INTO links (id, from_id, to_id, type, created_by, created_at, updated_at) VALUES (?, ?, ?, 'blocks', 'owner', ?, ?)`,
  );
  const run = db.prepare(
    `INSERT INTO runs (id, item_id, client, label, is_lead, state, last_signal_at, last_signal_kind,
       lease_expires_at, created_at, updated_at)
     VALUES (?, ?, 'claude', ?, 1, 'open', ?, 'session', ?, ?, ?)`,
  );
  const question = db.prepare(
    'INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const event = db.prepare(
    `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, mutation_id)
     VALUES (?, 'agent', ?, ?, ?, 'scale event', ?)`,
  );
  const lease = new Date(Date.parse(now) + 3_600_000).toISOString();
  const request = JSON.stringify({ planning_request: { at: now, note: null } });
  db.transaction(() => {
    db.prepare('DELETE FROM roadmap_entries').run();
    const epics: { id: string; project: string }[][] = [];
    const tickets: string[] = [];
    const perProject = ITEMS / PROJECTS;
    for (let p = 0; p < PROJECTS; p++) {
      const key = keyOf(p);
      insertProject(h.server.runtime.db, key);
      let n = 0;
      const mine: { id: string; project: string }[] = [];
      for (let e = 0; e < EPICS_PER_PROJECT; e++) {
        const id = `${key}-${++n}`;
        item.run(
          id,
          key,
          'Epic',
          `Epic ${e} of ${key}`,
          e < 8 ? 'planning' : 'progress',
          null,
          null,
          null,
          null,
          null,
          now,
          now,
        );
        mine.push({ id, project: key });
      }
      for (let c = 0; c < CANDIDATES_PER_PROJECT; c++) {
        const id = `${key}-${++n}`;
        item.run(
          id,
          key,
          'Epic',
          `Candidate ${c} of ${key}`,
          'inbox',
          null,
          null,
          null,
          null,
          null,
          now,
          now,
        );
      }
      const statuses = ['done', 'progress', 'ready', 'planning', 'review', 'inbox'];
      while (n < perProject) {
        const id = `${key}-${++n}`;
        item.run(
          id,
          key,
          'Implementation',
          `Ticket ${n} of ${key}`,
          statuses[n % statuses.length],
          mine[n % mine.length]!.id,
          null,
          null,
          null,
          null,
          now,
          now,
        );
        tickets.push(id);
        if (n % 3 === 0) link.run(`lnk_${id}`, `${key}-${n - 1}`, id, now, now);
      }
      epics.push(mine);
      db.prepare('UPDATE projects SET next_seq = ? WHERE key = ?').run(n + 1, key);
    }
    // Interleave projects in one global order: rank 1 is DKT-1, rank 2 GF-1, …
    const order: string[] = [];
    for (let e = 0; e < EPICS_PER_PROJECT; e++)
      for (let p = 0; p < PROJECTS; p++) order.push(epics[p]![e]!.id);
    order.forEach((id, i) => rank.run(id, i + 1, now, now));
    lastEpic = order[order.length - 1]!;
    order.forEach((id, i) => {
      if (id === lastEpic) {
        db.prepare('UPDATE items SET type_info = ? WHERE id = ?').run(request, id);
        return;
      }
      if (i % 3 !== 0) return;
      switch ((i / 3) % 4) {
        case 0:
          run.run(`run_scale_${i}`, id, `producer-${i}`, now, lease, now, now);
          break;
        case 1:
          question.run(`q_scale_${i}`, id, 'Which first?', 'producer', now, now);
          break;
        case 2:
          db.prepare(
            "UPDATE items SET status_pin = 'planning', status_pin_at = ?, status_pin_by = 'owner' WHERE id = ?",
          ).run(now, id);
          break;
        default:
          link.run(`lnk_epic_${i}`, tickets[i]!, id, now, now);
      }
    });
    // Pad the journal: most events on the ranked epics, the rest on tickets.
    const existing = count('events');
    const ranked = order.length;
    for (let i = existing; i < EVENTS; i++) {
      const onEpic = i % 5 !== 0;
      const id = onEpic ? order[i % ranked]! : tickets[i % tickets.length]!;
      const project = id.split('-')[0]!;
      event.run(now, project, id, onEpic ? 'note.added' : 'item.updated', `mut_scale_${i}`);
    }
  })();
}

/** The fastest of five runs: the read's own cost, not a GC pause or contention from parallel test files. */
async function time(name: string, fn: () => unknown | Promise<unknown>): Promise<number> {
  const samples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    await fn();
    samples.push(performance.now() - t);
  }
  const ms = Math.min(...samples);
  timings.push({ name, ms: Math.round(ms) });
  return ms;
}

async function get(path: string): Promise<Record<string, unknown>> {
  const res = await h.server.request(path);
  expect(res.status, path).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  const t = performance.now();
  generate();
  timings.push({ name: 'fixture build', ms: Math.round(performance.now() - t) });
}, 120_000);
afterAll(async () => {
  console.log(
    `roadmap read cost at ${PROJECTS} projects / ${count('items')} items / ${count('events')} events:\n` +
      timings.map((x) => `  ${x.name}: ${x.ms} ${x.unit ?? 'ms'}`).join('\n'),
  );
  await h.close();
});

describe('roadmap read cost at 20 projects, 5,000 items, 100,000 events', () => {
  it('builds the stated scale', () => {
    expect(count('projects')).toBe(PROJECTS);
    expect(count('items')).toBe(ITEMS);
    expect(count('events')).toBe(EVENTS);
    expect(count('roadmap_entries')).toBe(PROJECTS * EPICS_PER_PROJECT);
  });

  it('reads every event through an index: no per-epic or whole-journal scan', () => {
    const db = h.server.runtime.db;
    const statements: { query: string; args: unknown[] }[] = [];
    const proxy = new Proxy(db.sqlite, {
      get(target, property) {
        if (property !== 'prepare') return Reflect.get(target, property);
        return (query: string) => {
          const statement = target.prepare(query);
          return new Proxy(statement, {
            get(inner, method) {
              const value = Reflect.get(inner, method);
              if (method === 'all' || method === 'get' || method === 'iterate')
                return (...args: unknown[]) => {
                  statements.push({ query, args });
                  return Reflect.apply(value as (...a: unknown[]) => unknown, inner, args);
                };
              return typeof value === 'function' ? value.bind(inner) : value;
            },
          });
        };
      },
    });
    const page = roadmapPage(
      readContext({ ...db, sqlite: proxy } as typeof db, OWNER_ACTOR, h.server.runtime.clock()),
      h.server.runtime.config,
      { project: 'all', limit: 25 },
    );
    expect(page.next_to_start).toEqual({
      id: lastEpic,
      rank: PROJECTS * EPICS_PER_PROJECT,
      reason: 'needs a producer',
    });
    const touching = statements.filter((s) => /\bevents\b/.test(s.query));
    expect(touching.length).toBeGreaterThan(0);
    const scans: string[] = [];
    for (const s of touching) {
      // The aliases this statement gives the events table.
      const aliases = new Set(['events']);
      for (const m of s.query.matchAll(/\bevents\s+(?:AS\s+)?([a-z_]\w*)/gi))
        if (!/^(WHERE|JOIN|ON|INDEXED|GROUP|ORDER|LIMIT)$/i.test(m[1]!)) aliases.add(m[1]!);
      const plan = db.sqlite.prepare(`EXPLAIN QUERY PLAN ${s.query}`).all(...s.args) as {
        detail: string;
      }[];
      for (const { detail } of plan) {
        const scan = /^SCAN (\w+)/.exec(detail);
        if (scan && aliases.has(scan[1]!)) scans.push(`${detail} :: ${s.query.slice(0, 80)}`);
      }
    }
    expect(scans).toEqual([]);
  }, 30_000);

  it('answers the DB read, the API pages and the owner views within the 1-second envelope', async () => {
    const r = () => readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock());
    const config = h.server.runtime.config;
    const results = {
      db: await time('DB roadmapPage(all, 25)', () =>
        roadmapPage(r(), config, { project: 'all', limit: 25 }),
      ),
      selector: await time('DB nextToStart(all), worst case', () =>
        nextToStart(r(), config, 'all'),
      ),
      dbFiltered: await time('DB roadmapPage(GF, 25)', () =>
        roadmapPage(r(), config, { project: 'GF', limit: 25 }),
      ),
      api: await time('API GET /api/roadmap', () => get('/api/roadmap')),
      apiFiltered: await time('API GET /api/roadmap?project=GF', () =>
        get('/api/roadmap?project=GF'),
      ),
      needsYou: await time('API GET /api/needs-you?scope=all', () =>
        get('/api/needs-you?scope=all'),
      ),
      needsYouGf: await time('API GET /api/needs-you?scope=GF', () =>
        get('/api/needs-you?scope=GF'),
      ),
      overview: await time('API GET /api/overview?scope=all&window=7d', () =>
        get('/api/overview?scope=all&window=7d'),
      ),
      digest: await time('MCP get_digest GF', async () =>
        expectOk(await h.call('get_digest', { project: 'GF' })),
      ),
    };
    for (const [name, ms] of Object.entries(results))
      expect(ms, `${name}: ${Math.round(ms)} ms`).toBeLessThan(ENVELOPE_MS);
  }, 60_000);

  it('pages a lane by cursor and keeps the digest within its caps at scale', async () => {
    const first = await get('/api/roadmap?limit=50');
    const ranked = first.ranked as { total: number; rows: unknown[]; next_cursor: string };
    expect(ranked.total).toBe(PROJECTS * EPICS_PER_PROJECT);
    expect(ranked.rows).toHaveLength(50);
    const second = await get(`/api/roadmap?limit=50&ranked_cursor=${ranked.next_cursor}`);
    expect((second.ranked as { rows: { rank: number }[] }).rows[0]!.rank).toBe(51);
    expect((first.candidates as { total: number }).total).toBe(PROJECTS * CANDIDATES_PER_PROJECT);

    const { structured, text } = expectOk(
      await h.call('get_digest', { project: lastEpic.split('-')[0] }),
    );
    expect(structured.next_to_start).toEqual({
      id: lastEpic,
      rank: PROJECTS * EPICS_PER_PROJECT,
      reason: 'needs a producer',
    });
    expect(text.length).toBeLessThanOrEqual(4_000);
    timings.push({
      name: `get_digest ${lastEpic.split('-')[0]} text`,
      ms: tokens(text),
      unit: 'tokens',
    });
  }, 30_000);
});
