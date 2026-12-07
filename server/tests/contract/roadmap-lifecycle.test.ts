import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../../src/db/client.js';
import { undoMutation } from '../../src/domain/undo.js';
import { OWNER_ACTOR, WritePath } from '../../src/domain/write.js';
import { manualStatusMove } from '../../src/domain/workflow/transitions.js';
import { createTestDb, insertProject, type TestDb } from '../helpers.js';
import {
  ORIGIN,
  createTestServer,
  parseSetCookies,
  type TestServer,
} from '../integration/harness.js';
import { expectOk, startHarness } from './harness.js';

describe('roadmap lifecycle', () => {
  let t: TestDb;
  afterEach(() => t?.cleanup());

  function ranks() {
    return t.db.sqlite
      .prepare('SELECT epic_id, rank, promoted_inbox FROM roadmap_entries ORDER BY rank')
      .all();
  }
  function revision() {
    return (
      t.db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
        revision: number;
      }
    ).revision;
  }
  function createEpic(write: WritePath, id: string, status: string, imported = false) {
    return write.run(
      { actor: OWNER_ACTOR, operation: 'fixture.import', args: { id, status } },
      (w) => {
        const inverse = w.insert('items', {
          id,
          project_key: id.split('-')[0],
          type: 'Epic',
          title: id,
          description_md: '',
          outcome_md: '',
          status,
          priority: 2,
          imported,
          version: 1,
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
  function move(write: WritePath, id: string, status: string) {
    return write.run(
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

  async function ownerUndo(server: TestServer, mutationId: string) {
    const boot = await server.request('/api/bootstrap');
    const csrf = parseSetCookies(boot).docket_csrf!.value;
    return server.request(`/api/mutations/${mutationId}/undo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'sec-fetch-site': 'same-origin',
        cookie: `docket_csrf=${csrf}`,
        'x-docket-csrf': csrf,
      },
      body: '{}',
    });
  }

  it('appends imported and newly planned epics, removes and compacts close/Inbox, and journals actor plus before/after', () => {
    t = createTestDb();
    insertProject(t.db, 'DKT');
    insertProject(t.db, 'GF');
    const write = new WritePath({ db: t.db });
    createEpic(write, 'DKT-1', 'inbox');
    createEpic(write, 'GF-1', 'ready', true);
    createEpic(write, 'DKT-2', 'planning');
    expect(ranks()).toEqual([
      { epic_id: 'GF-1', rank: 1, promoted_inbox: 0 },
      { epic_id: 'DKT-2', rank: 2, promoted_inbox: 0 },
    ]);
    move(write, 'DKT-1', 'planning');
    expect(ranks()).toEqual([
      { epic_id: 'GF-1', rank: 1, promoted_inbox: 0 },
      { epic_id: 'DKT-2', rank: 2, promoted_inbox: 0 },
      { epic_id: 'DKT-1', rank: 3, promoted_inbox: 0 },
    ]);
    move(write, 'GF-1', 'done');
    expect(ranks()).toEqual([
      { epic_id: 'DKT-2', rank: 1, promoted_inbox: 0 },
      { epic_id: 'DKT-1', rank: 2, promoted_inbox: 0 },
    ]);
    move(write, 'DKT-1', 'inbox');
    expect(ranks()).toEqual([{ epic_id: 'DKT-2', rank: 1, promoted_inbox: 0 }]);
    const events = t.db.sqlite
      .prepare(
        `SELECT actor_kind, item_id, data FROM events
      WHERE json_extract(data, '$.roadmap') IS NOT NULL ORDER BY seq`,
      )
      .all() as {
      actor_kind: string;
      item_id: string;
      data: string;
    }[];
    expect(events.map((e) => e.item_id)).toEqual(['GF-1', 'DKT-2', 'DKT-1', 'GF-1', 'DKT-1']);
    expect(events.every((e) => e.actor_kind === 'owner')).toBe(true);
    expect(JSON.parse(events[3]!.data).roadmap).toMatchObject({ before: { rank: 1 }, after: null });
    expect(revision()).toBe(6);
  });

  it('Undo restores lifecycle order through the same writer and increments revision', () => {
    t = createTestDb();
    insertProject(t.db, 'DKT');
    const write = new WritePath({ db: t.db });
    createEpic(write, 'DKT-1', 'planning');
    const closed = move(write, 'DKT-1', 'canceled');
    expect(ranks()).toEqual([]);
    undoMutation(write, closed.mutation_id, OWNER_ACTOR);
    expect(ranks()).toEqual([{ epic_id: 'DKT-1', rank: 1, promoted_inbox: 0 }]);
    expect(revision()).toBe(4);
    const event = t.db.sqlite
      .prepare(`SELECT data FROM events WHERE json_extract(data, '$.undo_of') = ?`)
      .get(closed.mutation_id) as { data: string };
    expect(JSON.parse(event.data).roadmap).toMatchObject({ before: null, after: { rank: 1 } });
  });

  it('Undo restores a removed epic at its former global position after compaction', () => {
    t = createTestDb();
    insertProject(t.db, 'DKT');
    insertProject(t.db, 'GF');
    const write = new WritePath({ db: t.db });
    createEpic(write, 'DKT-1', 'planning');
    createEpic(write, 'GF-1', 'ready');
    createEpic(write, 'DKT-2', 'progress');
    const closed = move(write, 'GF-1', 'done');
    expect(ranks()).toEqual([
      { epic_id: 'DKT-1', rank: 1, promoted_inbox: 0 },
      { epic_id: 'DKT-2', rank: 2, promoted_inbox: 0 },
    ]);
    undoMutation(write, closed.mutation_id);
    expect(ranks()).toEqual([
      { epic_id: 'DKT-1', rank: 1, promoted_inbox: 0 },
      { epic_id: 'GF-1', rank: 2, promoted_inbox: 0 },
      { epic_id: 'DKT-2', rank: 3, promoted_inbox: 0 },
    ]);
  });

  it('rejects Undo after another global rank revision and leaves status and order unchanged', () => {
    t = createTestDb();
    insertProject(t.db, 'DKT');
    const write = new WritePath({ db: t.db });
    createEpic(write, 'DKT-1', 'planning');
    const closed = move(write, 'DKT-1', 'done');
    createEpic(write, 'DKT-2', 'ready');
    const before = ranks();
    const rev = revision();
    expect(() => undoMutation(write, closed.mutation_id)).toThrow(/roadmap order changed/);
    expect(ranks()).toEqual(before);
    expect(revision()).toBe(rev);
    expect(t.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get('DKT-1')).toEqual({
      status: 'done',
    });
  });

  it('owner Undo route restores a closed middle epic to its former global rank', async () => {
    const server = createTestServer({ log: () => {} });
    try {
      insertProject(server.runtime.db, 'DKT');
      insertProject(server.runtime.db, 'GF');
      const write = server.runtime.write;
      createEpic(write, 'DKT-1', 'planning');
      createEpic(write, 'GF-1', 'ready');
      createEpic(write, 'DKT-2', 'progress');
      const closed = move(write, 'GF-1', 'done');
      expect((await ownerUndo(server, closed.mutation_id)).status).toBe(200);
      expect(
        server.runtime.db.sqlite
          .prepare('SELECT epic_id, rank FROM roadmap_entries ORDER BY rank')
          .all(),
      ).toEqual([
        { epic_id: 'DKT-1', rank: 1 },
        { epic_id: 'GF-1', rank: 2 },
        { epic_id: 'DKT-2', rank: 3 },
      ]);
    } finally {
      await server.cleanup();
    }
  });

  it('owner Undo route refuses a stale roadmap revision without changing status or order', async () => {
    const server = createTestServer({ log: () => {} });
    try {
      insertProject(server.runtime.db, 'DKT');
      const write = server.runtime.write;
      createEpic(write, 'DKT-1', 'planning');
      const closed = move(write, 'DKT-1', 'done');
      createEpic(write, 'DKT-2', 'ready');
      const sql = server.runtime.db.sqlite;
      const before = sql.prepare('SELECT epic_id, rank FROM roadmap_entries ORDER BY rank').all();
      const revisionBefore = sql
        .prepare('SELECT revision FROM roadmap_revision WHERE id = 1')
        .get();
      expect((await ownerUndo(server, closed.mutation_id)).status).toBe(409);
      expect(sql.prepare('SELECT epic_id, rank FROM roadmap_entries ORDER BY rank').all()).toEqual(
        before,
      );
      expect(sql.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get()).toEqual(
        revisionBefore,
      );
      expect(sql.prepare('SELECT status FROM items WHERE id = ?').get('DKT-1')).toEqual({
        status: 'done',
      });
    } finally {
      await server.cleanup();
    }
  });

  it('keeps an owner-promoted Inbox position when planning starts, then clears the marker', () => {
    t = createTestDb();
    insertProject(t.db, 'DKT');
    const write = new WritePath({ db: t.db });
    createEpic(write, 'DKT-1', 'inbox');
    t.db.sqlite
      .prepare(
        `INSERT INTO roadmap_entries
      (epic_id,rank,promoted_inbox,committed_at,updated_at) VALUES ('DKT-1',1,1,?,?)`,
      )
      .run('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    const before = revision();
    const started = move(write, 'DKT-1', 'planning');
    expect(ranks()).toEqual([{ epic_id: 'DKT-1', rank: 1, promoted_inbox: 0 }]);
    expect(revision()).toBe(before + 1);
    undoMutation(write, started.mutation_id);
    expect(ranks()).toEqual([{ epic_id: 'DKT-1', rank: 1, promoted_inbox: 1 }]);
    expect(revision()).toBe(before + 2);
    move(write, 'DKT-1', 'planning');
    move(write, 'DKT-1', 'ready');
    expect(revision()).toBe(before + 3);
  });

  it('applies the lifecycle through the actual owner Start planning route and workflow writer', async () => {
    const h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    try {
      const epic = (
        expectOk(
          await h.call('create_item', {
            project: 'RCP',
            type: 'Epic',
            title: 'Roadmap start',
            status: 'inbox',
          }),
        ).structured.item as { id: string }
      ).id;
      const sql = h.server.runtime.db.sqlite;
      expect(
        sql.prepare('SELECT rank FROM roadmap_entries WHERE epic_id = ?').get(epic),
      ).toBeUndefined();
      const boot = await h.server.request('/api/bootstrap');
      const csrf = parseSetCookies(boot).docket_csrf!.value;
      const version = (
        sql.prepare('SELECT version FROM items WHERE id = ?').get(epic) as { version: number }
      ).version;
      const response = await h.server.request(`/api/items/${epic}/planning-request`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          'sec-fetch-site': 'same-origin',
          cookie: `docket_csrf=${csrf}`,
          'x-docket-csrf': csrf,
        },
        body: JSON.stringify({ expected_version: version }),
      });
      expect(response.status).toBe(200);
      expect(sql.prepare('SELECT rank FROM roadmap_entries WHERE epic_id = ?').get(epic)).toEqual({
        rank: 1,
      });
      const journal = sql
        .prepare(
          `SELECT actor_kind, data FROM events WHERE item_id = ?
        AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1`,
        )
        .get(epic) as { actor_kind: string; data: string };
      expect(journal.actor_kind).toBe('owner');
      expect(JSON.parse(journal.data).roadmap).toMatchObject({ before: null, after: { rank: 1 } });
    } finally {
      await h.close();
    }
  });

  it('keeps global rank and revision through restart and SQLite backup restore', async () => {
    t = createTestDb();
    insertProject(t.db, 'DKT');
    insertProject(t.db, 'GF');
    const write = new WritePath({ db: t.db });
    createEpic(write, 'DKT-1', 'planning');
    createEpic(write, 'GF-1', 'ready', true);
    const expected = ranks();
    const expectedRevision = revision();
    const backupPath = join(t.dir, 'backup.db');
    await t.db.sqlite.backup(backupPath);
    const reopened = openDb(t.db.path);
    const restored = openDb(backupPath);
    try {
      for (const db of [reopened, restored]) {
        expect(
          db.sqlite
            .prepare('SELECT epic_id, rank, promoted_inbox FROM roadmap_entries ORDER BY rank')
            .all(),
        ).toEqual(expected);
        expect(
          (
            db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
              revision: number;
            }
          ).revision,
        ).toBe(expectedRevision);
      }
    } finally {
      reopened.sqlite.close();
      restored.sqlite.close();
    }
  });
});
