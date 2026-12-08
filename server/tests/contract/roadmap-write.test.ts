/**
 * DKT-303 (DKT-292 S1b; FR-001, FR-003; BUILD_SPEC §5.65): the owner's
 * roadmap reorder and promote API, with synthetic data.
 *
 * - `schemas` (task 1, green): the strict request and response schemas, the
 *   route descriptors and the MCP boundary.
 * - `service and routes` (task 1 records these red; task 2 turns them green
 *   without editing this file): the owner writes over the UI API, their
 *   atomic refusals, Undo, and the owner-only authorization boundary.
 *
 * Run the green part with `-t schemas` and the red part with
 * `-t "service and routes"` (see the DKT-303 handoff for the exact commands).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  CSRF_HEADER_NAME,
  TOOLS,
  roadmapPromoteBody,
  roadmapReorderBody,
  roadmapWriteResponse,
} from '@docket/shared';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { manualStatusMove } from '../../src/domain/workflow/transitions.js';
import { insertProject } from '../helpers.js';
import {
  ORIGIN,
  createTestServer,
  parseSetCookies,
  type TestServer,
} from '../integration/harness.js';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---------------------------------------------------------------------------
// schemas (green at the task-1 head)
// ---------------------------------------------------------------------------

describe('roadmap write schemas', () => {
  const reorder = { expected_revision: 3, epic_id: 'DKT-2', before_id: 'DKT-1' };

  it('accepts a reorder with exactly one anchor, in either direction', () => {
    expect(roadmapReorderBody.safeParse(reorder).success).toBe(true);
    expect(
      roadmapReorderBody.safeParse({ expected_revision: 1, epic_id: 'GF-9', after_id: 'DKT-1' })
        .success,
    ).toBe(true);
  });

  it('refuses a reorder with no anchor or both anchors', () => {
    expect(roadmapReorderBody.safeParse({ expected_revision: 3, epic_id: 'DKT-2' }).success).toBe(
      false,
    );
    const both = roadmapReorderBody.safeParse({ ...reorder, after_id: 'DKT-3' });
    expect(both.success).toBe(false);
    expect(JSON.stringify(both.error?.issues)).toContain('exactly one');
  });

  it('refuses placing an epic next to itself', () => {
    expect(roadmapReorderBody.safeParse({ ...reorder, before_id: 'DKT-2' }).success).toBe(false);
    expect(
      roadmapPromoteBody.safeParse({ expected_revision: 1, epic_id: 'DKT-4', after_id: 'DKT-4' })
        .success,
    ).toBe(false);
  });

  it('accepts a promotion with no anchor (append) or one anchor, never two', () => {
    expect(roadmapPromoteBody.safeParse({ expected_revision: 2, epic_id: 'DKT-4' }).success).toBe(
      true,
    );
    expect(
      roadmapPromoteBody.safeParse({ expected_revision: 2, epic_id: 'DKT-4', before_id: 'DKT-1' })
        .success,
    ).toBe(true);
    expect(
      roadmapPromoteBody.safeParse({
        expected_revision: 2,
        epic_id: 'DKT-4',
        before_id: 'DKT-1',
        after_id: 'DKT-2',
      }).success,
    ).toBe(false);
  });

  it('rejects forged or extra body fields, naming them', () => {
    for (const extra of [
      { actor: 'owner' },
      { rank: 1 },
      { via: 'browser' },
      { status: 'planning' },
      { order: ['DKT-1', 'DKT-2'] },
      { mutation_id: 'mut_1' },
    ]) {
      for (const schema of [roadmapReorderBody, roadmapPromoteBody]) {
        const result = schema.safeParse({ ...reorder, ...extra });
        expect(result.success, JSON.stringify(extra)).toBe(false);
        expect(JSON.stringify(result.error?.issues)).toContain(Object.keys(extra)[0]);
      }
    }
  });

  it('rejects bad revisions and invalid ID or anchor shapes', () => {
    const bad: J[] = [
      { ...reorder, expected_revision: 0 },
      { ...reorder, expected_revision: -1 },
      { ...reorder, expected_revision: 1.5 },
      { ...reorder, expected_revision: '3' },
      { ...reorder, expected_revision: undefined },
      { ...reorder, epic_id: 'epic' },
      { ...reorder, epic_id: 'dkt-2' },
      { ...reorder, epic_id: 7 },
      { ...reorder, epic_id: undefined },
      { ...reorder, before_id: 'DKT' },
      { ...reorder, before_id: ['DKT-1'] },
      { ...reorder, before_id: null },
      { expected_revision: 3, epic_id: 'DKT-2', after_id: 'nope' },
    ];
    for (const body of bad) {
      expect(roadmapReorderBody.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
    expect(roadmapReorderBody.safeParse(null).success).toBe(false);
    expect(roadmapReorderBody.safeParse([]).success).toBe(false);
    expect(roadmapPromoteBody.safeParse({ expected_revision: 1, epic_id: 'x' }).success).toBe(
      false,
    );
  });

  it('describes a write result with revision, order and the mutation_id for Undo', () => {
    const ok = {
      mutation_id: 'mut_1',
      revision: 4,
      order: [
        { epic_id: 'DKT-1', rank: 1 },
        { epic_id: 'GF-1', rank: 2 },
      ],
    };
    expect(roadmapWriteResponse.safeParse(ok).success).toBe(true);
    expect(roadmapWriteResponse.safeParse({ ...ok, mutation_id: undefined }).success).toBe(false);
    expect(roadmapWriteResponse.safeParse({ ...ok, revision: 0 }).success).toBe(false);
    expect(
      roadmapWriteResponse.safeParse({ ...ok, order: [{ epic_id: 'DKT-1', rank: 0 }] }).success,
    ).toBe(false);
    expect(roadmapWriteResponse.safeParse({ ...ok, order: undefined }).success).toBe(false);
  });

  it('registers the two owner routes: session auth, JSON, undoable, no MCP tool', () => {
    const reorderRoute = API_ROUTES['roadmap.reorder'];
    const promoteRoute = API_ROUTES['roadmap.promote'];
    expect([reorderRoute.method, reorderRoute.path]).toEqual(['POST', '/api/roadmap/reorder']);
    expect([promoteRoute.method, promoteRoute.path]).toEqual(['POST', '/api/roadmap/promote']);
    for (const route of [reorderRoute, promoteRoute]) {
      expect(route.auth).toBe('session');
      expect(route.bodyKind).toBe('json');
      expect(route.undoable).toBe(true);
      expect(route.response.kind).toBe('json');
    }
    expect(reorderRoute.body).toBe(roadmapReorderBody);
    expect(promoteRoute.body).toBe(roadmapPromoteBody);
    expect(
      Object.keys(API_ROUTES)
        .filter((id) => id.startsWith('roadmap.'))
        .sort(),
    ).toEqual(['roadmap.promote', 'roadmap.reorder']);
  });
});

// ---------------------------------------------------------------------------
// service and routes (red until task 2 implements the roadmap-write service)
// ---------------------------------------------------------------------------

describe('roadmap write service and routes', () => {
  let s: TestServer;
  beforeEach(() => {
    s = createTestServer({ log: () => {} });
    insertProject(s.runtime.db, 'DKT');
    insertProject(s.runtime.db, 'GF');
    // Ranked: DKT-1, GF-1, DKT-2, GF-2 (ranks 1-4). Candidate: DKT-3 and GF-3 (Inbox).
    // Closed epic DKT-4 and ticket DKT-5 are never eligible.
    for (const [id, status] of [
      ['DKT-1', 'planning'],
      ['GF-1', 'ready'],
      ['DKT-2', 'progress'],
      ['GF-2', 'planning'],
      ['DKT-3', 'inbox'],
      ['GF-3', 'inbox'],
    ] as const)
      createItem(id, 'Epic', status);
    createItem('DKT-4', 'Epic', 'planning');
    s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'fixture.close', args: {} }, (w) => {
      const inverse = manualStatusMove(w, 'DKT-4', 'done');
      w.event({
        type: 'item.status_changed',
        item_id: 'DKT-4',
        project_key: 'DKT',
        summary: 'DKT-4 moved to done',
        inverse: [inverse],
      });
    });
    createItem('DKT-5', 'Implementation', 'ready');
  });
  afterEach(() => s.cleanup());

  function createItem(id: string, type: string, status: string) {
    s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'fixture.create', args: { id } }, (w) => {
      const inverse = w.insert('items', {
        id,
        project_key: id.split('-')[0],
        type,
        title: id,
        description_md: '',
        outcome_md: '',
        status,
        priority: 2,
        imported: false,
        version: 1,
      });
      w.event({
        type: 'item.created',
        item_id: id,
        project_key: id.split('-')[0],
        summary: `${id} created`,
        inverse: [inverse],
      });
    });
  }

  const sqlite = () => s.runtime.db.sqlite;
  const ranks = () =>
    (
      sqlite().prepare('SELECT epic_id FROM roadmap_entries ORDER BY rank').all() as {
        epic_id: string;
      }[]
    ).map((r) => r.epic_id);
  const rankRows = () =>
    sqlite()
      .prepare('SELECT epic_id, rank, promoted_inbox FROM roadmap_entries ORDER BY rank')
      .all();
  const revision = () =>
    (sqlite().prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as J)
      .revision as number;
  const statusOf = (id: string) =>
    (sqlite().prepare('SELECT status FROM items WHERE id = ?').get(id) as J).status as string;
  const rankEvents = () =>
    sqlite()
      .prepare(
        `SELECT * FROM events WHERE json_extract(data, '$.roadmap') IS NOT NULL ORDER BY seq`,
      )
      .all() as J[];

  async function browserHeaders(): Promise<Record<string, string>> {
    const res = await s.request('/api/bootstrap');
    const csrf = parseSetCookies(res).docket_csrf!.value;
    return {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      cookie: `docket_csrf=${csrf}`,
      [CSRF_HEADER_NAME]: csrf,
    };
  }

  /** A route that is not there yet answers plain text, which must fail the case, not the parser. */
  async function readBody(res: Response): Promise<J> {
    const raw = await res.text();
    try {
      return JSON.parse(raw) as J;
    } catch {
      return { error: { code: 'not_json', message: raw } };
    }
  }

  async function post(path: string, body: unknown, headers?: Record<string, string>) {
    const res = await s.request(path, {
      method: 'POST',
      headers: headers ?? (await browserHeaders()),
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await readBody(res) };
  }
  async function patch(path: string, body: unknown) {
    const res = await s.request(path, {
      method: 'PATCH',
      headers: await browserHeaders(),
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await readBody(res) };
  }
  const reorder = (body: J, headers?: Record<string, string>) =>
    post('/api/roadmap/reorder', body, headers);
  const promote = (body: J, headers?: Record<string, string>) =>
    post('/api/roadmap/promote', body, headers);

  /** The state that a refused write must leave exactly as it was. */
  const snapshot = () => ({
    rows: rankRows(),
    revision: revision(),
    events: rankEvents().length,
    statuses: ['DKT-3', 'GF-3', 'DKT-4', 'DKT-5'].map(statusOf),
  });

  it('starts from a gap-free global order across projects', () => {
    expect(ranks()).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(revision()).toBeGreaterThanOrEqual(1);
  });

  it('reorders by a global neighbour: one unique gap-free order, new revision, mutation_id, an attributed event', async () => {
    const rev = revision();
    const res = await reorder({ expected_revision: rev, epic_id: 'GF-2', before_id: 'GF-1' });
    expect(res.status).toBe(200);
    expect(ranks()).toEqual(['DKT-1', 'GF-2', 'GF-1', 'DKT-2']);
    expect(res.body.revision).toBe(revision());
    expect(res.body.revision).toBeGreaterThan(rev);
    expect(res.body.order).toEqual(ranks().map((epic_id, i) => ({ epic_id, rank: i + 1 })));
    expect(typeof res.body.mutation_id).toBe('string');
    const events = rankEvents();
    expect(events.at(-1)?.actor_kind).toBe('owner');
    expect(events.at(-1)?.mutation_id).toBe(res.body.mutation_id);
    expect(roadmapWriteResponse.safeParse(res.body).success).toBe(true);
  });

  it('supports after_id, and a no-op move to where the epic already is', async () => {
    const first = await reorder({
      expected_revision: revision(),
      epic_id: 'DKT-1',
      after_id: 'GF-2',
    });
    expect(first.status).toBe(200);
    expect(ranks()).toEqual(['GF-1', 'DKT-2', 'GF-2', 'DKT-1']);
    const unchanged = await reorder({
      expected_revision: revision(),
      epic_id: 'DKT-1',
      after_id: 'GF-2',
    });
    expect(unchanged.status).toBe(200);
    expect(ranks()).toEqual(['GF-1', 'DKT-2', 'GF-2', 'DKT-1']);
  });

  it('places a project-filtered move by its global neighbour, leaving other projects in place', async () => {
    // The DKT view shows DKT-1, DKT-2; moving DKT-2 above DKT-1 names a global neighbour.
    const res = await reorder({
      expected_revision: revision(),
      epic_id: 'DKT-2',
      before_id: 'DKT-1',
    });
    expect(res.status).toBe(200);
    expect(ranks()).toEqual(['DKT-2', 'DKT-1', 'GF-1', 'GF-2']);
    // A cross-project anchor works too and never reshuffles unrelated epics.
    const across = await reorder({
      expected_revision: revision(),
      epic_id: 'GF-1',
      before_id: 'DKT-2',
    });
    expect(across.status).toBe(200);
    expect(ranks()).toEqual(['GF-1', 'DKT-2', 'DKT-1', 'GF-2']);
  });

  it('refuses a stale revision with 409 and the current revision and order; nothing changes', async () => {
    const stale = revision();
    expect(
      (await reorder({ expected_revision: stale, epic_id: 'GF-2', before_id: 'DKT-1' })).status,
    ).toBe(200);
    const before = snapshot();
    const res = await reorder({ expected_revision: stale, epic_id: 'DKT-2', before_id: 'DKT-1' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('conflict');
    expect(res.body.error.current.revision).toBe(revision());
    expect(res.body.error.current.order.map((e: J) => e.epic_id)).toEqual(ranks());
    expect(snapshot()).toEqual(before);
  });

  it('lets exactly one of two concurrent writes at the same revision win', async () => {
    const rev = revision();
    const headers = await browserHeaders();
    const [a, b] = await Promise.all([
      reorder({ expected_revision: rev, epic_id: 'GF-2', before_id: 'DKT-1' }, headers),
      reorder({ expected_revision: rev, epic_id: 'DKT-2', before_id: 'DKT-1' }, headers),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(revision()).toBe(rev + 1);
    expect(new Set(ranks()).size).toBe(4);
  });

  it.each([
    ['an unknown epic', { epic_id: 'DKT-99', before_id: 'DKT-1' }],
    ['an unknown anchor', { epic_id: 'DKT-2', before_id: 'DKT-99' }],
    ['a closed epic', { epic_id: 'DKT-4', before_id: 'DKT-1' }],
    ['a closed anchor', { epic_id: 'DKT-2', before_id: 'DKT-4' }],
    ['a ticket, not an epic', { epic_id: 'DKT-5', before_id: 'DKT-1' }],
    ['a ticket anchor', { epic_id: 'DKT-2', before_id: 'DKT-5' }],
    ['an unranked Inbox candidate', { epic_id: 'DKT-3', before_id: 'DKT-1' }],
    ['an Inbox candidate anchor', { epic_id: 'DKT-2', after_id: 'GF-3' }],
  ])('refuses a reorder naming %s as validation; nothing changes', async (_name, ids) => {
    const before = snapshot();
    const res = await reorder({ expected_revision: revision(), ...ids });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation');
    expect(snapshot()).toEqual(before);
  });

  it('refuses a reorder with no anchor or two anchors, and forged body fields; nothing changes', async () => {
    const before = snapshot();
    const rev = revision();
    for (const body of [
      { expected_revision: rev, epic_id: 'DKT-2' },
      { expected_revision: rev, epic_id: 'DKT-2', before_id: 'DKT-1', after_id: 'GF-1' },
      { expected_revision: rev, epic_id: 'DKT-2', before_id: 'DKT-1', actor: 'owner' },
      { expected_revision: rev, epic_id: 'DKT-2', before_id: 'DKT-1', rank: 1 },
      { expected_revision: rev, epic_id: 'DKT-2', before_id: 'DKT-1', via: 'browser' },
      { expected_revision: rev, epic_id: 'DKT-2', before_id: 'DKT-1', order: ['DKT-2'] },
    ]) {
      const res = await reorder(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('validation');
    }
    expect(snapshot()).toEqual(before);
  });

  it('promotes an Inbox candidate by appending: status stays Inbox, marker set, mutation_id returned', async () => {
    const rev = revision();
    const res = await promote({ expected_revision: rev, epic_id: 'DKT-3' });
    expect(res.status).toBe(200);
    expect(ranks()).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2', 'DKT-3']);
    expect(rankRows().at(-1)).toMatchObject({ epic_id: 'DKT-3', rank: 5, promoted_inbox: 1 });
    expect(statusOf('DKT-3')).toBe('inbox');
    expect(res.body.revision).toBe(revision());
    expect(res.body.revision).toBeGreaterThan(rev);
    expect(res.body.order.at(-1)).toEqual({ epic_id: 'DKT-3', rank: 5 });
    expect(rankEvents().at(-1)?.mutation_id).toBe(res.body.mutation_id);
  });

  it('promotes at a chosen global slot with before_id or after_id', async () => {
    const first = await promote({
      expected_revision: revision(),
      epic_id: 'GF-3',
      before_id: 'GF-1',
    });
    expect(first.status).toBe(200);
    expect(ranks()).toEqual(['DKT-1', 'GF-3', 'GF-1', 'DKT-2', 'GF-2']);
    const second = await promote({
      expected_revision: revision(),
      epic_id: 'DKT-3',
      after_id: 'DKT-1',
    });
    expect(second.status).toBe(200);
    expect(ranks()).toEqual(['DKT-1', 'DKT-3', 'GF-3', 'GF-1', 'DKT-2', 'GF-2']);
    expect(statusOf('GF-3')).toBe('inbox');
  });

  it.each([
    ['an already ranked epic', { epic_id: 'DKT-1' }],
    ['a closed epic', { epic_id: 'DKT-4' }],
    ['a ticket', { epic_id: 'DKT-5' }],
    ['an unknown epic', { epic_id: 'DKT-99' }],
    ['an unknown anchor', { epic_id: 'DKT-3', before_id: 'DKT-99' }],
    ['an unranked anchor', { epic_id: 'DKT-3', after_id: 'GF-3' }],
    ['two anchors', { epic_id: 'DKT-3', before_id: 'DKT-1', after_id: 'GF-1' }],
  ])('refuses promoting %s as validation; nothing changes', async (_name, ids) => {
    const before = snapshot();
    const res = await promote({ expected_revision: revision(), ...ids });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation');
    expect(snapshot()).toEqual(before);
  });

  it('refuses a stale promote with 409; nothing changes', async () => {
    const stale = revision();
    expect((await promote({ expected_revision: stale, epic_id: 'DKT-3' })).status).toBe(200);
    const before = snapshot();
    const res = await promote({ expected_revision: stale, epic_id: 'GF-3' });
    expect(res.status).toBe(409);
    expect(res.body.error.current.revision).toBe(revision());
    expect(snapshot()).toEqual(before);
  });

  it('undoes a reorder and a promotion through the owner Undo route, then refuses a stale Undo', async () => {
    const start = rankRows();
    const moved = await reorder({
      expected_revision: revision(),
      epic_id: 'GF-2',
      before_id: 'DKT-1',
    });
    expect(moved.status).toBe(200);
    const headers = await browserHeaders();
    const undo = await post(`/api/mutations/${moved.body.mutation_id}/undo`, {}, headers);
    expect(undo.status).toBe(200);
    expect(rankRows()).toEqual(start);

    const promoted = await promote({ expected_revision: revision(), epic_id: 'DKT-3' });
    expect(promoted.status).toBe(200);
    const later = await reorder({
      expected_revision: revision(),
      epic_id: 'DKT-2',
      before_id: 'DKT-1',
    });
    expect(later.status).toBe(200);
    const before = snapshot();
    const stale = await post(`/api/mutations/${promoted.body.mutation_id}/undo`, {}, headers);
    expect(stale.status).toBe(409);
    expect(snapshot()).toEqual(before);
    const undoPromote = await post(`/api/mutations/${later.body.mutation_id}/undo`, {}, headers);
    expect(undoPromote.status).toBe(200);
    expect(
      (await post(`/api/mutations/${promoted.body.mutation_id}/undo`, {}, headers)).status,
    ).toBe(200);
    expect(ranks()).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(statusOf('DKT-3')).toBe('inbox');
  });

  describe('owner-only authorization', () => {
    const body = () => ({ expected_revision: revision(), epic_id: 'GF-2', before_id: 'DKT-1' });
    const promoteBody = () => ({ expected_revision: revision(), epic_id: 'DKT-3' });
    const script = { 'content-type': 'application/json', 'user-agent': 'curl/8.4.0' };
    const agent = () => ({
      'content-type': 'application/json',
      authorization: `Bearer ${s.runtime.secrets.agentToken()}`,
    });
    const mcpSession = async () => ({
      ...(await browserHeaders()),
      'mcp-session-id': 'mcp_session',
    });

    it('refuses a script, an agent credential and an MCP session on reorder; nothing changes', async () => {
      const before = snapshot();
      const refused = [
        await reorder(body(), script),
        await reorder(body(), agent()),
        await reorder(body(), await mcpSession()),
      ];
      expect(refused.map((r) => r.status)).toEqual([403, 403, 403]);
      expect(refused.map((r) => r.body.error.code)).toEqual([
        'forbidden',
        'forbidden',
        'forbidden',
      ]);
      expect(snapshot()).toEqual(before);
    });

    it('refuses a script, an agent credential and an MCP session on promote; nothing changes', async () => {
      const before = snapshot();
      const refused = [
        await promote(promoteBody(), script),
        await promote(promoteBody(), agent()),
        await promote(promoteBody(), await mcpSession()),
      ];
      expect(refused.map((r) => r.status)).toEqual([403, 403, 403]);
      expect(snapshot()).toEqual(before);
    });

    it('refuses forged owner fields in the body from an agent: the credential, not the body, decides', async () => {
      const before = snapshot();
      for (const forged of [{ actor: 'owner' }, { via: 'browser' }, { actor_kind: 'owner' }]) {
        const res = await reorder({ ...body(), ...forged }, agent());
        expect([400, 403]).toContain(res.status);
      }
      const viaAgent = await reorder(body(), {
        ...agent(),
        origin: ORIGIN,
        'sec-fetch-site': 'same-origin',
      });
      expect(viaAgent.status).toBe(403);
      expect(snapshot()).toEqual(before);
    });

    it('checks CSRF and Origin on browser writes; nothing changes', async () => {
      const before = snapshot();
      const browser = await browserHeaders();
      const noCsrf = { ...browser };
      delete noCsrf[CSRF_HEADER_NAME];
      const wrongCsrf = { ...browser, [CSRF_HEADER_NAME]: 'not-the-token' };
      const foreignOrigin = {
        ...browser,
        origin: 'http://evil.example',
        'sec-fetch-site': 'cross-site',
      };
      for (const headers of [noCsrf, wrongCsrf, foreignOrigin]) {
        expect((await reorder(body(), headers)).status).toBe(403);
        expect((await promote(promoteBody(), headers)).status).toBe(403);
      }
      expect(snapshot()).toEqual(before);
    });

    it('rechecks the owner actor in the write: a non-owner write path refuses and records nothing', () => {
      const before = snapshot();
      expect(() =>
        (s.runtime.services as unknown as J).roadmap.reorder(
          { actor: { kind: 'agent', client: 'claude', label: 'rcp-producer' } },
          body(),
        ),
      ).toThrow(/owner/i);
      expect(snapshot()).toEqual(before);
    });
  });

  it('offers no MCP way to write rank: no roadmap tool, and no rank field on item writes', async () => {
    expect(TOOLS.filter((t) => /roadmap|rank/i.test(t.name))).toEqual([]);
    const before = snapshot();
    const res = await patch('/api/items/DKT-3', { expected_version: 1, rank: 1 });
    expect(res.status).toBe(400);
    expect(snapshot()).toEqual(before);
  });
});
