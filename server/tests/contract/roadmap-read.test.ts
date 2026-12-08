/**
 * DKT-301 (DKT-292 S2; FR-004, FR-005; BUILD_SPEC §5.65): the roadmap read and
 * the one "next to start" selector, on the frozen DKT/GF fixture
 * `dkt-301-s2-frozen-v1`, kept byte for byte below and checked by SHA-256.
 *
 * Construction, through the real paths wherever one exists:
 * - projects DKT and GF; seven epics imported as Inbox in the fixture's rank
 *   order, then the owner's Start planning on each ranked one, which commits
 *   it at the end of the global order (DKT-1 … GF-3 are ranks 1–6); GF-4
 *   stays an Inbox candidate;
 * - DKT-1 "paused": the owner's status pin on the epic (the fixture ruling);
 * - GF-1 "unresolved epic blocker": an open `blocks` link from GF-4;
 * - DKT-2 "owner waiting": an open owner question on the epic;
 * - GF-2 "producer already active": a producer's lead claim on the epic;
 * - DKT-3 and GF-3: planning requested, no lead, blocker, pin or question.
 *
 * The variants each start from that fixture and change one fact.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { insertProject } from '../helpers.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** pilot-s2-fixture.json, byte for byte. */
const FIXTURE_JSON = `{
  "id": "dkt-301-s2-frozen-v1",
  "base_sha": "dac77bc4bae7e068217fa695aa9926197383189d",
  "ranked": [
    {
      "id": "DKT-1",
      "rank": 1,
      "fact": "paused",
      "eligible": false
    },
    {
      "id": "GF-1",
      "rank": 2,
      "fact": "unresolved epic blocker",
      "eligible": false
    },
    {
      "id": "DKT-2",
      "rank": 3,
      "fact": "owner waiting",
      "eligible": false
    },
    {
      "id": "GF-2",
      "rank": 4,
      "fact": "producer already active",
      "eligible": false
    },
    {
      "id": "DKT-3",
      "rank": 5,
      "fact": "Planning; producer next; no blocker or hold",
      "eligible": true
    },
    {
      "id": "GF-3",
      "rank": 6,
      "fact": "Planning; producer next; no blocker or hold",
      "eligible": true
    }
  ],
  "candidates": [
    {
      "id": "GF-4",
      "status": "inbox",
      "rank": null
    }
  ],
  "expected_next_global": {
    "id": "DKT-3",
    "rank": 5,
    "reason": "needs a producer"
  },
  "expected_next_GF": {
    "id": "GF-3",
    "rank": 6,
    "reason": "needs a producer"
  },
  "variants": [
    "Remove DKT-3 eligibility by adding a producer; global next becomes GF-3.",
    "Remove GF-3 eligibility by adding an owner wait; next is explicit none.",
    "Reorder GF-3 before DKT-3; global next becomes GF-3 and both views invalidate their prior known token.",
    "Close or archive a ranked epic; it disappears without project-local renumbering.",
    "Resolve GF-1 blocker and remove pause on DKT-1 separately; the earliest currently eligible global rank wins."
  ],
  "pagination": "Two independent cursors, ranked and candidates; limits 1 and 2; global ranks preserved under project filter; invalid/stale cursor refused or reset explicitly, never silently duplicated.",
  "read_cost": "20 projects; 5,000 items; 100,000 events; independently measure indexed DB page, API response, existing Needs You and Overview render, and digest/token counts; each below its recorded 1-second envelope with no per-epic event scan."
}
`;
const FIXTURE_SHA256 = '6576cf298e2eaef8f7341199f08eeec037657457d2050ec0a9f1e3671d88e9a5';
const FIXTURE = JSON.parse(FIXTURE_JSON) as {
  id: string;
  ranked: { id: string; rank: number; fact: string; eligible: boolean }[];
  candidates: { id: string; status: string; rank: null }[];
  expected_next_global: { id: string; rank: number; reason: string };
  expected_next_GF: { id: string; rank: number; reason: string };
};

/** The fixture's fact, as the read's `skip`. */
const SKIP_OF: Record<string, string | null> = {
  paused: 'paused',
  'unresolved epic blocker': 'blocked',
  'owner waiting': 'owner_waiting',
  'producer already active': 'producer_active',
  'Planning; producer next; no blocker or hold': null,
};

let h: ContractHarness;
let gf1Blocker: string;
const sql = () => h.server.runtime.db.sqlite;

async function browserHeaders(): Promise<Record<string, string>> {
  const boot = await h.server.request('/api/bootstrap');
  const csrf = parseSetCookies(boot).docket_csrf!.value;
  return {
    'content-type': 'application/json',
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    cookie: `docket_csrf=${csrf}`,
    'x-docket-csrf': csrf,
  };
}

async function owner(method: string, path: string, body: J = {}): Promise<J> {
  const res = await h.server.request(path, {
    method,
    headers: await browserHeaders(),
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as J;
  expect(res.status, `${method} ${path}: ${JSON.stringify(json)}`).toBe(200);
  return json;
}

const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const revision = () =>
  (
    sql().prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
      revision: number;
    }
  ).revision;

function importEpic(id: string, type = 'Epic', epic?: string, status = 'inbox') {
  h.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'fixture.import', args: { id } },
    (w) => {
      const inverse = w.insert('items', {
        id,
        project_key: id.split('-')[0],
        type,
        title: `${id} title`,
        description_md: '',
        outcome_md: '',
        status,
        priority: 2,
        imported: true,
        version: 1,
        ...(epic ? { epic_id: epic } : {}),
      });
      w.event({
        type: 'item.created',
        item_id: id,
        project_key: id.split('-')[0],
        summary: `${id} imported`,
        inverse: [inverse],
      });
    },
  );
}

/** The columns the owner's status override writes (BUILD_SPEC §5.65 pin). */
function pin(id: string) {
  h.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'fixture.pin', args: { id } },
    (w) => {
      const inverse = w.update('items', id, {
        status_pin: 'planning',
        status_pin_at: w.now,
        status_pin_by: 'owner',
      });
      w.event({
        type: 'item.updated',
        item_id: id,
        project_key: id.split('-')[0],
        summary: `${id} status pinned`,
        inverse: [inverse],
      });
    },
  );
}

function question(id: string, n = 1) {
  const now = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      'INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`q_fixture_${id}_${n}`, id, 'Which scope first?', 'producer', now, now);
}

/** An open `blocks` link through link_items; returns its ID. */
async function blocks(from: string, to: string): Promise<string> {
  const out = expectOk(await h.call('link_items', { from, to, type: 'blocks' })).structured;
  return out.link_id as string;
}

async function claim(id: string, label: string): Promise<string> {
  const out = expectOk(await h.call('claim_lead', { id, agent_label: label })).structured;
  return out.run_id as string;
}

beforeEach(async () => {
  h = await startHarness({ seed: false });
  insertProject(h.server.runtime.db, 'DKT');
  insertProject(h.server.runtime.db, 'GF');
  expect(createHash('sha256').update(FIXTURE_JSON).digest('hex')).toBe(FIXTURE_SHA256);
  for (const e of FIXTURE.ranked) importEpic(e.id);
  for (const c of FIXTURE.candidates) importEpic(c.id);
  // The owner's Start planning, in rank order: each commits at the end.
  for (const e of FIXTURE.ranked) {
    await owner('POST', `/api/items/${e.id}/planning-request`, { expected_version: version(e.id) });
  }
  pin('DKT-1');
  gf1Blocker = await blocks('GF-4', 'GF-1');
  question('DKT-2');
  await claim('GF-2', 'gf-2-producer');
});
afterEach(() => h.close());

async function roadmap(query = ''): Promise<{ status: number; body: J }> {
  const res = await h.server.request(`/api/roadmap${query}`);
  return { status: res.status, body: (await res.json()) as J };
}
const page = async (query = '') => {
  const res = await roadmap(query);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const digest = async (project: string) =>
  expectOk(await h.call('get_digest', { project })).structured as J;
const needsYou = async (scope: string) =>
  (await (await h.server.request(`/api/needs-you?scope=${scope}`)).json()) as J;

/** The three surfaces answer one suggestion (or one explicit none) for each scope. */
async function agree(expected: { DKT: J | null; GF: J | null; all: J | null }) {
  for (const scope of ['DKT', 'GF', 'all'] as const) {
    const want = expected[scope];
    expect((await page(`?project=${scope}`)).next_to_start, `roadmap ${scope}`).toEqual(want);
    expect((await needsYou(scope)).next_to_start, `needs you ${scope}`).toEqual(want);
    if (scope !== 'all')
      expect((await digest(scope)).next_to_start, `digest ${scope}`).toEqual(want);
  }
}
const next = (id: string, rank: number) => ({ id, rank, reason: 'needs a producer' });

describe('the frozen fixture (FR-004)', () => {
  it('pages the global order with each row’s true state, blockers, progress and skip', async () => {
    const body = await page();
    expect(body.project).toBe('all');
    expect(body.revision).toBe(revision());
    expect(body.ranked.total).toBe(FIXTURE.ranked.length);
    expect(body.ranked.next_cursor).toBeNull();
    expect(body.ranked.rows.map((r: J) => [r.id, r.rank])).toEqual(
      FIXTURE.ranked.map((e) => [e.id, e.rank]),
    );
    for (const e of FIXTURE.ranked) {
      const row = body.ranked.rows.find((r: J) => r.id === e.id);
      expect(row.skip, `${e.id}: ${e.fact}`).toBe(SKIP_OF[e.fact]);
      expect(row.skip === null).toBe(e.eligible);
      expect(row.unknown).toEqual([]);
      expect(row.status).toBe('planning');
    }
    const byId = new Map<string, J>(body.ranked.rows.map((r: J) => [r.id, r]));
    expect(byId.get('DKT-1')).toMatchObject({ paused: true, owner_waiting: false });
    expect(byId.get('GF-1')!.blockers).toEqual({
      total: 1,
      rows: [{ id: 'GF-4', title: 'GF-4 title', status: 'inbox', satisfied_when: 'done' }],
    });
    expect(byId.get('DKT-2')).toMatchObject({ owner_waiting: true, paused: false });
    expect(byId.get('GF-2')!.producer).toEqual({ state: 'active', label: 'gf-2-producer' });
    // The engine's own state: planning requested, the producer acts next.
    expect(byId.get('DKT-3')!.workflow_state).toMatchObject({
      phase: 'planning',
      substatus: 'requested',
      next_owner: 'producer',
    });
    expect(byId.get('DKT-3')).toMatchObject({
      producer: { state: 'none', label: null },
      blockers: { total: 0, rows: [] },
      progress: { done: 0, total: 0, active: 0, queued: 0, blocked: 0 },
      promoted_inbox: false,
    });
    expect(body.candidates).toEqual({
      total: 1,
      rows: [expect.objectContaining({ id: 'GF-4', project: 'GF', status: 'inbox', priority: 2 })],
      next_cursor: null,
    });
    expect(body.next_to_start).toEqual(FIXTURE.expected_next_global);
  });

  it('keeps global ranks under a project filter and never renumbers', async () => {
    const gf = await page('?project=GF');
    expect(gf.ranked.rows.map((r: J) => [r.id, r.rank])).toEqual([
      ['GF-1', 2],
      ['GF-2', 4],
      ['GF-3', 6],
    ]);
    expect(gf.candidates.rows.map((r: J) => r.id)).toEqual(['GF-4']);
    expect(gf.next_to_start).toEqual(FIXTURE.expected_next_GF);
    const dkt = await page('?project=DKT');
    expect(dkt.ranked.rows.map((r: J) => r.rank)).toEqual([1, 3, 5]);
    expect(dkt.candidates).toEqual({ total: 0, rows: [], next_cursor: null });
  });

  it('counts ticket progress from the epic’s own tickets, with blocked ones apart', async () => {
    importEpic('GF-5', 'Implementation', 'GF-3', 'done');
    importEpic('GF-6', 'Implementation', 'GF-3', 'progress');
    importEpic('GF-7', 'Implementation', 'GF-3', 'ready');
    importEpic('GF-8', 'Implementation', 'GF-3', 'planning');
    importEpic('GF-9', 'Implementation', 'GF-3', 'canceled');
    await blocks('GF-7', 'GF-8');
    const row = (await page('?project=GF')).ranked.rows.find((r: J) => r.id === 'GF-3');
    expect(row.progress).toEqual({ done: 1, total: 4, active: 1, queued: 1, blocked: 1 });
  });
});

describe('bounded pagination with two independent cursors', () => {
  it.each([1, 2])('walks each lane at limit %i with no duplicate or gap', async (limit) => {
    importEpic('GF-10');
    importEpic('DKT-11');
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const body: J = await page(
        `?limit=${limit}${cursor ? `&ranked_cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(body.ranked.rows.length).toBeLessThanOrEqual(limit);
      expect(body.ranked.total).toBe(6);
      seen.push(...body.ranked.rows.map((r: J) => r.id));
      cursor = body.ranked.next_cursor;
      pages++;
    } while (cursor);
    expect(seen).toEqual(FIXTURE.ranked.map((e) => e.id));
    expect(pages).toBe(Math.ceil(6 / limit));

    const candidates: string[] = [];
    let c: string | null = null;
    do {
      const body: J = await page(
        `?limit=${limit}${c ? `&candidates_cursor=${encodeURIComponent(c)}` : ''}`,
      );
      expect(body.candidates.total).toBe(3);
      // The ranked lane stays on its own first page.
      expect(body.ranked.rows[0].id).toBe('DKT-1');
      candidates.push(...body.candidates.rows.map((r: J) => r.id));
      c = body.candidates.next_cursor;
    } while (c);
    expect(candidates.sort()).toEqual(['DKT-11', 'GF-10', 'GF-4']);
  });

  it('pages a project filter by global rank', async () => {
    const first = await page('?project=GF&limit=2');
    expect(first.ranked.rows.map((r: J) => r.rank)).toEqual([2, 4]);
    const second = await page(
      `?project=GF&limit=2&ranked_cursor=${encodeURIComponent(first.ranked.next_cursor)}`,
    );
    expect(second.ranked.rows.map((r: J) => [r.id, r.rank])).toEqual([['GF-3', 6]]);
    expect(second.ranked.next_cursor).toBeNull();
  });

  it('refuses a stale ranked cursor after a reorder, and an invalid one, explicitly', async () => {
    const first = await page('?limit=2');
    await owner('POST', '/api/roadmap/reorder', {
      expected_revision: revision(),
      epic_id: 'GF-3',
      before_id: 'DKT-1',
    });
    const stale = await roadmap(`?limit=2&ranked_cursor=${first.ranked.next_cursor}`);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('conflict');
    expect(stale.body.error.current).toEqual({ revision: revision() });
    for (const query of [
      '?ranked_cursor=r~1',
      '?candidates_cursor=nope',
      '?limit=0',
      '?limit=51',
    ]) {
      const res = await roadmap(query);
      expect(res.status, query).toBe(400);
      expect(res.body.error.code).toBe('validation');
    }
    expect((await roadmap('?project=NOPE')).status).toBe(404);
  });
});

describe('next to start (FR-005)', () => {
  it('agrees across get_digest, Needs You and the roadmap read on the fixture', async () => {
    await agree({
      DKT: next('DKT-3', 5),
      GF: FIXTURE.expected_next_GF,
      all: FIXTURE.expected_next_global,
    });
  });

  it('variant: a producer on DKT-3 moves global next to GF-3, then an owner wait on GF-3 leaves none', async () => {
    await claim('DKT-3', 'dkt-3-producer');
    await agree({ DKT: null, GF: next('GF-3', 6), all: next('GF-3', 6) });
    question('GF-3');
    await agree({ DKT: null, GF: null, all: null });
    const row = (await page()).ranked.rows.find((r: J) => r.id === 'GF-3');
    expect(row).toMatchObject({ skip: 'owner_waiting', owner_waiting: true });
  });

  it('variant: the owner reorders GF-3 before DKT-3; global next becomes GF-3 and old digest tokens go stale', async () => {
    const before = { DKT: (await digest('DKT')).token, GF: (await digest('GF')).token };
    await owner('POST', '/api/roadmap/reorder', {
      expected_revision: revision(),
      epic_id: 'GF-3',
      before_id: 'DKT-3',
    });
    await agree({ DKT: next('DKT-3', 6), GF: next('GF-3', 5), all: next('GF-3', 5) });
    for (const project of ['DKT', 'GF'] as const) {
      const again = expectOk(
        await h.call('get_digest', { project, known: before[project] }),
      ).structured;
      expect(again.unchanged, project).not.toBe(true);
      expect(again.next_to_start).toEqual(project === 'DKT' ? next('DKT-3', 6) : next('GF-3', 5));
    }
  });

  it('variant: a closed ranked epic disappears without project-local renumbering', async () => {
    await owner('POST', '/api/items/DKT-2/cancel', {
      expected_version: version('DKT-2'),
      reason: 'Not this quarter.',
    });
    const body = await page();
    expect(body.ranked.rows.map((r: J) => [r.id, r.rank])).toEqual([
      ['DKT-1', 1],
      ['GF-1', 2],
      ['GF-2', 3],
      ['DKT-3', 4],
      ['GF-3', 5],
    ]);
    expect((await page('?project=DKT')).ranked.rows.map((r: J) => r.rank)).toEqual([1, 4]);
    // Only a done item can be archived; a closed epic already holds no rank.
    expect((await page('?project=GF')).ranked.rows.map((r: J) => r.rank)).toEqual([2, 3, 5]);
    await agree({ DKT: next('DKT-3', 4), GF: next('GF-3', 5), all: next('DKT-3', 4) });
  });

  it('variant: resolving GF-1’s blocker makes it the earliest eligible rank', async () => {
    expectOk(await h.call('unlink_items', { link_id: gf1Blocker }));
    await agree({ DKT: next('DKT-3', 5), GF: next('GF-1', 2), all: next('GF-1', 2) });
  });

  it('variant: clearing DKT-1’s pin makes it the earliest eligible rank', async () => {
    await owner('DELETE', '/api/items/DKT-1/status-pin');
    await agree({ DKT: next('DKT-1', 1), GF: next('GF-3', 6), all: next('DKT-1', 1) });
  });

  it('is advisory: it adds no owner action and no Needs You count', async () => {
    const view = await needsYou('all');
    expect(view.next_to_start).toEqual(FIXTURE.expected_next_global);
    expect((view.owner_actions ?? []).map((a: J) => a.item_id)).not.toContain('DKT-3');
  });
});
