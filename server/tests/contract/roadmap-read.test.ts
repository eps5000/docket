/**
 * DKT-301 (DKT-292 S2; FR-004, FR-005; BUILD_SPEC §5.65, §7): the bounded
 * ranked/candidate read and the one deterministic next-to-start selector, over
 * the real UI API in local trust.
 *
 * The functional fixture is the frozen `dkt-301-s2-frozen-v1` document, carried
 * here byte for byte and checked by SHA-256. Its prose facts are built as real
 * Docket state (see `build`); nothing here is an analogous fixture.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR, type WritePath } from '../../src/domain/write.js';
import { manualStatusMove } from '../../src/domain/workflow/transitions.js';
import { insertProject } from '../helpers.js';
import {
  ORIGIN,
  createTestServer,
  parseSetCookies,
  type TestServer,
} from '../integration/harness.js';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** `pilot-s2-fixture.json`, SHA-256 6576cf29…e9a5, verbatim. */
const FIXTURE_TEXT: string =
  '{\n  "id": "dkt-301-s2-frozen-v1",\n  "base_sha": "dac77bc4bae7e068217fa695aa9926197383189d",\n  "ranked": [\n    {\n      "id": "DKT-1",\n      "rank": 1,\n      "fact": "paused",\n      "eligible": false\n    },\n    {\n      "id": "GF-1",\n      "rank": 2,\n      "fact": "unresolved epic blocker",\n      "eligible": false\n    },\n    {\n      "id": "DKT-2",\n      "rank": 3,\n      "fact": "owner waiting",\n      "eligible": false\n    },\n    {\n      "id": "GF-2",\n      "rank": 4,\n      "fact": "producer already active",\n      "eligible": false\n    },\n    {\n      "id": "DKT-3",\n      "rank": 5,\n      "fact": "Planning; producer next; no blocker or hold",\n      "eligible": true\n    },\n    {\n      "id": "GF-3",\n      "rank": 6,\n      "fact": "Planning; producer next; no blocker or hold",\n      "eligible": true\n    }\n  ],\n  "candidates": [\n    {\n      "id": "GF-4",\n      "status": "inbox",\n      "rank": null\n    }\n  ],\n  "expected_next_global": {\n    "id": "DKT-3",\n    "rank": 5,\n    "reason": "needs a producer"\n  },\n  "expected_next_GF": {\n    "id": "GF-3",\n    "rank": 6,\n    "reason": "needs a producer"\n  },\n  "variants": [\n    "Remove DKT-3 eligibility by adding a producer; global next becomes GF-3.",\n    "Remove GF-3 eligibility by adding an owner wait; next is explicit none.",\n    "Reorder GF-3 before DKT-3; global next becomes GF-3 and both views invalidate their prior known token.",\n    "Close or archive a ranked epic; it disappears without project-local renumbering.",\n    "Resolve GF-1 blocker and remove pause on DKT-1 separately; the earliest currently eligible global rank wins."\n  ],\n  "pagination": "Two independent cursors, ranked and candidates; limits 1 and 2; global ranks preserved under project filter; invalid/stale cursor refused or reset explicitly, never silently duplicated.",\n  "read_cost": "20 projects; 5,000 items; 100,000 events; independently measure indexed DB page, API response, existing Needs You and Overview render, and digest/token counts; each below its recorded 1-second envelope with no per-epic event scan."\n}\n';
const FIXTURE_SHA256 = '6576cf298e2eaef8f7341199f08eeec037657457d2050ec0a9f1e3671d88e9a5';
const F = JSON.parse(FIXTURE_TEXT) as {
  id: string;
  ranked: { id: string; rank: number; fact: string; eligible: boolean }[];
  candidates: { id: string; status: string; rank: null }[];
  expected_next_global: { id: string; rank: number; reason: string };
  expected_next_GF: { id: string; rank: number; reason: string };
};

let s: TestServer;
const sql = () => s.runtime.db.sqlite;
const NOW = '2026-12-08T00:00:00.000Z';

interface EpicOpts {
  status?: string;
  planningRequest?: boolean;
  producer?: string;
  pin?: boolean;
  archived?: boolean;
}

function createEpic(write: WritePath, id: string, opts: EpicOpts = {}) {
  const status = opts.status ?? 'planning';
  write.run({ actor: OWNER_ACTOR, operation: 'fixture.import', args: { id, status } }, (w) => {
    const inverse = w.insert('items', {
      id,
      project_key: id.split('-')[0],
      type: 'Epic',
      title: `Epic ${id}`,
      description_md: '',
      outcome_md: '',
      status,
      priority: 2,
      imported: true,
      version: 1,
      ...(opts.planningRequest ? { type_info: { planning_request: { at: NOW } } } : {}),
      ...(opts.producer ? { producer: opts.producer, producer_at: NOW } : {}),
      ...(opts.pin ? { status_pin: status, status_pin_at: NOW, status_pin_by: 'owner' } : {}),
      ...(opts.archived ? { archived_at: NOW } : {}),
    });
    w.event({
      type: 'item.created',
      item_id: id,
      project_key: id.split('-')[0],
      summary: `${id} imported`,
      inverse: [inverse],
    });
  });
}

function move(id: string, status: string) {
  s.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'fixture.move', args: { id, status } },
    (w) => {
      const inverse = manualStatusMove(w, id, status);
      w.event({
        type: 'item.status_changed',
        item_id: id,
        project_key: id.split('-')[0],
        summary: `${id} moved to ${status}`,
        inverse: [inverse],
      });
    },
  );
}

const blocks = (from: string, to: string) =>
  sql()
    .prepare(
      `INSERT INTO links (id, from_id, to_id, type, satisfied_when, created_by, version, created_at, updated_at)
       VALUES (?, ?, ?, 'blocks', 'done', 'owner', 1, ?, ?)`,
    )
    .run(`lnk_${from}_${to}`, from, to, NOW, NOW);

function ticket(id: string, epic: string) {
  s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'fixture.ticket', args: { id } }, (w) => {
    const inverse = w.insert('items', {
      id,
      project_key: id.split('-')[0],
      epic_id: epic,
      type: 'Implementation',
      title: `Ticket ${id}`,
      description_md: '',
      outcome_md: '',
      status: 'ready',
      priority: 2,
      imported: true,
      version: 1,
    });
    w.event({
      type: 'item.created',
      item_id: id,
      project_key: id.split('-')[0],
      summary: `${id} imported`,
      inverse: [inverse],
    });
  });
}
const ownerQuestion = (id: string) =>
  sql()
    .prepare(
      `INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at)
       VALUES (?, ?, 'Which way?', 'agent', ?, ?)`,
    )
    .run(`q_${id}`, id, NOW, NOW);

/**
 * The frozen fixture, as state. Ranks follow creation order (the lifecycle
 * appends): DKT-1, GF-1, DKT-2, GF-2, DKT-3, GF-3. Every ranked epic has a
 * planning request, so each is "planning, producer next" until its fact applies:
 * - DKT-1 paused: the owner pinned its status (a project pause would also pause
 *   DKT-3, which the fixture keeps eligible);
 * - GF-1 unresolved epic blocker: GF-2 blocks it;
 * - DKT-2 owner waiting: an open question;
 * - GF-2 producer already active: a recorded producer;
 * - GF-4: an Inbox candidate with no rank.
 */
function build() {
  insertProject(s.runtime.db, 'DKT');
  insertProject(s.runtime.db, 'GF');
  const w = s.runtime.write;
  createEpic(w, 'DKT-1', { planningRequest: true, pin: true });
  createEpic(w, 'GF-1', { planningRequest: true });
  createEpic(w, 'DKT-2', { planningRequest: true });
  createEpic(w, 'GF-2', { planningRequest: true, producer: 'gf-producer' });
  createEpic(w, 'DKT-3', { planningRequest: true });
  createEpic(w, 'GF-3', { planningRequest: true });
  createEpic(w, 'GF-4', { status: 'inbox' });
  blocks('GF-2', 'GF-1');
  ownerQuestion('DKT-2');
}

beforeEach(() => {
  s = createTestServer({ log: () => {} });
  build();
});
afterEach(() => s.cleanup());

async function get(query = '') {
  const res = await s.request(`/api/roadmap${query}`);
  return { status: res.status, body: (await res.json()) as J };
}
async function ok(query = '') {
  const res = await get(query);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

async function browserHeaders(): Promise<Record<string, string>> {
  const boot = await s.request('/api/bootstrap');
  const csrf = parseSetCookies(boot).docket_csrf!.value;
  return {
    'content-type': 'application/json',
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    cookie: `docket_csrf=${csrf}`,
    'x-docket-csrf': csrf,
  };
}
async function reorder(epic: string, before: string) {
  const rev = (await ok()).revision;
  const res = await s.request('/api/roadmap/reorder', {
    method: 'POST',
    headers: await browserHeaders(),
    body: JSON.stringify({ expected_revision: rev, epic_id: epic, before_id: before }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

describe('the frozen fixture', () => {
  it('is carried byte for byte', () => {
    expect(createHash('sha256').update(FIXTURE_TEXT, 'utf8').digest('hex')).toBe(FIXTURE_SHA256);
    expect(F.id).toBe('dkt-301-s2-frozen-v1');
  });
});

describe('global ranked read (FR-004)', () => {
  it('shows a derived wait beside a direct wait, with its ticket pair', async () => {
    ticket('GF-10', 'GF-2');
    ticket('GF-11', 'GF-1');
    blocks('GF-10', 'GF-11');
    const body = await ok();
    const row = body.ranked.rows.find((entry: J) => entry.id === 'GF-1');
    expect(row.blockers).toMatchObject({
      total: 1,
      items: [expect.objectContaining({ id: 'GF-2', satisfied_when: 'done' })],
    });
    expect(row.blockers.items[0]).not.toHaveProperty('derived');
    expect(row.derived_blockers).toEqual({
      total: 1,
      items: [
        expect.objectContaining({
          id: 'GF-2',
          ticket_pairs: [
            { from: 'GF-10', to: 'GF-11', link_id: 'lnk_GF-10_GF-11', cleared: false },
          ],
        }),
      ],
    });
  });
  it('returns the six ranked epics in global order with state, blockers, progress and unknowns', async () => {
    const body = await ok();
    expect(body.project).toBe('all');
    expect(ids(body.ranked.rows)).toEqual(F.ranked.map((r) => r.id));
    expect(body.ranked.rows.map((r: J) => r.rank)).toEqual(F.ranked.map((r) => r.rank));
    expect(body.ranked).toMatchObject({ total: 6, next_cursor: null });
    const row = (id: string) => body.ranked.rows.find((r: J) => r.id === id);
    // Authoritative workflow state (the engine's, not a second algorithm).
    expect(row('DKT-3').workflow_state).toMatchObject({
      phase: 'planning',
      substatus: 'requested',
      next_owner: 'producer',
    });
    expect(row('DKT-3')).toMatchObject({
      project: 'DKT',
      status: 'planning',
      paused: false,
      held: false,
      unknown: [],
      producer: { state: 'none' },
      blockers: { total: 0, items: [] },
      progress: { done: 0, total: 0, active: 0, queued: 0, blocked: 0 },
    });
    // The facts of the other five.
    expect(row('DKT-1')).toMatchObject({ held: true });
    expect(row('GF-1').blockers).toMatchObject({
      total: 1,
      items: [{ id: 'GF-2', status: 'planning', satisfied_when: 'done' }],
    });
    expect(row('GF-2').producer).toEqual({ state: 'recorded', label: 'gf-producer' });
  });

  it('shows an owner status pin as paused, with the project pause and the hold (review X1)', async () => {
    const paused = await ok();
    const row = (body: J, id: string) => body.ranked.rows.find((r: J) => r.id === id);
    // DKT-1 is the frozen "paused" epic: the owner pinned its status. The row says what the
    // selector used, so a reader never sees `paused: false` beside a skipped epic.
    expect(row(paused, 'DKT-1')).toMatchObject({ paused: true, held: true });
    for (const id of ['GF-1', 'DKT-2', 'GF-2', 'DKT-3', 'GF-3'])
      expect(row(paused, id), id).toMatchObject({ paused: false, held: false });
    sql()
      .prepare(
        'UPDATE items SET status_pin = NULL, status_pin_at = NULL, status_pin_by = NULL WHERE id = ?',
      )
      .run('DKT-1');
    expect(row(await ok(), 'DKT-1')).toMatchObject({ paused: false, held: false });
  });

  it('lists the one unranked Inbox candidate with no rank and a null cursor', async () => {
    const body = await ok();
    expect(body.candidates).toEqual({
      total: 1,
      rows: F.candidates.map((c) => ({
        id: c.id,
        project: 'GF',
        title: 'Epic GF-4',
        status: c.status,
        rank: null,
        headline: {
          verdict: 'not_started',
          verdict_word: 'Not started',
          text: 'This is only an idea so far.',
        },
      })),
      next_cursor: null,
    });
  });

  it('suggests the earliest eligible ranked epic that needs a producer', async () => {
    expect((await ok()).next_to_start).toEqual(F.expected_next_global);
  });

  it('keeps global ranks under a project filter and picks within the filtered order', async () => {
    const gf = await ok('?project=GF');
    expect(gf.project).toBe('GF');
    expect(ids(gf.ranked.rows)).toEqual(['GF-1', 'GF-2', 'GF-3']);
    expect(gf.ranked.rows.map((r: J) => r.rank)).toEqual([2, 4, 6]);
    expect(gf.ranked.total).toBe(3);
    expect(ids(gf.candidates.rows)).toEqual(['GF-4']);
    expect(gf.next_to_start).toEqual(F.expected_next_GF);
    const dkt = await ok('?project=DKT');
    expect(dkt.ranked.rows.map((r: J) => r.rank)).toEqual([1, 3, 5]);
    expect(dkt.candidates).toMatchObject({ total: 0, rows: [] });
    expect(dkt.next_to_start).toEqual(F.expected_next_global);
  });

  it('says not_found for a project that does not exist, never an empty roadmap (review X3)', async () => {
    const res = await get('?project=ZZ');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
    // An existing project with nothing ranked is still an explicit, empty 200.
    insertProject(s.runtime.db, 'ZZ');
    const empty = await ok('?project=ZZ');
    expect(empty.ranked).toMatchObject({ total: 0, rows: [] });
    expect(empty.next_to_start).toBeNull();
  });

  it('is a plain read: no write, no event, no revision change', async () => {
    const events = () => (sql().prepare('SELECT count(*) AS n FROM events').get() as J).n;
    const before = { events: events(), revision: (await ok()).revision };
    await ok('?limit=1');
    expect({ events: events(), revision: (await ok()).revision }).toEqual(before);
  });
});

describe('selector eligibility (frozen variants)', () => {
  it('v1: a producer on DKT-3 hands the global suggestion to GF-3', async () => {
    sql()
      .prepare("UPDATE items SET producer = 'dkt-producer', producer_at = ? WHERE id = ?")
      .run(NOW, 'DKT-3');
    expect((await ok()).next_to_start).toEqual({ id: 'GF-3', rank: 6, reason: 'needs a producer' });
  });

  it('v2: an owner wait on GF-3 leaves GF with an explicit none, and none globally after v1', async () => {
    ownerQuestion('GF-3');
    expect((await ok('?project=GF')).next_to_start).toBeNull();
    expect((await ok()).next_to_start).toEqual(F.expected_next_global);
    sql()
      .prepare("UPDATE items SET producer = 'dkt-producer', producer_at = ? WHERE id = ?")
      .run(NOW, 'DKT-3');
    expect((await ok()).next_to_start).toBeNull();
  });

  it('v3: reordering GF-3 before DKT-3 makes it the suggestion and invalidates both cursors', async () => {
    const dkt = await ok('?limit=1');
    const stale = dkt.ranked.next_cursor as string;
    expect(stale).toBeTruthy();
    await reorder('GF-3', 'DKT-3');
    const body = await ok();
    expect(ids(body.ranked.rows)).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2', 'GF-3', 'DKT-3']);
    expect(body.next_to_start).toEqual({ id: 'GF-3', rank: 5, reason: 'needs a producer' });
    const refused = await get(`?cursor=${encodeURIComponent(stale)}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({
      code: 'conflict',
      current: { revision: body.revision },
    });
    // The candidates cursor names the revision too.
    const cands = await ok('?candidate_limit=1');
    expect(cands.candidates.next_cursor).toBeNull();
  });

  it('v4: closing or archiving a ranked epic removes it without renumbering by project', async () => {
    move('DKT-3', 'canceled');
    const body = await ok();
    expect(ids(body.ranked.rows)).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2', 'GF-3']);
    expect(body.ranked.rows.map((r: J) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(body.next_to_start).toEqual({ id: 'GF-3', rank: 5, reason: 'needs a producer' });
    // An archived epic is never suggested, even if it still held a rank.
    sql().prepare('UPDATE items SET archived_at = ? WHERE id = ?').run(NOW, 'GF-3');
    expect((await ok()).next_to_start).toBeNull();
  });

  it('v5: resolving the GF-1 blocker and lifting the DKT-1 hold are separate; the earliest eligible rank wins', async () => {
    move('GF-2', 'done');
    const unblocked = await ok();
    expect(unblocked.ranked.rows.find((r: J) => r.id === 'GF-1').blockers.total).toBe(0);
    // GF-1 is now eligible (rank 2) but DKT-1 (rank 1) is still held.
    expect(unblocked.next_to_start).toMatchObject({ id: 'GF-1', rank: 2 });
    sql()
      .prepare(
        'UPDATE items SET status_pin = NULL, status_pin_at = NULL, status_pin_by = NULL WHERE id = ?',
      )
      .run('DKT-1');
    expect((await ok()).next_to_start).toMatchObject({ id: 'DKT-1', rank: 1 });
  });

  it('skips an epic with an open lead run and names that lead as its producer', async () => {
    const lead = (id: string, state: string) =>
      sql()
        .prepare(
          `INSERT INTO runs (id, item_id, client, label, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at)
           VALUES (?, 'DKT-3', 'codex', 'dkt-3-lead', 1, ?, ?, 'report', ?, ?)`,
        )
        .run(id, state, NOW, NOW, NOW);
    expect((await ok()).next_to_start).toEqual(F.expected_next_global);
    lead('run_lead_open', 'open');
    const body = await ok();
    expect(body.ranked.rows.find((r: J) => r.id === 'DKT-3').producer).toEqual({
      state: 'epic_lead',
      label: 'dkt-3-lead',
    });
    expect(body.next_to_start).toEqual({ id: 'GF-3', rank: 6, reason: 'needs a producer' });
  });

  it('skips every epic of a paused project (decision 53)', async () => {
    s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      s.runtime.services.projects.pause(w, { key: 'DKT', reason: 'Waiting on an answer' }),
    );
    const body = await ok();
    expect(body.ranked.rows.filter((r: J) => r.project === 'DKT').every((r: J) => r.paused)).toBe(
      true,
    );
    expect(body.next_to_start).toEqual(F.expected_next_GF);
  });
});

describe('independent bounded cursors (FR-004)', () => {
  it('pages ranked rows by 1 and candidates by 2 with no duplicates, then ends', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const body: J = await ok(`?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(body.ranked.rows.length).toBeLessThanOrEqual(1);
      seen.push(...ids(body.ranked.rows));
      cursor = body.ranked.next_cursor;
      // The candidates list is untouched by the ranked cursor.
      expect(ids(body.candidates.rows)).toEqual(['GF-4']);
      if (!cursor) break;
    }
    expect(seen).toEqual(F.ranked.map((r) => r.id));
  });

  it('pages the candidates on their own cursor while the ranked page stays put', async () => {
    createEpic(s.runtime.write, 'GF-5', { status: 'inbox' });
    createEpic(s.runtime.write, 'DKT-4', { status: 'inbox' });
    const first = await ok('?limit=2&candidate_limit=2');
    expect(first.candidates).toMatchObject({ total: 3 });
    expect(first.candidates.rows).toHaveLength(2);
    expect(first.candidates.next_cursor).toBeTruthy();
    const second = await ok(
      `?limit=2&candidate_limit=2&candidate_cursor=${encodeURIComponent(first.candidates.next_cursor)}`,
    );
    expect(second.candidates.rows).toHaveLength(1);
    expect(second.candidates.next_cursor).toBeNull();
    expect(ids(second.ranked.rows)).toEqual(ids(first.ranked.rows));
    expect([...ids(first.candidates.rows), ...ids(second.candidates.rows)].sort()).toEqual([
      'DKT-4',
      'GF-4',
      'GF-5',
    ]);
  });

  it('refuses a malformed cursor and never resets silently', async () => {
    for (const q of ['?cursor=nonsense', '?candidate_cursor=nonsense', '?cursor=r1.x']) {
      const res = await get(q);
      expect(res.status, q).toBe(400);
      expect(res.body.error.code).toBe('validation');
    }
    const first = await ok('?candidate_limit=1');
    // A ranked cursor is not a candidates cursor.
    const ranked = (await ok('?limit=1')).ranked.next_cursor;
    expect((await get(`?candidate_cursor=${encodeURIComponent(ranked)}`)).status).toBe(400);
    expect(first.revision).toBeGreaterThan(0);
  });

  it('refuses a stale candidates cursor after the order moves', async () => {
    createEpic(s.runtime.write, 'GF-5', { status: 'inbox' });
    const first = await ok('?candidate_limit=1');
    await reorder('GF-3', 'DKT-3');
    const stale = await get(
      `?candidate_cursor=${encodeURIComponent(first.candidates.next_cursor)}`,
    );
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('conflict');
  });

  it('refuses a ranked cursor reused under another project filter, both ways (review X2)', async () => {
    const q = (project: string, cursor: string) =>
      `?${project ? `project=${project}&` : ''}limit=1&cursor=${encodeURIComponent(cursor)}`;
    const global = (await ok('?limit=1')).ranked.next_cursor as string;
    const gf = (await ok('?project=GF&limit=1')).ranked.next_cursor as string;
    const dkt = (await ok('?project=DKT&limit=1')).ranked.next_cursor as string;
    for (const [project, cursor] of [
      ['GF', global],
      ['DKT', global],
      ['', gf],
      ['DKT', gf],
      ['GF', dkt],
    ] as const) {
      const res = await get(q(project, cursor));
      expect(res.status, `${project || 'all'}`).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'validation', details: { field: 'cursor' } });
    }
    // The same filter still resumes, keeping global ranks.
    const next = await ok(q('GF', gf));
    expect(ids(next.ranked.rows)).toEqual(['GF-2']);
    expect(next.ranked.rows.map((r: J) => r.rank)).toEqual([4]);
  });

  it('refuses a candidates cursor reused under another project filter, both ways (review X2)', async () => {
    createEpic(s.runtime.write, 'GF-5', { status: 'inbox' });
    createEpic(s.runtime.write, 'DKT-4', { status: 'inbox' });
    createEpic(s.runtime.write, 'DKT-5', { status: 'inbox' });
    const q = (project: string, cursor: string) =>
      `?${project ? `project=${project}&` : ''}candidate_limit=1&candidate_cursor=${encodeURIComponent(cursor)}`;
    const global = (await ok('?candidate_limit=1')).candidates.next_cursor as string;
    const gf = (await ok('?project=GF&candidate_limit=1')).candidates.next_cursor as string;
    const dkt = (await ok('?project=DKT&candidate_limit=1')).candidates.next_cursor as string;
    for (const [project, cursor] of [
      ['GF', global],
      ['DKT', global],
      ['', gf],
      ['DKT', gf],
      ['GF', dkt],
    ] as const) {
      const res = await get(q(project, cursor));
      expect(res.status, `${project || 'all'}`).toBe(400);
      expect(res.body.error).toMatchObject({
        code: 'validation',
        details: { field: 'candidate_cursor' },
      });
    }
    // The same filter still resumes.
    const next = await ok(q('DKT', dkt));
    expect(ids(next.candidates.rows)).toEqual(['DKT-5']);
  });

  it('is read-only for rank: query parameters cannot set order', async () => {
    expect((await get('?rank=1')).status).toBe(400);
    expect((await get('?expected_revision=1')).status).toBe(400);
  });
});
