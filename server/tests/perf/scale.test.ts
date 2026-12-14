/**
 * Performance at the stated scale (tasks.md T143; SC-013; BUILD_SPEC §10):
 * 20 projects, 5,000 items and 100,000 events. Owner views must answer in
 * under 1 s, and agent calls must have a p95 under 500 ms.
 *
 * The owner-view test also runs in CI; the full suite remains on demand:
 * `pnpm --filter @docket/server perf` (vitest.perf.config.ts). It prints a timing table. With
 * DOCKET_PERF_KEEP=<dir> it also keeps the data set (database, documents,
 * secrets), to load into a throwaway volume and time the screens in a browser.
 *
 * The data: the sample seed (2 projects), plus 18 generated projects built
 * through the domain services (items with epics, labels, effort and planned
 * dates; `blocks` links, cross-project ones included). Statuses are then
 * spread (a fixture write, with a status event for each move), and the
 * event log is padded to 100,000 rows with realistic item events spread
 * over a year. Owner views go through the UI API with an owner session;
 * agent calls go through the official MCP SDK client, as a real agent's do.
 */
import { cpSync, mkdirSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../../src/domain/write.js';
import { startHarness, type ContractHarness } from '../contract/harness.js';
import { ORIGIN, createTestServer, parseSetCookies } from '../integration/harness.js';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { needsYouCount, ownerNeedsYouCount } from '@docket/shared';
import type { ViewsService } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { TestClock } from '../helpers.js';
import { createCalibration, type Calibration } from './calibration.js';
import {
  COLD_WORK_FIRST_MS,
  COLD_WORK_POST_WRITE_MS,
  judgeSpeed,
  type SpeedSample,
  type SpeedVerdict,
} from './speed-gate.js';

const PROJECTS = 20;
const ITEMS = 5_000;
const EVENTS = 100_000;
const OWNER_BUDGET_MS = 1_000;
const COLD_ROUNDS = 5;
const MAX_COLD_ROUNDS = 10;
const AGENT_P95_MS = 500;
const RUNS_PER_CALL = 30;

let h: ContractHarness;
let machine: Calibration;
let cookie = '';
let csrf = '';
const rows: {
  kind: 'owner' | 'agent';
  name: string;
  n: number;
  p50: number;
  p95: number;
  max: number;
}[] = [];

const sql = () => h.server.runtime.db.sqlite;
const count = (table: string) =>
  (sql().prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

function stats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: s[s.length - 1]! };
}

/** Generate the data set (see the header). */
function generate(): void {
  const runtime = h.server.runtime;
  const now = h.server.clock.now();
  const nowIso = now.toISOString();
  const agent: Actor = {
    kind: 'agent',
    client: 'claude',
    label: 'perf',
    session_id: 'sess-perf',
    run_id: null,
  };
  const write = <T>(fn: Parameters<typeof runtime.write.run>[1]) =>
    runtime.write.run({ actor: agent, operation: 'perf', args: {}, idempotencyKey: null }, fn)
      .result as T;

  const insertProject = sql().prepare(
    `INSERT INTO projects (id, key, name, short_name, color, next_seq, default_satisfied_when, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, '#3b5bdb', 1, 'done', 1, ?, ?)`,
  );
  const existing = count('projects');
  const keys: string[] = [];
  for (let p = 0; existing + keys.length < PROJECTS; p++) {
    const key = `PX${String.fromCharCode(65 + p)}`;
    insertProject.run(`prj_${key}`, key, `Perf project ${p}`, `Perf ${p}`, nowIso, nowIso);
    keys.push(key);
  }

  const perProject = Math.ceil((ITEMS - count('items')) / keys.length);
  const day = (offset: number) =>
    new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const all: string[] = [];
  let previousProjectEpic: string | undefined;
  for (const key of keys) {
    const epics: string[] = [];
    const projectTickets: string[] = [];
    for (let e = 0; e < 6 && all.length < ITEMS; e++) {
      const { id } = write<{ id: string }>((w) =>
        runtime.services.items.create(w, {
          project: key,
          type: 'Epic',
          title: `Epic ${e} of ${key}: a deliverable the owner would recognise`,
          priority: 2,
          status: 'planning',
          outcome_md: 'Users can do the thing this epic delivers.',
          acceptance: ['The deliverable works for the owner.'],
        } as never),
      );
      epics.push(id);
    }
    const ticketsByEpic: string[][] = epics.map(() => []);
    for (let i = epics.length; i < perProject && count('items') < ITEMS; i++) {
      const dated = i % 4 === 0;
      const epicIndex = i % epics.length;
      const { id } = write<{ id: string }>((w) =>
        runtime.services.items.create(w, {
          project: key,
          type: (['Story', 'Task', 'Bug'] as const)[i % 3],
          title: `Item ${i} in ${key}: implement part ${i} of the feature`,
          priority: ((i % 3) + 1) as 1 | 2 | 3,
          status: 'planning',
          epic: epics[epicIndex],
          labels: [`area-${i % 5}`, ...(i % 7 === 0 ? ['ui-refresh'] : [])],
          effort: (i % 8) + 1,
          description_md: `Detailed description for item ${i}. `.repeat(4),
          outcome_md: `Part ${i} of the feature works.`,
          acceptance: ['It works as described', 'Tests cover it'],
          ...(dated ? { planned_start: day((i % 30) - 10), planned_end: day((i % 30) - 3) } : {}),
        } as never),
      );
      all.push(id);
      projectTickets.push(id);
      ticketsByEpic[epicIndex]!.push(id);
    }
    // Ticket blockers stay inside an epic. Epic-to-ticket blockers model
    // cross-epic dependencies without blocking an epic's own claim.
    for (const tickets of ticketsByEpic) {
      for (let i = 1; i < tickets.length; i += 3) {
        write((w) =>
          runtime.services.links.link(w, {
            from: tickets[i - 1]!,
            to: tickets[i]!,
            type: 'blocks',
          }),
        );
      }
    }
    for (let i = 1; i < epics.length; i++) {
      const target = ticketsByEpic[i]![0];
      if (!target) continue;
      write((w) =>
        runtime.services.links.link(w, {
          from: epics[i - 1]!,
          to: target,
          type: 'blocks',
        }),
      );
    }
    const source = previousProjectEpic;
    if (source && projectTickets.length) {
      write((w) =>
        runtime.services.links.link(w, {
          from: source,
          to: projectTickets[0]!,
          type: 'blocks',
        }),
      );
    }
    previousProjectEpic = epics[epics.length - 1];
  }

  // Spread statuses: 35% done, 10% review, 15% in progress, 25% ready, the rest planning.
  const setStatus = sql().prepare(
    'UPDATE items SET status = ?, version = version + 1 WHERE id = ?',
  );
  const insertEvent = sql().prepare(
    `INSERT INTO events (at, actor_kind, client, label, project_key, item_id, type, summary, data, mutation_id)
     VALUES (?, 'agent', 'claude', 'perf', ?, ?, ?, ?, ?, ?)`,
  );
  const yearAgo = now.getTime() - 365 * 86_400_000;
  sql().transaction(() => {
    // Ready tickets need a ready parent epic before the claim write loop can run.
    for (const key of keys) {
      sql()
        .prepare(
          "UPDATE items SET status = 'ready', version = version + 1 WHERE project_key = ? AND type = 'Epic'",
        )
        .run(key);
    }
    all.forEach((id, i) => {
      const r = i % 20;
      const status =
        r < 7 ? 'done' : r < 9 ? 'review' : r < 12 ? 'progress' : r < 17 ? 'ready' : 'planning';
      if (status === 'planning') return;
      setStatus.run(status, id);
      insertEvent.run(
        new Date(now.getTime() - (i % 25) * 86_400_000).toISOString(),
        id.split('-')[0],
        id,
        'item.status_changed',
        `${id} moved to ${status}`,
        JSON.stringify({ status: { old: 'planning', new: status } }),
        `mut_perf_s${i}`,
      );
    });
    // Pad the log to 100,000 events: edits and notes, spread over a year.
    const missing = EVENTS - count('events');
    for (let k = 0; k < missing; k++) {
      const id = all[k % all.length]!;
      const at = new Date(yearAgo + Math.floor(((now.getTime() - 60_000 - yearAgo) * k) / missing));
      const edit = k % 3 !== 0;
      insertEvent.run(
        at.toISOString(),
        id.split('-')[0],
        id,
        edit ? 'item.updated' : 'note.added',
        edit ? `claude updated ${id}: description` : `claude noted on ${id}: progress`,
        JSON.stringify(
          edit
            ? { changed: { description_md: { old: 'a', new: 'b' } } }
            : { text: 'Progress: tests pass locally.' },
        ),
        `mut_perf_e${k}`,
      );
    }
  })();
}

let canonicalFixtureObservedMoves = false;

/** Match the browser fixture: real reconciler moves, then keep 100,000 events. */
function settleCanonicalFixture(): void {
  let passes = 0;
  let moves = 0;
  let totalMoves = 0;
  do {
    let after = '';
    moves = 0;
    while (true) {
      const batch = reconcileWorkflowBatch(h.server.runtime, {
        after,
        limit: 25,
        reason: 'startup',
      });
      moves += batch.moved.length;
      if (batch.complete) break;
      after = batch.after;
    }
    totalMoves += moves;
    passes++;
  } while (moves > 0 && passes < 5);
  expect(moves, 'canonical fixture reconciliation converges').toBe(0);
  if (!canonicalFixtureObservedMoves) {
    expect(totalMoves, 'settled fixture has real status moves').toBeGreaterThan(1_000);
    canonicalFixtureObservedMoves = true;
  }

  // Reconciliation appends real status events. Remove only synthetic filler
  // events so the retained fixture still has exactly 100,000 event rows.
  const excess = count('events') - EVENTS;
  if (excess > 0) {
    sql()
      .prepare(
        `DELETE FROM events WHERE seq IN (
           SELECT seq FROM events WHERE mutation_id LIKE 'mut_perf_e%'
           ORDER BY seq DESC LIMIT ?
         )`,
      )
      .run(excess);
  }
  expect(count('events')).toBe(EVENTS);
  console.log(`Settled canonical fixture in ${passes} passes, ${totalMoves} status moves`);
}

async function owner(path: string): Promise<{ status: number; ms: number }> {
  const t0 = performance.now();
  const res = await h.server.app.request(`${ORIGIN}${path}`, {
    headers: { cookie, 'x-csrf-token': csrf },
  });
  await res.text();
  return { status: res.status, ms: performance.now() - t0 };
}

/**
 * One cold Work read, its next read and the read after a write, on a server
 * started for this sample. Every Docket cache hangs off the server's database
 * handle or its own routes, so a fresh server starts without any. What does
 * carry over within the process is compiled code, which is why the first
 * sample of a run is the slowest and the gate doesn't rest on it alone.
 */
async function coldWork(
  layout: 'board' | 'list',
  opts: { delayMs?: number; checkCounts?: boolean } = {},
): Promise<{ first: number; next: number; postWrite: number; statements: number }> {
  const fresh = createTestServer({
    dataDir: h.server.dataDir,
    clock: h.server.clock,
    log: () => {},
  });
  const { sqlite } = fresh.runtime.db;
  const epic = sqlite.prepare("SELECT title FROM items WHERE id = 'PXF-1'").get() as {
    title: string;
  };
  const retitle = sqlite.prepare("UPDATE items SET title = ? WHERE id = 'PXF-1'");
  try {
    const unlock = await fresh.request('/api/session/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ key: fresh.runtime.secrets.ownerKey() }),
    });
    const freshCookie = Object.entries(parseSetCookies(unlock))
      .map(([name, value]) => `${name}=${value.value}`)
      .join('; ');
    slowWork(fresh.runtime.services.views, opts.delayMs ?? 0);
    const prepare = vi.spyOn(sqlite, 'prepare');
    const path = `/api/work?scope=all&level=epics&filter_target=epics&quick=active&layout=${layout}`;
    const get = async () => {
      const started = performance.now();
      const response = await fresh.request(path, { headers: { cookie: freshCookie } });
      const ms = performance.now() - started;
      expect(response.status).toBe(200);
      return { ms, etag: response.headers.get('etag'), body: await response.text() };
    };
    const first = await get();
    const statements = prepare.mock.calls.length;
    prepare.mockRestore();
    const next = await get();
    const changedTitle = `${epic.title} changed`;
    retitle.run(changedTitle);
    const postWrite = await get();
    expect(postWrite.etag).not.toBe(first.etag);
    const changed = JSON.parse(postWrite.body) as { epics: { id: string; title: string }[] };
    expect(changed.epics.find((row) => row.id === 'PXF-1')?.title).toBe(changedTitle);
    if (opts.checkCounts) {
      const read = {
        db: fresh.runtime.db,
        actor: OWNER_ACTOR,
        now: fresh.clock.now().toISOString(),
      };
      const boot = fresh.runtime.services.views.bootstrap(read);
      const needs = fresh.runtime.services.views.needsYou(read, { scope: 'all' });
      expect(boot.counts.for_you).toBe(needsYouCount(needs) - needs.problems.length);
      expect(boot.counts.problems).toBe(needs.problems.length);
      expect(boot.counts.planning).toBe(needs.planning_queue.length);
      expect(boot.counts.runs).toEqual(needs.agent_counts);
      expect(ownerNeedsYouCount(needs)).toBe(needs.owner_actions?.length);
    }
    return { first: first.ms, next: next.ms, postWrite: postWrite.ms, statements };
  } finally {
    retitle.run(epic.title);
    await fresh.cleanup();
  }
}

/**
 * Make the Work read slower on purpose, to prove the check notices: by a fixed
 * delay, and by DOCKET_PERF_SLOWER=<factor> (1.3 is 30% slower) for a proof run.
 */
function slowWork(views: ViewsService, delayMs: number): void {
  const factor = Number(process.env.DOCKET_PERF_SLOWER ?? 1);
  if (factor === 1 && delayMs === 0) return;
  const work = views.work.bind(views);
  views.work = (...args) => {
    const started = performance.now();
    const result = work(...args);
    const extra = (performance.now() - started) * (factor - 1) + delayMs;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, extra);
    return result;
  };
}

beforeAll(async () => {
  const t0 = performance.now();
  machine = createCalibration();
  h = await startHarness({ log: () => {} });
  generate();
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v.value}`)
    .join('; ');
  csrf = ((await unlock.json()) as { csrf_token?: string }).csrf_token ?? '';
  console.log(
    `Generated in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${count('projects')} projects, ${count('items')} items, ${count('events')} events, ${count('links')} links`,
  );
}, 600_000);

afterAll(async () => {
  const fmt = (n: number) => n.toFixed(1).padStart(7);
  const lines = [
    '',
    `| Kind | Call | n | p50 ms | p95 ms | max ms |`,
    `|---|---|---|---|---|---|`,
    ...rows.map(
      (r) => `| ${r.kind} | ${r.name} | ${r.n} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.max)} |`,
    ),
  ];
  console.log(lines.join('\n'));
  // DOCKET_PERF_KEEP=<dir>: keep the data set, to time the screens in a browser against it.
  const keep = process.env.DOCKET_PERF_KEEP;
  if (keep && h) {
    settleCanonicalFixture();
    mkdirSync(keep, { recursive: true });
    sql().prepare('VACUUM INTO ?').run(join(keep, 'docket.db'));
    const paths = h.server.runtime.config.paths;
    cpSync(paths.docs, join(keep, 'docs'), { recursive: true });
    cpSync(paths.secrets, join(keep, 'secrets'), { recursive: true });
    console.log(`Kept the data set in ${keep}`);
  }
  machine?.close();
  await h?.close();
});

describe('scale (T143, SC-013): 20 projects, 5,000 items, 100,000 events', () => {
  it('has the data set', () => {
    expect(count('projects')).toBe(PROJECTS);
    expect(count('items')).toBe(ITEMS);
    expect(count('events')).toBe(EVENTS);
    const crossProjectEpicLinks = sql()
      .prepare(
        `SELECT count(*) AS n FROM links l
         JOIN items source ON source.id = l.from_id
         JOIN items target ON target.id = l.to_id
         WHERE l.type = 'blocks' AND source.project_key <> target.project_key
           AND source.type = 'Epic' AND target.type <> 'Epic'`,
      )
      .get() as { n: number };
    expect(crossProjectEpicLinks.n).toBeGreaterThan(0);
  });

  it('owner views answer in under 1 s: cold first and post-write Work reads stay under their limits', async () => {
    const reads: Record<string, { limit: number; samples: SpeedSample[] }> = {};
    const add = (name: string, limit: number, calibration: number, ms: number) =>
      (reads[name] ??= { limit, samples: [] }).samples.push({ calibration, ms });
    const judge = () =>
      Object.entries(reads).map(([name, read]) => judgeSpeed(name, read.samples, read.limit));
    const statements = new Set<number>();
    let rounds = 0;
    let verdicts: SpeedVerdict[] = [];
    // A read over its limit gets more samples before it counts as slow. They
    // can clear a busy moment on the machine, but not a slower Docket.
    while (
      rounds < COLD_ROUNDS ||
      (rounds < MAX_COLD_ROUNDS && verdicts.some((verdict) => !verdict.ok))
    ) {
      for (const layout of ['board', 'list'] as const) {
        const calibration = machine.pass();
        const cold = await coldWork(layout, { checkCounts: rounds === 0 });
        statements.add(cold.statements);
        add(`Work ${layout} first`, COLD_WORK_FIRST_MS, calibration, cold.first);
        add(`Work ${layout} post-write`, COLD_WORK_POST_WRITE_MS, calibration, cold.postWrite);
        add(`Work ${layout} next`, COLD_WORK_FIRST_MS, calibration, cold.next);
      }
      rounds++;
      verdicts = judge();
    }
    console.log(
      [
        `Work speed on ${cpus()[0]?.model ?? 'an unknown processor'}, ${rounds} fresh servers per layout`,
        ...verdicts.map((verdict) => verdict.line),
      ].join('\n'),
    );
    expect([...statements], 'every sample does the whole cold read').toHaveLength(1);
    expect(verdicts.filter((verdict) => !verdict.ok).map((verdict) => verdict.line)).toEqual([]);
  }, 600_000);

  it('owner views answer in under 1 s: the check fails when the Work read takes 1,000 ms longer', async () => {
    const calibration = machine.pass();
    const cold = await coldWork('board', { delayMs: 1_000 });
    const first = judgeSpeed(
      'Work board first + 1,000 ms',
      [{ calibration, ms: cold.first }],
      COLD_WORK_FIRST_MS,
    );
    const postWrite = judgeSpeed(
      'Work board post-write + 1,000 ms',
      [{ calibration, ms: cold.postWrite }],
      COLD_WORK_POST_WRITE_MS,
    );
    console.log([first.line, postWrite.line].join('\n'));
    expect([first.ok, postWrite.ok]).toEqual([false, false]);
  }, 600_000);

  const someEpic = () =>
    (
      sql()
        .prepare("SELECT id FROM items WHERE type = 'Epic' AND project_key = 'PXF' LIMIT 1")
        .get() as {
        id: string;
      }
    ).id;
  const someItem = () =>
    (
      sql()
        .prepare(
          "SELECT id FROM items WHERE type <> 'Epic' AND project_key = 'PXF' AND status = 'progress' LIMIT 1",
        )
        .get() as { id: string }
    ).id;

  it('owner views answer in under 1 s', async () => {
    const views: [string, string][] = [
      ['bootstrap', '/api/bootstrap'],
      ['Needs you (all)', '/api/needs-you?scope=all'],
      ['Work board (all)', '/api/work?scope=all'],
      ['Work list (all)', '/api/work?scope=all&layout=list'],
      ['Work map (all)', '/api/work?scope=all&layout=map'],
      ['Work timeline (all)', '/api/work?scope=all&layout=timeline'],
      ['Work board (one project)', '/api/work?scope=PXF'],
      ['Work map (one epic)', `/api/work?scope=all&layout=map&epic=${someEpic()}`],
      ['Burn-down (all)', '/api/burndown?scope=all'],
      ['Epic page', `/api/items/${someEpic()}`],
      ['Ticket page', `/api/items/${someItem()}`],
      ['Label page', '/api/labels/PXF/area-1'],
      ['Agents', '/api/agents'],
      ['Workspaces', '/api/workspaces'],
      ['Settings', '/api/settings'],
      ['Decisions (one project)', '/api/decisions?project=PXF'],
      ['Palette search', '/api/search?q=feature'],
    ];
    const verdicts: SpeedVerdict[] = [];
    for (const [name, path] of views) {
      await owner(path); // warm the statement cache once
      const calibration = machine.pass();
      const samples: number[] = [];
      for (let i = 0; i < 5; i++) {
        const r = await owner(path);
        expect(r.status, `${name} ${path}`).toBe(200);
        samples.push(r.ms);
      }
      const s = stats(samples);
      rows.push({ kind: 'owner', name, ...s });
      verdicts.push(
        judgeSpeed(
          name,
          samples.map((ms) => ({ calibration, ms })),
          OWNER_BUDGET_MS,
        ),
      );
    }
    console.log(verdicts.map((verdict) => verdict.line).join('\n'));
    expect(verdicts.filter((verdict) => !verdict.ok).map((verdict) => verdict.line)).toEqual([]);
  }, 600_000);

  it('Work complete and unchanged-refetch bytes', async () => {
    const COMPLETE_BUDGET_BYTES = 3_000_000;
    for (const layout of ['board', 'list'] as const) {
      const path = `${ORIGIN}/api/work?scope=all&quick=active&layout=${layout}`;
      const complete = await h.server.app.request(path, { headers: { cookie } });
      const body = await complete.arrayBuffer();
      console.log(`Work ${layout} complete: ${body.byteLength} bytes`);
      expect(complete.status).toBe(200);
      expect(body.byteLength, `${layout} complete response bytes`).toBeLessThan(
        COMPLETE_BUDGET_BYTES,
      );

      const etag = complete.headers.get('etag');
      expect(etag, `${layout} ETag`).toBeTruthy();
      const unchanged = await h.server.app.request(path, {
        headers: { cookie, 'if-none-match': etag! },
      });
      const unchangedBytes = (await unchanged.arrayBuffer()).byteLength;
      console.log(`Work ${layout} unchanged refetch: ${unchangedBytes} bytes`);
      expect(unchanged.status, `${layout} unchanged status`).toBe(304);
      expect(unchangedBytes, `${layout} unchanged response bytes`).toBe(0);
    }
  }, 600_000);

  it('owner views answer in under 1 s: cold Work Board/List on the reconciler-settled retained fixture', async () => {
    // The browser fixture is retained after the complete-response test.
    // Reconcile here, before agent and dispatch writes, so this guards the
    // same larger response that the first-layout browser gate reads.
    settleCanonicalFixture();
    // The generator's fixed clock is 2026-11-14. The retained browser fixture
    // is served at real time, which changes quiet-lead and owner-action rows.
    const readClock = new TestClock(new Date());
    for (const layout of ['board', 'list'] as const) {
      const fresh = createTestServer({
        dataDir: h.server.dataDir,
        clock: readClock,
        log: () => {},
      });
      try {
        const unlock = await fresh.request('/api/session/unlock', {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN },
          body: JSON.stringify({ key: fresh.runtime.secrets.ownerKey() }),
        });
        const freshCookie = Object.entries(parseSetCookies(unlock))
          .map(([name, value]) => `${name}=${value.value}`)
          .join('; ');
        const path = `/api/work?scope=all&level=epics&filter_target=epics&quick=active&layout=${layout}`;
        const calibration = machine.pass();
        const prepare = vi.spyOn(fresh.runtime.db.sqlite, 'prepare');
        const started = performance.now();
        const first = await fresh.request(path, { headers: { cookie: freshCookie } });
        const firstMs = performance.now() - started;
        expect(first.status).toBe(200);
        const body = await first.text();
        expect(Buffer.byteLength(body), 'settled Work response size').toBeGreaterThan(600_000);
        expect(JSON.parse(body).items).toEqual([]);
        const projectWork = vi.spyOn(fresh.runtime.services.views, 'work');
        const unchangedStarted = performance.now();
        const unchanged = await fresh.request(path, {
          headers: { cookie: freshCookie, 'if-none-match': first.headers.get('etag')! },
        });
        const unchangedMs = performance.now() - unchangedStarted;
        expect(unchanged.status).toBe(304);
        expect(await unchanged.text()).toBe('');
        expect(
          projectWork,
          'unchanged stream-gap revalidation rebuilds no Work',
        ).not.toHaveBeenCalled();
        projectWork.mockRestore();

        const epic = fresh.runtime.db.sqlite
          .prepare("SELECT title, version FROM items WHERE id = 'PXF-1'")
          .get() as { title: string; version: number };
        const changedTitle = `${epic.title} changed`;
        const write = await fresh.request('/api/items/PXF-1', {
          method: 'PATCH',
          headers: {
            cookie: freshCookie,
            'content-type': 'application/json',
            'x-docket-csrf': parseSetCookies(unlock).docket_csrf?.value ?? '',
            origin: ORIGIN,
          },
          body: JSON.stringify({ expected_version: epic.version, title: changedTitle }),
        });
        expect(write.status, await write.text()).toBe(200);
        const changedStarted = performance.now();
        const afterWrite = await fresh.request(path, {
          headers: { cookie: freshCookie, 'if-none-match': first.headers.get('etag')! },
        });
        const changedMs = performance.now() - changedStarted;
        expect(afterWrite.status).toBe(200);
        expect(afterWrite.headers.get('etag')).not.toBe(first.headers.get('etag'));
        const changed = (await afterWrite.json()) as { epics: { id: string; title: string }[] };
        expect(changed.epics.find((row) => row.id === 'PXF-1')?.title).toBe(changedTitle);
        console.log(
          `Work ${layout} settled first ${firstMs.toFixed(1)} ms, unchanged 304 ${unchangedMs.toFixed(1)} ms, post-write ${changedMs.toFixed(1)} ms, response ${Buffer.byteLength(body)} bytes`,
        );
        expect(unchangedMs, `${layout} unchanged ETag check`).toBeLessThan(100);
        // The hosted browser gate owns the tighter first-layout budget, which
        // includes bootstrap, API scheduling, transfer and React layout.
        const verdicts = [
          judgeSpeed(
            `Work ${layout} settled first`,
            [{ calibration, ms: firstMs }],
            OWNER_BUDGET_MS,
          ),
          judgeSpeed(
            `Work ${layout} settled post-write`,
            [{ calibration, ms: changedMs }],
            OWNER_BUDGET_MS,
          ),
        ];
        console.log(verdicts.map((verdict) => verdict.line).join('\n'));
        expect(verdicts.filter((verdict) => !verdict.ok).map((verdict) => verdict.line)).toEqual(
          [],
        );
        const allTicketSummaries = prepare.mock.calls.filter(
          ([query]) =>
            query.includes('FROM item_labels il JOIN labels l') &&
            (query.match(/\?/g)?.length ?? 0) > 1_000,
        );
        const scopedCrossLinkScans = prepare.mock.calls.filter(([query]) =>
          query.includes('FROM links l INDEXED BY links_from_to_type'),
        );
        prepare.mockRestore();
        expect(allTicketSummaries, `${layout} all-ticket summary query`).toHaveLength(0);
        expect(
          scopedCrossLinkScans.length,
          `${layout} repeated all-scope cross-link scan`,
        ).toBeLessThanOrEqual(2);
      } finally {
        await fresh.cleanup();
      }
    }
  }, 600_000);

  it('agent calls have a p95 under 500 ms', async () => {
    const ready = sql()
      .prepare(
        `SELECT i.id FROM items i WHERE i.status = 'ready' AND i.type <> 'Epic' AND i.project_key LIKE 'PX%'
           AND NOT EXISTS (SELECT 1 FROM links l WHERE l.to_id = i.id AND l.type = 'blocks')
         ORDER BY i.id LIMIT ?`,
      )
      .all(RUNS_PER_CALL) as { id: string }[];
    const item = someItem();
    const reads: [string, Record<string, unknown>][] = [
      ['whoami', {}],
      ['list_projects', {}],
      ['search_items', { project: 'PXF', filter: 'ready_to_start', limit: 5 }],
      ['search_items', { filter: 'ready_to_start', limit: 25 }],
      ['search_items', { text: 'feature part', limit: 25 }],
      ['get_item', { id: item, view: 'summary' }],
      ['get_item', { id: item }],
      ['get_context', { id: item }],
      ['dependency_subgraph', { id: someEpic(), depth: 3 }],
      ['get_changes', { limit: 50 }],
      ['recovery_report', {}],
    ];
    const slow: string[] = [];
    const time = async (name: string, args: Record<string, unknown>) => {
      const t0 = performance.now();
      const res = await h.call(name, args);
      const ms = performance.now() - t0;
      expect(
        res.isError,
        `${name} ${JSON.stringify(args)}: ${JSON.stringify(res.content)}`,
      ).toBeFalsy();
      return ms;
    };
    for (const [name, args] of reads) {
      await time(name, args);
      const samples: number[] = [];
      for (let i = 0; i < RUNS_PER_CALL; i++) samples.push(await time(name, args));
      const s = stats(samples);
      const label = `${name} ${JSON.stringify(args)}`;
      rows.push({ kind: 'agent', name: label, ...s });
      if (s.p95 >= AGENT_P95_MS) slow.push(`${label}: p95 ${s.p95.toFixed(0)} ms`);
    }

    // The write loop of US1, once per ready item: claim, plan, step, heartbeat, release.
    const writes: Record<string, number[]> = {
      claim_lead: [],
      set_plan: [],
      update_step: [],
      heartbeat: [],
      release_lead: [],
    };
    for (const { id } of ready) {
      const t0 = performance.now();
      const claim = await h.call('claim_lead', { id, agent_label: 'perf' });
      writes.claim_lead!.push(performance.now() - t0);
      expect(claim.isError, JSON.stringify(claim.content)).toBeFalsy();
      const runId = (claim.structuredContent as { run_id: string }).run_id;
      const t1 = performance.now();
      const plan = await h.call('set_plan', {
        id,
        run_id: runId,
        reason: 'Perf run',
        steps: [{ text: 'Write the test' }, { text: 'Make it pass' }],
      });
      writes.set_plan!.push(performance.now() - t1);
      expect(plan.isError, JSON.stringify(plan.content)).toBeFalsy();
      const stepId = (plan.structuredContent as { work: { id: string }[] }).work[0]!.id;
      writes.update_step!.push(
        await time('update_step', { id, run_id: runId, step_id: stepId, state: 'current' }),
      );
      writes.heartbeat!.push(await time('heartbeat', { run_id: runId, note: 'working' }));
      writes.release_lead!.push(await time('release_lead', { id, run_id: runId, reason: 'perf' }));
    }
    for (const [name, samples] of Object.entries(writes)) {
      const s = stats(samples);
      rows.push({ kind: 'agent', name, ...s });
      if (s.p95 >= AGENT_P95_MS) slow.push(`${name}: p95 ${s.p95.toFixed(0)} ms`);
    }
    expect(slow).toEqual([]);
  }, 600_000);
  it('plans one worker dispatch pass under 100 ms at this scale', () => {
    sql().prepare("UPDATE worker_settings SET started_by = 'docket'").run();
    sql()
      .prepare("UPDATE items SET status = 'ready' WHERE type != 'Epic' AND project_key LIKE 'PX%'")
      .run();
    const ready = sql().prepare("SELECT count(*) AS n FROM items WHERE status = 'ready'").get() as {
      n: number;
    };
    expect(ready.n).toBeGreaterThan(4_000);
    const { write, config } = h.server.runtime;
    const historyItems = sql()
      .prepare(
        "SELECT id,project_key FROM items WHERE type != 'Epic' AND status = 'ready' ORDER BY id LIMIT 1000",
      )
      .all() as { id: string; project_key: string }[];
    expect(historyItems).toHaveLength(1_000);
    const observed = h.server.clock.now().toISOString();
    const insertDispatch = sql().prepare(
      `INSERT INTO dispatches
       (id,project_key,item_id,role,state,reason,requested_by,created_at,updated_at,ended_at)
       VALUES (?, ?, ?, 'implementer', ?, 'perf history', 'docket', ?, ?, ?)`,
    );
    sql().transaction(() => {
      for (let item = 0; item < historyItems.length; item++) {
        const row = historyItems[item]!;
        for (let attempt = 0; attempt < 5; attempt++)
          insertDispatch.run(
            `dp_perf_${item}_${attempt}`,
            row.project_key,
            row.id,
            attempt === 4 && item % 2 === 0 ? 'lost' : 'ended',
            observed,
            observed,
            observed,
          );
      }
    })();
    expect(count('dispatches')).toBeGreaterThanOrEqual(5_000);
    expect(
      (
        sql().prepare("SELECT count(*) AS n FROM dispatches WHERE state = 'lost'").get() as {
          n: number;
        }
      ).n,
    ).toBe(500);
    runDispatcherPass(write, config); // warm the snapshot and create the one local row
    // DKT-443's 24-hour host replay window can retain about 2,880 rows per
    // worker. Four busy workers must not slow the supervision/dispatch pass.
    const nowIso = h.server.clock.now().toISOString();
    const expires = new Date(Date.parse(nowIso) + 24 * 60 * 60_000).toISOString();
    const insertReplay = sql().prepare(
      `INSERT INTO idempotency
       (id,key,client,request_hash,response,expires_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    );
    sql().transaction(() => {
      for (let worker = 0; worker < 4; worker++)
        for (let seq = 0; seq < 2_880; seq++)
          insertReplay.run(
            `idem_perf_${worker}_${seq}`,
            `host-${worker}-${seq}`,
            'system',
            'fixture',
            '{}',
            expires,
            nowIso,
            nowIso,
          );
    })();
    expect(count('idempotency')).toBeGreaterThanOrEqual(11_520);
    const started = performance.now();
    runDispatcherPass(write, config);
    expect(performance.now() - started).toBeLessThan(100);
  });
});
