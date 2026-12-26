import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { manualStatusMove } from '../../src/domain/workflow/transitions.js';
import { STATE_SEQS_SQL, stateToken } from '../../src/domain/workflow/token.js';
import { insertProject } from '../helpers.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, tokens, type ContractHarness } from './harness.js';

let h: ContractHarness;
let nextMutation = 0;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

const itemId = (value: ReturnType<typeof expectOk>) => (value.structured.item as { id: string }).id;

async function create(title: string, epic?: string) {
  return itemId(
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: epic ? 'Implementation' : 'Epic',
        title,
        ...(epic ? { epic } : {}),
      }),
    ),
  );
}

function event(id: string, type = 'note.added') {
  const sql = h.server.runtime.db.sqlite;
  sql
    .prepare(
      `INSERT INTO events
    (at, actor_kind, project_key, item_id, type, summary, mutation_id)
    VALUES (?, 'agent', 'RCP', ?, ?, 'test event', ?)`,
    )
    .run(h.server.runtime.clock().toISOString(), id, type, `mut_test_${++nextMutation}`);
  return (sql.prepare('SELECT max(seq) AS seq FROM events').get() as { seq: number }).seq;
}

describe('DKT-247 state tokens and known reads', () => {
  it('uses the definition, item, and indexed newest event over an epic and its open children', async () => {
    const epic = await create('Token parent');
    const child = await create('Token child', epic);
    const before = stateToken(h.server.runtime.db, epic);
    // DKT-571: then the print of the decisions its reader sees.
    expect(before).toMatch(new RegExp(`^ws1\\.23\\.${epic}\\.\\d+\\.d[0-9a-f]{8}$`));
    const seq = event(child);
    expect(stateToken(h.server.runtime.db, epic)).toMatch(
      new RegExp(`^ws1\\.23\\.${epic}\\.${seq}\\.d[0-9a-f]{8}$`),
    );
    const details = h.server.runtime.db.sqlite
      .prepare(`EXPLAIN QUERY PLAN ${STATE_SEQS_SQL}`)
      .all(JSON.stringify([epic])) as { detail: string }[];
    expect(
      details.some((row) => /SEARCH events USING COVERING INDEX events_item/.test(row.detail)),
    ).toBe(true);
    expect(details.some((row) => /SCAN (events|items)\b/.test(row.detail))).toBe(false);
    const digestPlan = h.server.runtime.db.sqlite
      .prepare('EXPLAIN QUERY PLAN SELECT max(seq) FROM events WHERE project_key = ?')
      .all('RCP') as { detail: string }[];
    expect(
      digestPlan.some((row) =>
        /SEARCH events USING COVERING INDEX events_project/.test(row.detail),
      ),
    ).toBe(true);
  });

  it('does not treat a token from before a child closed as unchanged', async () => {
    const epic = await create('Closure parent');
    const old = stateToken(h.server.runtime.db, epic);
    const child = await create('Closure child', epic);
    h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(child);
    event(child, 'item.status_changed');
    const reply = expectOk(await h.call('get_context', { id: epic, known: old }));
    expect(reply.structured.unchanged).not.toBe(true);
  });

  it('returns a compact unchanged response for all three read tools', async () => {
    const epic = await create('Unchanged parent');
    const known = stateToken(h.server.runtime.db, epic);
    for (const [name, args] of [
      ['get_context', { id: epic }],
      ['get_item', { id: epic }],
    ] as const) {
      const reply = expectOk(await h.call(name, { ...args, known }));
      expect(reply.structured.unchanged).toBe(true);
      expect(reply.text).toBe(`unchanged since ${known}`);
      expect(tokens(reply.text)).toBeLessThan(20);
    }
    const digest = expectOk(await h.call('get_digest', { project: 'RCP' }));
    const digestToken = digest.structured.token as string;
    const repeated = expectOk(await h.call('get_digest', { project: 'RCP', known: digestToken }));
    expect(repeated.structured.unchanged).toBe(true);
    expect(repeated.text).toBe(`unchanged since ${digestToken}`);
    expect(tokens(repeated.text)).toBeLessThan(20);
  });

  it.each([
    ['malformed', 'garbage'],
    ['malformed', ''],
    ['malformed', 'x'.repeat(300)],
    ['foreign', 'ws1.18.RCP-999.1'],
    ['old_definition', 'ws1.17.$id.1'],
    ['old_definition', 'ws1.18.$id.1'],
    ['old_definition', 'ws1.19.$id.1'],
    ['old_definition', 'ws1.16.$id.1'],
    ['old_definition', 'ws1.15.$id.1'],
    ['old_definition', 'ws1.1.$id.1'],
    ['old_definition', 'ws1.4.$id.1'],
    ['old_definition', 'ws1.5.$id.1'],
    ['old_definition', 'ws1.6.$id.1'],
    ['old_definition', 'ws1.7.$id.1'],
    ['old_definition', 'ws1.8.$id.1'],
    ['old_definition', 'ws1.9.$id.1'],
    ['old_definition', 'ws1.10.$id.1'],
    ['old_definition', 'ws1.11.$id.1'],
    ['old_definition', 'ws1.12.$id.1'],
    ['old_definition', 'ws1.13.$id.1'],
    ['old_definition', 'ws1.14.$id.1'],
    ['future', 'ws1.23.$id.999999999'],
  ])('returns a full bundle and a %s rejection for %s', async (reason, supplied) => {
    const epic = await create('Rejected parent');
    const known = supplied.replace('$id', epic);
    for (const [name, args, fullKey] of [
      ['get_context', { id: epic }, 'context'],
      ['get_item', { id: epic }, 'item'],
    ] as const) {
      const reply = expectOk(await h.call(name, { ...args, known }));
      expect(reply.structured.unchanged).not.toBe(true);
      expect(reply.structured.known_rejected).toBe(reason);
      expect(reply.structured[fullKey]).toBeDefined();
      expect(reply.text).toContain(`token ${reply.structured.token}`);
    }
    const digestKnown = supplied.replace('$id', 'RCP');
    const digest = expectOk(await h.call('get_digest', { project: 'RCP', known: digestKnown }));
    expect(digest.structured.known_rejected).toBe(reason);
    expect(digest.structured.project).toBe('RCP');
  });

  it('returns only workflow state and changed ticket rows for a status transition', async () => {
    const epic = await create('Delta parent');
    const child = await create('Delta child', epic);
    const known = stateToken(h.server.runtime.db, epic);
    h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(child);
    event(child, 'item.status_changed');
    for (const name of ['get_context', 'get_item'] as const) {
      const reply = expectOk(await h.call(name, { id: epic, known }));
      expect(Object.keys(reply.structured).sort()).toEqual([
        'changed_tickets',
        'token',
        'workflow_state',
      ]);
      expect(reply.structured.changed_tickets as { id: string; status: string }[]).toMatchObject([
        { id: child, status: 'ready' },
      ]);
      expect(reply.structured.token).not.toBe(known);
    }
  });

  it('returns a workflow-only delta when the epic itself moves', async () => {
    const epic = await create('Own status parent');
    const known = stateToken(h.server.runtime.db, epic);
    h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    event(epic, 'item.status_changed');
    const reply = expectOk(await h.call('get_context', { id: epic, known }));
    expect(reply.structured.changed_tickets).toEqual([]);
    expect(reply.structured.workflow_state).toBeDefined();
    expect(reply.structured.context).toBeUndefined();
  });

  it('returns the full bundle after another kind of change', async () => {
    const epic = await create('Other change parent');
    const known = stateToken(h.server.runtime.db, epic);
    // DKT-571: a note is a part of its own; an edit to the item is read in full.
    event(epic, 'item.updated');
    const reply = expectOk(await h.call('get_context', { id: epic, known }));
    expect(reply.structured.context).toBeDefined();
    expect(reply.structured.workflow_state).toBeUndefined();
    expect(reply.structured.unchanged).not.toBe(true);
    expect(reply.structured.token).not.toBe(known);
  });

  it('reuses the digest cursor for a known project token', async () => {
    const epic = await create('Digest delta parent');
    const first = expectOk(await h.call('get_digest', { project: 'RCP' }));
    const known = first.structured.token as string;
    event(epic, 'note.added');
    const reply = expectOk(await h.call('get_digest', { project: 'RCP', known }));
    expect(reply.structured.unchanged).not.toBe(true);
    // The token is `ws1.<version>.<project>.<seq>.r<roadmap revision>` (DKT-301).
    expect(reply.structured.since).toBe(/\.(\d+)\.r\d+$/.exec(known)![1]);
    expect(reply.structured.token).not.toBe(known);
  });

  it('rejects a pruned token and does not mutate the database on a known read', async () => {
    const epic = await create('Pruned parent');
    const known = stateToken(h.server.runtime.db, epic);
    const seq = Number(/\.(\d+)\.d[0-9a-f]{8}$/.exec(known)![1]);
    const sql = h.server.runtime.db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    sql
      .prepare('INSERT INTO settings (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run('orca_audit_lifecycle_v1', JSON.stringify({ pruned_through_seq: seq }), now, now);
    const changes = () => (sql.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();
    const reply = expectOk(await h.call('get_item', { id: epic, known }));
    expect(reply.structured.known_rejected).toBe('pruned');
    expect(reply.structured.item).toBeDefined();
    expect(changes()).toBe(before);
  });

  it('batches token queries once per populated search page', async () => {
    await h.close();
    h = await startHarness({ stress: true });
    const sql = h.server.runtime.db.sqlite;
    const original = sql.prepare.bind(sql);
    let calls = 0;
    const spy = vi.spyOn(sql, 'prepare').mockImplementation((query: string) => {
      if (query === STATE_SEQS_SQL) calls++;
      return original(query);
    });
    try {
      const page = expectOk(await h.call('search_items', { project: 'STR', limit: 50 }));
      expect((page.structured.items as unknown[]).length).toBe(50);
      expect(calls).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

// ---- DKT-301 task 2: a roadmap change invalidates the digest token (FR-005) ----

const T0 = '2026-12-08T00:00:00.000Z';

/** The frozen `dkt-301-s2-frozen-v1` ranks: DKT-1, GF-1, DKT-2, GF-2, DKT-3, GF-3 (see digest.test.ts). */
function buildRoadmapFixture() {
  const db = h.server.runtime.db;
  insertProject(db, 'DKT');
  insertProject(db, 'GF');
  const epic = (
    id: string,
    o: { status?: string; producer?: string; pin?: boolean; plan?: boolean } = {},
  ) =>
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'fixture.import', args: { id } },
      (w) => {
        const status = o.status ?? 'planning';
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
          ...(o.plan === false ? {} : { type_info: { planning_request: { at: T0 } } }),
          ...(o.producer ? { producer: o.producer, producer_at: T0 } : {}),
          ...(o.pin ? { status_pin: status, status_pin_at: T0, status_pin_by: 'owner' } : {}),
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
  epic('DKT-1', { pin: true });
  epic('GF-1');
  epic('DKT-2');
  epic('GF-2', { producer: 'gf-producer' });
  epic('DKT-3');
  epic('GF-3');
  epic('GF-4', { status: 'inbox', plan: false });
  db.sqlite
    .prepare(
      `INSERT INTO links (id, from_id, to_id, type, satisfied_when, created_by, version, created_at, updated_at)
       VALUES ('lnk_a', 'GF-2', 'GF-1', 'blocks', 'done', 'owner', 1, ?, ?)`,
    )
    .run(T0, T0);
  db.sqlite
    .prepare(
      `INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at)
       VALUES ('q_DKT-2', 'DKT-2', 'Which way?', 'agent', ?, ?)`,
    )
    .run(T0, T0);
}

/** An owner change to an epic, with the event the digest token follows. */
function changeEpic(id: string, set: Record<string, unknown>) {
  h.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'fixture.change', args: { id } },
    (w) => {
      const inverse = w.update('items', id, set);
      w.event({
        type: 'item.updated',
        item_id: id,
        project_key: id.split('-')[0],
        summary: `${id} changed`,
        inverse: [inverse],
      });
    },
  );
}

async function reorderBefore(epic: string, before: string) {
  const boot = await h.server.request('/api/bootstrap');
  const csrf = parseSetCookies(boot).docket_csrf!.value;
  const headers = {
    'content-type': 'application/json',
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    cookie: `docket_csrf=${csrf}`,
    'x-docket-csrf': csrf,
  };
  const now = (await (await h.server.request('/api/roadmap')).json()) as { revision: number };
  const res = await h.server.request('/api/roadmap/reorder', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      expected_revision: now.revision,
      epic_id: epic,
      before_id: before,
    }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

const digestOf = async (project: string, known?: string) =>
  expectOk(await h.call('get_digest', { project, ...(known ? { known } : {}) })).structured as {
    unchanged?: true;
    known_rejected?: string;
    token: string;
    since?: string | null;
    next_to_start?: { id: string; rank: number; reason: string } | null;
  };

describe('DKT-301 digest known token follows the roadmap', () => {
  beforeEach(async () => {
    await h.close();
    h = await startHarness({ seed: false });
    buildRoadmapFixture();
  });

  it('carries the roadmap revision, and an untouched roadmap still answers unchanged', async () => {
    const first = await digestOf('DKT');
    expect(first.token).toMatch(/^ws1\.\d+\.DKT\.\d+\.r\d+$/);
    expect(first.next_to_start).toEqual({ id: 'DKT-3', rank: 5, reason: 'needs a producer' });
    const again = await digestOf('DKT', first.token);
    expect(again.unchanged).toBe(true);
    expect(again.token).toBe(first.token);
  });

  it.each([
    ['a producer is added', 'DKT-3', { producer: 'dkt-producer', producer_at: T0 }, null],
    ['an owner hold is lifted', 'DKT-1', { status_pin: null, status_pin_at: null }, 1],
    ['an epic is archived', 'DKT-3', { archived_at: T0 }, null],
  ])('does not answer unchanged after %s', async (_name, id, set, rank) => {
    const first = await digestOf('DKT');
    changeEpic(id, set);
    const reply = await digestOf('DKT', first.token);
    expect(reply.unchanged).not.toBe(true);
    expect(reply.known_rejected).toBeUndefined();
    expect(reply.token).not.toBe(first.token);
    expect(reply.next_to_start?.rank ?? null).toBe(rank);
  });

  it('does not answer unchanged for either project after a reorder written under one', async () => {
    const dkt = await digestOf('DKT');
    const gf = await digestOf('GF');
    expect(gf.next_to_start).toEqual({ id: 'GF-3', rank: 6, reason: 'needs a producer' });
    // GF-3 before DKT-3: the order is now ... GF-2, GF-3, DKT-3. The event is the moved
    // epic's (GF), so DKT's project events did not change at all.
    const eventsOf = (key: string) =>
      (
        h.server.runtime.db.sqlite
          .prepare('SELECT coalesce(max(seq), 0) AS n FROM events WHERE project_key = ?')
          .get(key) as { n: number }
      ).n;
    const dktSeq = eventsOf('DKT');
    await reorderBefore('GF-3', 'DKT-3');
    expect(eventsOf('DKT')).toBe(dktSeq);
    const dktAfter = await digestOf('DKT', dkt.token);
    expect(dktAfter.unchanged).not.toBe(true);
    expect(dktAfter.known_rejected).toBeUndefined();
    expect(dktAfter.next_to_start).toEqual({ id: 'DKT-3', rank: 6, reason: 'needs a producer' });
    const gfAfter = await digestOf('GF', gf.token);
    expect(gfAfter.unchanged).not.toBe(true);
    expect(gfAfter.next_to_start).toEqual({ id: 'GF-3', rank: 5, reason: 'needs a producer' });
    // The new token is current again.
    expect((await digestOf('DKT', dktAfter.token)).unchanged).toBe(true);
  });

  it('does not answer unchanged when a blocker in another project changes the suggestion (review)', async () => {
    // GF-4 (an Inbox epic in GF) blocks DKT-3, so DKT has no eligible epic: DKT-1 is pinned,
    // DKT-2 waits on the owner, DKT-3 is blocked. The link and every event below belong to
    // GF or to nobody, so DKT's own project events and the roadmap revision never move.
    h.server.runtime.db.sqlite
      .prepare(
        `INSERT INTO links (id, from_id, to_id, type, satisfied_when, created_by, version, created_at, updated_at)
         VALUES ('lnk_x', 'GF-4', 'DKT-3', 'blocks', 'done', 'owner', 1, ?, ?)`,
      )
      .run(T0, T0);
    const needsYouNext = async (scope: string) =>
      (
        (await (await h.server.request(`/api/needs-you?scope=${scope}`)).json()) as {
          next_to_start?: unknown;
        }
      ).next_to_start;
    const first = await digestOf('DKT');
    expect(first.next_to_start).toBeNull();
    expect(await needsYouNext('DKT')).toBeNull();
    expect((await digestOf('DKT', first.token)).unchanged).toBe(true);

    const eventsOf = (key: string) =>
      (
        h.server.runtime.db.sqlite
          .prepare('SELECT coalesce(max(seq), 0) AS n FROM events WHERE project_key = ?')
          .get(key) as { n: number }
      ).n;
    const dktSeq = eventsOf('DKT');
    const revision = (
      h.server.runtime.db.sqlite
        .prepare('SELECT revision FROM roadmap_revision WHERE id = 1')
        .get() as {
        revision: number;
      }
    ).revision;
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'fixture.move', args: { id: 'GF-4' } },
      (w) => {
        const inverse = manualStatusMove(w, 'GF-4', 'done');
        w.event({
          type: 'item.status_changed',
          item_id: 'GF-4',
          project_key: 'GF',
          summary: 'GF-4 moved to done',
          inverse: [inverse],
        });
      },
    );
    expect(eventsOf('DKT')).toBe(dktSeq);
    expect(
      (
        h.server.runtime.db.sqlite
          .prepare('SELECT revision FROM roadmap_revision WHERE id = 1')
          .get() as {
          revision: number;
        }
      ).revision,
    ).toBe(revision);

    const after = await digestOf('DKT', first.token);
    expect(after.unchanged).not.toBe(true);
    expect(after.known_rejected).toBeUndefined();
    expect(after.token).not.toBe(first.token);
    expect(after.next_to_start).toEqual({ id: 'DKT-3', rank: 5, reason: 'needs a producer' });
    // Digest and Needs You agree, and the new token is current again.
    expect(await needsYouNext('DKT')).toEqual(after.next_to_start);
    expect((await digestOf('DKT', after.token)).unchanged).toBe(true);
    // The token stays valid across the link going away, and does not read as a rejection.
    h.server.runtime.db.sqlite.prepare("DELETE FROM links WHERE id = 'lnk_x'").run();
    const unlinked = await digestOf('DKT', after.token);
    expect(unlinked.known_rejected).toBeUndefined();
    expect(unlinked.unchanged).not.toBe(true);
  });

  it('cannot prove a token from before the revision suffix unchanged, and rejects nothing', async () => {
    const first = await digestOf('DKT');
    const old = first.token.replace(/\.r\d+$/, '');
    const reply = await digestOf('DKT', old);
    expect(reply.unchanged).not.toBe(true);
    expect(reply.known_rejected).toBeUndefined();
    expect(reply.token).toBe(first.token);
  });

  it('still rejects a malformed, foreign or future suffixed token', async () => {
    const first = await digestOf('DKT');
    const seq = first.token.match(/\.(\d+)\.r\d+$/)![1]!;
    expect((await digestOf('DKT', `${first.token}x`)).known_rejected).toBe('malformed');
    expect((await digestOf('DKT', first.token.replace('.DKT.', '.GF.'))).known_rejected).toBe(
      'foreign',
    );
    expect(
      (await digestOf('DKT', first.token.replace(`.${seq}.r`, `.${Number(seq) + 999}.r`)))
        .known_rejected,
    ).toBe('future');
  });
});
