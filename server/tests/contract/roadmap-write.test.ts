/**
 * DKT-303 (DKT-292 S1b; FR-001, FR-003; BUILD_SPEC §5.65): the owner's roadmap
 * gestures over the real UI API, in local trust, on a mixed DKT/GF fixture.
 *
 * - reorder and promote keep one unique gap-free global order, journal one
 *   attributed event with the roadmap delta, and change no item status;
 * - a project-filtered move places by its global neighbour;
 * - the ordinary owner Undo restores the prior order with a new revision, and
 *   refuses once the revision moved on;
 * - stale or concurrent revisions and unknown, duplicate or ineligible IDs are
 *   refused without any change;
 * - scripts, agent credentials, MCP sessions, foreign origins, missing CSRF and
 *   forged body fields never reach a write; the domain refuses agent, system and
 *   script actors itself; no MCP tool takes a rank.
 */
import { TOOLS } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { OWNER_ACTOR, type Actor, type WritePath } from '../../src/domain/write.js';
import { insertProject } from '../helpers.js';
import {
  ORIGIN,
  createTestServer,
  parseSetCookies,
  type TestServer,
} from '../integration/harness.js';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let s: TestServer;
const sql = () => s.runtime.db.sqlite;

function createItem(
  write: WritePath,
  id: string,
  status: string,
  opts: { type?: string; archived?: boolean } = {},
) {
  write.run({ actor: OWNER_ACTOR, operation: 'fixture.import', args: { id, status } }, (w) => {
    const inverse = w.insert('items', {
      id,
      project_key: id.split('-')[0],
      type: opts.type ?? 'Epic',
      title: id,
      description_md: '',
      outcome_md: '',
      status,
      priority: 2,
      imported: true,
      version: 1,
      ...(opts.archived ? { archived_at: '2026-11-01T00:00:00.000Z' } : {}),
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

/**
 * The frozen fixture: five committed epics across DKT and GF (ranks 1-5 in
 * creation order), two Inbox candidates, a Done epic, an archived Inbox epic
 * and a ticket.
 */
beforeEach(() => {
  s = createTestServer({ log: () => {} });
  insertProject(s.runtime.db, 'DKT');
  insertProject(s.runtime.db, 'GF');
  const write = s.runtime.write;
  createItem(write, 'DKT-1', 'planning');
  createItem(write, 'GF-1', 'ready');
  createItem(write, 'DKT-2', 'progress');
  createItem(write, 'GF-2', 'review');
  createItem(write, 'DKT-3', 'planning');
  createItem(write, 'DKT-4', 'inbox');
  createItem(write, 'GF-3', 'inbox');
  createItem(write, 'DKT-5', 'done');
  createItem(write, 'DKT-6', 'inbox', { archived: true });
  createItem(write, 'DKT-7', 'planning', { type: 'Implementation' });
});
afterEach(() => s.cleanup());

const BASE = ['DKT-1', 'GF-1', 'DKT-2', 'GF-2', 'DKT-3'];

function entries() {
  return sql()
    .prepare(
      'SELECT epic_id, rank, promoted_inbox, committed_at FROM roadmap_entries ORDER BY rank',
    )
    .all() as { epic_id: string; rank: number; promoted_inbox: number; committed_at: string }[];
}
const order = () => entries().map((e) => e.epic_id);
const revision = () =>
  (
    sql().prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
      revision: number;
    }
  ).revision;
const eventCount = () =>
  (sql().prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n;
const item = (id: string) =>
  sql().prepare('SELECT status, version FROM items WHERE id = ?').get(id) as {
    status: string;
    version: number;
  };

/** Unique, gap-free ranks 1..n. */
function expectGapFree() {
  expect(entries().map((e) => e.rank)).toEqual(entries().map((_, i) => i + 1));
}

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

async function post(path: string, body: unknown, headers?: Record<string, string>) {
  const res = await s.request(path, {
    method: 'POST',
    headers: headers ?? (await browserHeaders()),
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as J };
}

const reorder = (body: J, headers?: Record<string, string>) =>
  post('/api/roadmap/reorder', { expected_revision: revision(), ...body }, headers);
const promote = (body: J, headers?: Record<string, string>) =>
  post('/api/roadmap/promote', { expected_revision: revision(), ...body }, headers);
const undo = (mutationId: string) => post(`/api/mutations/${mutationId}/undo`, {});

/** Every item's status and version: the gestures and their Undo change neither. */
const items = () =>
  sql().prepare('SELECT id, status, version FROM items ORDER BY id').all() as {
    id: string;
    status: string;
    version: number;
  }[];

/** A refused request changes no rank, revision, item status or version, or event. */
async function expectNoChange(run: () => Promise<{ status: number; body: J }>, status: number) {
  const snap = () => ({
    entries: entries(),
    revision: revision(),
    events: eventCount(),
    items: items(),
  });
  const before = snap();
  const res = await run();
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(snap()).toEqual(before);
  return res.body;
}

describe('owner reorder (FR-001)', () => {
  it('moves an epic across projects, keeps one gap-free order and journals one attributed event', async () => {
    expect(order()).toEqual(BASE);
    const rev = revision();
    const res = await reorder({ epic_id: 'DKT-3', before_id: 'GF-1' });
    expect(res.status).toBe(200);
    const after = ['DKT-1', 'DKT-3', 'GF-1', 'DKT-2', 'GF-2'];
    expect(res.body).toMatchObject({ epic_id: 'DKT-3', rank: 2, revision: rev + 1, order: after });
    expect(order()).toEqual(after);
    expectGapFree();
    expect(item('DKT-3').status).toBe('planning');
    const events = sql()
      .prepare('SELECT * FROM events WHERE mutation_id = ?')
      .all(res.body.mutation_id) as J[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_kind: 'owner',
      item_id: 'DKT-3',
      type: 'item.updated',
    });
    const data = JSON.parse(events[0]!.data as string) as J;
    expect(data.via).toBe('browser');
    expect(data.roadmap).toMatchObject({
      before: { rank: 5, promoted_inbox: 0 },
      after: { rank: 2, promoted_inbox: 0 },
      revision: { old: rev, new: rev + 1 },
      shifted_count: 3,
    });
  });

  it('places a project-filtered move by its global neighbour, leaving hidden projects in place', async () => {
    // The DKT view shows DKT-1, DKT-2, DKT-3; the owner drops DKT-1 below DKT-2.
    const res = await reorder({ epic_id: 'DKT-1', after_id: 'DKT-2' });
    expect(res.status).toBe(200);
    expect(order()).toEqual(['GF-1', 'DKT-2', 'DKT-1', 'GF-2', 'DKT-3']);
    expect(order().filter((id) => id.startsWith('GF-'))).toEqual(['GF-1', 'GF-2']);
    expect(order().filter((id) => id.startsWith('DKT-'))).toEqual(['DKT-2', 'DKT-1', 'DKT-3']);
    expectGapFree();
    // after_id on the last epic appends.
    expect((await reorder({ epic_id: 'GF-1', after_id: 'DKT-3' })).body.rank).toBe(5);
    expectGapFree();
  });

  it('answers a move to the same place as unchanged, with no mutation to undo', async () => {
    const rev = revision();
    for (const anchor of [{ after_id: 'DKT-1' }, { before_id: 'DKT-2' }]) {
      const body = await expectNoChange(() => reorder({ epic_id: 'GF-1', ...anchor }), 200);
      // No mutation_id: the web client records an Undo only for a returned mutation_id.
      expect(body).toEqual({
        epic_id: 'GF-1',
        rank: 2,
        revision: rev,
        order: BASE,
        unchanged: true,
      });
    }
  });
});

describe('owner promote (FR-001, FR-003)', () => {
  it('ranks an Inbox candidate at its anchor or the end and changes no status', async () => {
    const v = item('DKT-4').version;
    const res = await promote({ epic_id: 'DKT-4', before_id: 'GF-2' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ epic_id: 'DKT-4', rank: 4 });
    expect(order()).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'DKT-4', 'GF-2', 'DKT-3']);
    expect(entries()[3]).toMatchObject({ promoted_inbox: 1 });
    expect(item('DKT-4')).toEqual({ status: 'inbox', version: v });
    expect((await promote({ epic_id: 'GF-3' })).body.rank).toBe(7);
    expectGapFree();
  });
});

describe('Undo through the ordinary owner route (FR-003)', () => {
  it('restores a reorder with a new revision and the original commitment time, leaving every item version alone', async () => {
    const committed = entries().find((e) => e.epic_id === 'DKT-3')!.committed_at;
    const before = items();
    const moved = await reorder({ epic_id: 'DKT-3', before_id: 'DKT-1' });
    const rev = revision();
    const events = eventCount();
    const res = await undo(moved.body.mutation_id as string);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(order()).toEqual(BASE);
    expectGapFree();
    expect(revision()).toBe(rev + 1);
    expect(entries().find((e) => e.epic_id === 'DKT-3')!.committed_at).toBe(committed);
    // No archive/unarchive trick: an item form holding the epic's version still saves.
    expect(items()).toEqual(before);
    // The undo is journaled once, on the epic, attributed to the owner.
    expect(eventCount()).toBe(events + 1);
    const undoEvent = sql()
      .prepare(`SELECT * FROM events WHERE json_extract(data, '$.undo_of') = ?`)
      .get(moved.body.mutation_id) as J;
    expect(undoEvent).toMatchObject({
      actor_kind: 'owner',
      item_id: 'DKT-3',
      type: 'item.updated',
    });
  });

  it('restores a promoted Inbox epic reorder with its marker', async () => {
    await promote({ epic_id: 'DKT-4' });
    const snapshot = entries();
    const before = items();
    const moved = await reorder({ epic_id: 'DKT-4', before_id: 'DKT-1' });
    expect((await undo(moved.body.mutation_id as string)).status).toBe(200);
    expect(entries()).toEqual(snapshot);
    expect(items()).toEqual(before);
  });

  it('takes a promotion back out and compacts, leaving the epic an Inbox candidate at its version', async () => {
    const before = items();
    const promoted = await promote({ epic_id: 'GF-3', before_id: 'GF-1' });
    expect(order()).toEqual(['DKT-1', 'GF-3', 'GF-1', 'DKT-2', 'GF-2', 'DKT-3']);
    const rev = revision();
    expect((await undo(promoted.body.mutation_id as string)).status).toBe(200);
    expect(order()).toEqual(BASE);
    expectGapFree();
    expect(revision()).toBe(rev + 1);
    expect(items()).toEqual(before);
    // Still a candidate: it can be promoted again.
    expect((await promote({ epic_id: 'GF-3' })).status).toBe(200);
  });

  it('refuses once the roadmap revision moved on, without changing the order', async () => {
    const first = await reorder({ epic_id: 'DKT-3', before_id: 'DKT-1' });
    await reorder({ epic_id: 'GF-2', before_id: 'GF-1' });
    const body = await expectNoChange(() => undo(first.body.mutation_id as string), 409);
    expect(body.error.code).toBe('conflict');
  });
});

describe('stale, concurrent and invalid requests are refused atomically (FR-003)', () => {
  it('a stale revision is a conflict carrying the current order', async () => {
    const rev = revision();
    await reorder({ epic_id: 'GF-1', before_id: 'DKT-1' });
    const body = await expectNoChange(
      () =>
        post('/api/roadmap/reorder', {
          expected_revision: rev,
          epic_id: 'DKT-3',
          before_id: 'DKT-1',
        }),
      409,
    );
    expect(body.error.code).toBe('conflict');
    expect(body.error.current).toEqual({ revision: revision(), order: order() });
  });

  it('two concurrent writes on one revision: exactly one wins', async () => {
    const rev = revision();
    const results = await Promise.all([
      post('/api/roadmap/reorder', {
        expected_revision: rev,
        epic_id: 'DKT-3',
        before_id: 'DKT-1',
      }),
      post('/api/roadmap/promote', {
        expected_revision: rev,
        epic_id: 'DKT-4',
        before_id: 'DKT-1',
      }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(revision()).toBe(rev + 1);
    expectGapFree();
  });

  it.each([
    ['an unknown epic', 'reorder', { epic_id: 'DKT-99', before_id: 'DKT-1' }],
    ['an unknown anchor', 'reorder', { epic_id: 'DKT-3', before_id: 'GF-99' }],
    ['the epic as its own anchor', 'reorder', { epic_id: 'DKT-3', before_id: 'DKT-3' }],
    ['two anchors', 'reorder', { epic_id: 'DKT-3', before_id: 'DKT-1', after_id: 'GF-1' }],
    ['no anchor on a reorder', 'reorder', { epic_id: 'DKT-3' }],
    ['a ticket', 'reorder', { epic_id: 'DKT-7', before_id: 'DKT-1' }],
    ['a closed epic', 'reorder', { epic_id: 'DKT-5', before_id: 'DKT-1' }],
    ['an Inbox candidate on reorder', 'reorder', { epic_id: 'DKT-4', before_id: 'DKT-1' }],
    ['an unranked candidate as anchor', 'reorder', { epic_id: 'DKT-3', before_id: 'GF-3' }],
    ['an already ranked epic on promote', 'promote', { epic_id: 'GF-1' }],
    ['a closed epic on promote', 'promote', { epic_id: 'DKT-5' }],
    ['an archived Inbox epic on promote', 'promote', { epic_id: 'DKT-6' }],
    ['a ticket on promote', 'promote', { epic_id: 'DKT-7' }],
    ['a candidate as its own anchor', 'promote', { epic_id: 'DKT-4', after_id: 'DKT-4' }],
  ] as const)('%s is validation', async (_name, route, body) => {
    const res = await expectNoChange(
      () => (route === 'reorder' ? reorder(body) : promote(body)),
      400,
    );
    expect(res.error.code).toBe('validation');
  });
});

describe('the frozen contract fixture, end to end (FR-001, FR-003)', () => {
  // DKT epic Planning rank 1, GF epic Ready rank 2, DKT epic Review rank 3, GF epic Inbox unranked.
  const STATUSES = { 'DKT-1': 'planning', 'DKT-2': 'review', 'GF-1': 'ready', 'GF-2': 'inbox' };

  beforeEach(() => {
    s.cleanup();
    s = createTestServer({ log: () => {} });
    insertProject(s.runtime.db, 'DKT');
    insertProject(s.runtime.db, 'GF');
    for (const [id, status] of [
      ['DKT-1', 'planning'],
      ['GF-1', 'ready'],
      ['DKT-2', 'review'],
      ['GF-2', 'inbox'],
    ] as const)
      createItem(s.runtime.write, id, status);
  });

  const state = () => ({
    order: order(),
    revision: revision(),
    events: eventCount(),
    items: items(),
  });

  /** Accepted: unique contiguous ranks, revision +1, one attributed owner event, no item changed. */
  function expectAccepted(before: ReturnType<typeof state>, mutationId: string, epicId: string) {
    expectGapFree();
    expect(new Set(order()).size).toBe(order().length);
    expect(revision()).toBe(before.revision + 1);
    expect(eventCount()).toBe(before.events + 1);
    const events = sql()
      .prepare('SELECT * FROM events WHERE mutation_id = ?')
      .all(mutationId) as J[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_kind: 'owner', item_id: epicId, type: 'item.updated' });
    expect(JSON.parse(events[0]!.data as string)).toMatchObject({ via: 'browser' });
    expect(items()).toEqual(before.items);
    expect(Object.fromEntries(items().map((i) => [i.id, i.status]))).toEqual(STATUSES);
  }

  /** Refused: order, revision, every status and version, and the total event count unchanged. */
  async function expectRefused(run: () => Promise<{ status: number; body: J }>, status: number) {
    const before = state();
    const res = await run();
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(state()).toEqual(before);
    return res.body;
  }

  async function accepted(
    run: () => Promise<{ status: number; body: J }>,
    epicId: string,
    expected: string[],
  ) {
    const before = state();
    const res = await run();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(typeof res.body.mutation_id).toBe('string');
    expect(order()).toEqual(expected);
    expectAccepted(before, res.body.mutation_id as string, epicId);
    return res.body;
  }

  it('runs the contract journey with every invariant after every step', async () => {
    expect(order()).toEqual(['DKT-1', 'GF-1', 'DKT-2']);
    expect(Object.fromEntries(items().map((i) => [i.id, i.status]))).toEqual(STATUSES);
    const start = revision();

    // 1. Global reorder across projects.
    await accepted(() => reorder({ epic_id: 'DKT-2', before_id: 'DKT-1' }), 'DKT-2', [
      'DKT-2',
      'DKT-1',
      'GF-1',
    ]);
    // A stale revision is refused with nothing changed.
    await expectRefused(
      () =>
        post('/api/roadmap/reorder', {
          expected_revision: start,
          epic_id: 'GF-1',
          before_id: 'DKT-2',
        }),
      409,
    );

    // 2. The DKT-filtered view shows DKT-2, DKT-1; dropping DKT-2 below DKT-1 sends its
    //    global neighbour, and the hidden GF-1 keeps its global position.
    const filtered = await accepted(
      () => reorder({ epic_id: 'DKT-2', after_id: 'DKT-1' }),
      'DKT-2',
      ['DKT-1', 'DKT-2', 'GF-1'],
    );
    expect(order().indexOf('GF-1')).toBe(2);

    // 3. Undo the filtered move.
    await accepted(() => undo(filtered.mutation_id as string), 'DKT-2', ['DKT-2', 'DKT-1', 'GF-1']);

    // 4. Promote the GF Inbox epic at a slot, then Undo it back to a candidate.
    const slotted = await accepted(() => promote({ epic_id: 'GF-2', before_id: 'GF-1' }), 'GF-2', [
      'DKT-2',
      'DKT-1',
      'GF-2',
      'GF-1',
    ]);
    await accepted(() => undo(slotted.mutation_id as string), 'GF-2', ['DKT-2', 'DKT-1', 'GF-1']);
    // A second Undo of the same mutation is refused.
    await expectRefused(() => undo(slotted.mutation_id as string), 409);

    // 5. Promote appends with no anchor.
    const appended = await accepted(() => promote({ epic_id: 'GF-2' }), 'GF-2', [
      'DKT-2',
      'DKT-1',
      'GF-1',
      'GF-2',
    ]);
    expect(appended.rank).toBe(4);

    // 6. Two concurrent requests at the same revision: exactly one wins.
    const rev = revision();
    const before = state();
    const [a, b] = await Promise.all([
      post('/api/roadmap/reorder', { expected_revision: rev, epic_id: 'GF-1', before_id: 'DKT-2' }),
      post('/api/roadmap/reorder', { expected_revision: rev, epic_id: 'DKT-1', after_id: 'GF-2' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const [won, lost] = a.status === 200 ? [a, b] : [b, a];
    expect(lost.body.error.code).toBe('conflict');
    expect(order()).toEqual(
      won === a ? ['GF-1', 'DKT-2', 'DKT-1', 'GF-2'] : ['DKT-2', 'GF-1', 'GF-2', 'DKT-1'],
    );
    expectAccepted(before, won.body.mutation_id as string, won === a ? 'GF-1' : 'DKT-1');
    // The loser, retried at its stale revision, is refused with nothing changed.
    await expectRefused(
      () =>
        post('/api/roadmap/reorder', {
          expected_revision: rev,
          ...(won === a
            ? { epic_id: 'DKT-1', after_id: 'GF-2' }
            : { epic_id: 'GF-1', before_id: 'DKT-2' }),
        }),
      409,
    );
  });
});

describe('only the owner browser performs the gestures (FR-003)', () => {
  it('refuses a script, an agent credential, an MCP session, a foreign origin and a missing CSRF header', async () => {
    const body = { epic_id: 'DKT-3', before_id: 'DKT-1' };
    const script = await expectNoChange(
      () => reorder(body, { 'content-type': 'application/json', 'user-agent': 'curl/8.4.0' }),
      403,
    );
    expect(script.error.code).toBe('forbidden');
    const bearer = await expectNoChange(
      () =>
        promote(
          { epic_id: 'DKT-4' },
          {
            'content-type': 'application/json',
            authorization: `Bearer ${s.runtime.secrets.agentToken()}`,
          },
        ),
      403,
    );
    expect(bearer.error.message).toContain('Agent credentials');
    const browser = await browserHeaders();
    await expectNoChange(() => reorder(body, { ...browser, 'mcp-session-id': 'mcp_session' }), 403);
    await expectNoChange(() => reorder(body, { ...browser, origin: 'http://evil.example' }), 403);
    const noCsrf = Object.fromEntries(
      Object.entries(browser).filter(([name]) => name !== 'x-docket-csrf'),
    );
    await expectNoChange(() => reorder(body, noCsrf), 403);
  });

  it('rejects forged actor or rank fields in the body', async () => {
    for (const forged of [
      { actor: 'owner' },
      { via: 'browser' },
      { rank: 1 },
      { actor_kind: 'owner', label: 'owner' },
    ]) {
      const res = await expectNoChange(
        () => reorder({ epic_id: 'DKT-3', before_id: 'DKT-1', ...forged }),
        400,
      );
      expect(res.error.code).toBe('validation');
    }
  });

  it('the domain itself refuses agent, system and script actors', () => {
    const actors: Actor[] = [
      { kind: 'agent', client: 'claude', label: 'dkt-292-producer', run_id: 'run_x' },
      { kind: 'system', client: null, label: null },
      { kind: 'owner', client: null, label: null, via: { via: 'script', agent: 'curl' } },
      OWNER_ACTOR,
    ];
    for (const actor of actors) {
      const before = { entries: entries(), revision: revision() };
      expect(() =>
        s.runtime.write.run({ actor, operation: 'test', args: {} }, (w) =>
          s.runtime.services.roadmap.reorder(w, {
            expected_revision: revision(),
            epic_id: 'DKT-3',
            before_id: 'DKT-1',
          }),
        ),
      ).toThrow(/Only the owner/);
      expect({ entries: entries(), revision: revision() }).toEqual(before);
    }
  });

  it('no MCP tool names the roadmap or accepts a rank', () => {
    for (const tool of TOOLS) {
      expect(tool.name).not.toMatch(/roadmap|rank/);
      const schema = JSON.stringify(z.toJSONSchema(tool.input, { unrepresentable: 'any' }));
      expect(schema, tool.name).not.toMatch(
        /"(rank|roadmap_rank|expected_revision|promoted_inbox)"/,
      );
    }
  });
});
