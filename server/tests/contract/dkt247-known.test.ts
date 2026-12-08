import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    expect(before).toMatch(new RegExp(`^ws1\\.4\\.${epic}\\.\\d+$`));
    const seq = event(child);
    expect(stateToken(h.server.runtime.db, epic)).toBe(`ws1.4.${epic}.${seq}`);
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
    ['foreign', 'ws1.4.RCP-999.1'],
    ['old_definition', 'ws1.1.$id.1'],
    ['future', 'ws1.4.$id.999999999'],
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
    event(epic, 'note.added');
    const reply = expectOk(await h.call('get_context', { id: epic, known }));
    expect(reply.structured.context).toBeDefined();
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
    // `ws1.<definition>.<project>.<seq>.r<roadmap revision>` (DKT-301).
    expect(reply.structured.since).toBe(known.split('.')[3]);
    expect(reply.structured.token).not.toBe(known);
  });

  describe('DKT-301: the global roadmap revision in digest tokens', () => {
    const revision = () =>
      (
        h.server.runtime.db.sqlite
          .prepare('SELECT revision FROM roadmap_revision WHERE id = 1')
          .get() as { revision: number }
      ).revision;

    /** Two committed GF epics, and the owner's reorder of them (journaled under GF). */
    async function reorderInGf() {
      insertProject(h.server.runtime.db, 'GF');
      const ids: string[] = [];
      for (const title of ['GF first', 'GF second']) {
        const out = expectOk(
          await h.call('create_item', { project: 'GF', type: 'Epic', title, status: 'planning' }),
        );
        ids.push(itemId(out));
      }
      return async () => {
        const boot = await h.server.request('/api/bootstrap');
        const csrf = parseSetCookies(boot).docket_csrf!.value;
        const res = await h.server.request('/api/roadmap/reorder', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: ORIGIN,
            'sec-fetch-site': 'same-origin',
            cookie: `docket_csrf=${csrf}`,
            'x-docket-csrf': csrf,
          },
          body: JSON.stringify({
            expected_revision: revision(),
            epic_id: ids[1],
            before_id: ids[0],
          }),
        });
        expect(res.status).toBe(200);
      };
    }

    it('names the revision, and a reorder under another project makes the token stale', async () => {
      const reorder = await reorderInGf();
      const first = expectOk(await h.call('get_digest', { project: 'RCP' }));
      const known = first.structured.token as string;
      expect(known).toMatch(new RegExp(`^ws1\\.\\d+\\.RCP\\.\\d+\\.r${revision()}$`));
      expect(
        expectOk(await h.call('get_digest', { project: 'RCP', known })).structured.unchanged,
      ).toBe(true);
      const rcpEvents = () =>
        (
          h.server.runtime.db.sqlite
            .prepare("SELECT count(*) AS n FROM events WHERE project_key = 'RCP'")
            .get() as { n: number }
        ).n;
      const before = rcpEvents();
      await reorder();
      // Nothing was journaled under RCP, yet the token can't answer unchanged.
      expect(rcpEvents()).toBe(before);
      const reply = expectOk(await h.call('get_digest', { project: 'RCP', known }));
      expect(reply.structured.unchanged).not.toBe(true);
      expect(reply.structured.known_rejected).toBeUndefined();
      expect(reply.structured.since).toBe(known.split('.')[3]);
      expect(reply.structured).toHaveProperty('next_to_start');
      expect(reply.structured.token).toBe(
        `${known.slice(0, known.lastIndexOf('.'))}.r${revision()}`,
      );
    });

    it('never answers unchanged for a token without a revision, and rejects a future one', async () => {
      const token = expectOk(await h.call('get_digest', { project: 'RCP' })).structured
        .token as string;
      const legacy = token.slice(0, token.lastIndexOf('.'));
      const old = expectOk(await h.call('get_digest', { project: 'RCP', known: legacy }));
      expect(old.structured.unchanged).not.toBe(true);
      expect(old.structured.known_rejected).toBeUndefined();
      const future = expectOk(
        await h.call('get_digest', { project: 'RCP', known: `${legacy}.r${revision() + 1}` }),
      );
      expect(future.structured.known_rejected).toBe('future');
    });
  });

  it('rejects a pruned token and does not mutate the database on a known read', async () => {
    const epic = await create('Pruned parent');
    const known = stateToken(h.server.runtime.db, epic);
    const seq = Number(known.slice(known.lastIndexOf('.') + 1));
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
