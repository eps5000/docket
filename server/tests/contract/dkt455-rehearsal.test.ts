import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';
import { createRuntime } from '../../src/runtime.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer } from '../integration/harness.js';
// The same JavaScript file is copied into the offline rehearsal image.
// @ts-expect-error The CLI module has no TypeScript declaration.
import {
  audit,
  preservedBeforeMigration,
  rehearse,
  snapshot,
} from '../../../tools/dkt455-cutover-rehearsal.mjs';

const at = '2026-11-14T12:00:00.000Z';
const clone = <T>(value: T): T => structuredClone(value);

describe('DKT-455 offline cutover rehearsal', () => {
  it('runs the real route and dispatcher on a seeded copy, preserving all existing rows', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'dkt455-rehearsal-'));
    try {
      const server = createTestServer({ dataDir: folder });
      const sql = server.runtime.db.sqlite;
      insertProject(server.runtime.db, 'RCP');
      insertItem(server.runtime.db, { id: 'RCP-1', status: 'progress' });
      sql.prepare("UPDATE items SET type='Epic',producer='producer' WHERE id='RCP-1'").run();
      insertItem(server.runtime.db, { id: 'RCP-2', status: 'ready' });
      insertItem(server.runtime.db, { id: 'RCP-3', status: 'ready' });
      sql.prepare("UPDATE items SET epic_id='RCP-1' WHERE id IN ('RCP-2','RCP-3')").run();
      sql
        .prepare(
          'UPDATE worker_settings SET role_agents_json=\'{"implementer":"codex"}\' WHERE project_key=\'RCP\'',
        )
        .run();
      sql
        .prepare(
          "INSERT INTO worker_machines (id,name,kind,state,sort) VALUES ('wm_local','This PC','local','ready',0)",
        )
        .run();
      sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?,?)",
        )
        .run(at, '2026-11-14T13:00:00.000Z', at, at);
      sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES ('run_orca','RCP-2','codex','worker',1,'open',?,'report',?,?,?)",
        )
        .run(at, '2026-11-14T13:00:00.000Z', at, at);
      await server.cleanup();
      const file = join(folder, 'docket.db');
      const result = await rehearse(file, 'RCP', at, {
        Database,
        createRuntime,
        createApp,
        runDispatcherPass,
      });
      expect(result.status, JSON.stringify(result.rules)).toBe('pass');
      expect(
        result.tables.find((table: { table: string }) => table.table === 'runs'),
      ).toMatchObject({ before: 2, after: 2 });
      expect(
        result.tables.find((table: { table: string }) => table.table === 'dispatches'),
      ).toMatchObject({ before: 0, after: 1 });
      const db = new Database(file, { readonly: true });
      try {
        expect(
          db.prepare("SELECT started_by FROM worker_settings WHERE project_key='RCP'").get(),
        ).toEqual({ started_by: 'orca' });
        expect(db.prepare('SELECT item_id FROM dispatches').all()).toEqual([{ item_id: 'RCP-3' }]);
      } finally {
        db.close();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('fails separately for erased data, wrong dispatches, switch-back starts and new unrelated rows', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE projects (key TEXT PRIMARY KEY);
        CREATE TABLE runs (id TEXT PRIMARY KEY, item_id TEXT, state TEXT, is_lead INTEGER, lease_expires_at TEXT);
        CREATE TABLE documents (id TEXT PRIMARY KEY);
        CREATE TABLE document_versions (id TEXT PRIMARY KEY);
        CREATE TABLE events (seq INTEGER PRIMARY KEY, type TEXT, project_key TEXT, item_id TEXT);
        CREATE TABLE worker_settings (project_key TEXT PRIMARY KEY, started_by TEXT);
        CREATE TABLE idempotency (id TEXT PRIMARY KEY, key TEXT, client TEXT);
        CREATE TABLE dispatches (id TEXT PRIMARY KEY, project_key TEXT, item_id TEXT, requested_by TEXT);
        CREATE TABLE shared_part_leases (id TEXT PRIMARY KEY);
        CREATE TABLE items (id TEXT PRIMARY KEY);
        INSERT INTO projects VALUES ('RCP');
        INSERT INTO projects VALUES ('OTH');
        INSERT INTO runs VALUES ('run_open','RCP-2','open',1,'2026-11-14T13:00:00Z');
        INSERT INTO documents VALUES ('doc');
        INSERT INTO document_versions VALUES ('dv');
        INSERT INTO events VALUES (1,'run.activity','RCP','RCP-2');
        INSERT INTO worker_settings VALUES ('RCP','orca');
        INSERT INTO worker_settings VALUES ('OTH','orca');
        INSERT INTO dispatches VALUES ('dp_old','RCP','RCP-2','docket');
        INSERT INTO shared_part_leases VALUES ('lease');
        INSERT INTO items VALUES ('RCP-2');`);
      const before = snapshot(db);
      const docket = clone(before),
        orca = clone(before);
      docket.get('worker_settings').rows[0].started_by = 'docket';
      orca
        .get('idempotency')
        .rows.push(
          { id: 'idem_docket', key: 'dkt455-docket-1', client: 'owner' },
          { id: 'idem_orca', key: 'dkt455-orca-2', client: 'owner' },
        );
      const expectFailure = (mutate: (a: typeof docket, b: typeof orca) => void, rule: string) => {
        const a = clone(docket),
          b = clone(orca);
        mutate(a, b);
        expect(audit(before, a, b, 'RCP').rules).toEqual(
          expect.arrayContaining([expect.objectContaining({ rule })]),
        );
      };
      expect(audit(before, docket, orca, 'RCP').status).toBe('pass');
      const migratedWithDamage = clone(before);
      migratedWithDamage.get('runs').rows[0].state = 'failed';
      expect(preservedBeforeMigration(before, migratedWithDamage)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: 'migration_preserved', table: 'runs' }),
        ]),
      );
      for (const table of [
        'projects',
        'runs',
        'documents',
        'document_versions',
        'events',
        'shared_part_leases',
      ])
        expectFailure((_a, b) => {
          const row = b.get(table).rows[0];
          row[Object.keys(row)[0]!] = 'changed';
        }, 'preserved');
      expectFailure((a, b) => {
        const row = { id: 'dp_bad', project_key: 'RCP', item_id: 'RCP-2', requested_by: 'docket' };
        a.get('dispatches').rows.push(row);
        b.get('dispatches').rows.push(row);
      }, 'open_run');
      expectFailure((a, b) => {
        const row = {
          id: 'dp_other',
          project_key: 'OTH',
          item_id: 'RCP-3',
          requested_by: 'docket',
        };
        a.get('dispatches').rows.push(row);
        b.get('dispatches').rows.push(row);
      }, 'dispatch_project');
      expectFailure((_a, b) => {
        b.get('dispatches').rows.push({
          id: 'dp_late',
          project_key: 'RCP',
          item_id: 'RCP-3',
          requested_by: 'docket',
        });
      }, 'switch_back');
      expectFailure((_a, b) => {
        b.get('worker_settings').rows[0].started_by = 'docket';
      }, 'settings');
      expectFailure((_a, b) => {
        b.get('worker_settings').rows[1].started_by = 'docket';
      }, 'settings_scope');
      expectFailure((_a, b) => {
        b.get('dispatches').rows[0].id = 'changed';
      }, 'dispatch_preserved');
      expectFailure((_a, b) => {
        b.get('items').rows[0].id = 'changed';
      }, 'changed_rows');
      expectFailure((_a, b) => {
        b.get('idempotency').rows[0].key = 'wrong';
      }, 'route_receipts');
      expectFailure((_a, b) => {
        b.get('items').rows.push({ id: 'RCP-3' });
      }, 'new_rows');
      expectFailure((_a, b) => {
        b.get('events').rows.push({ seq: 2, type: 'wrong', project_key: 'RCP', item_id: 'RCP-2' });
      }, 'event_scope');
    } finally {
      db.close();
    }
  });
});
