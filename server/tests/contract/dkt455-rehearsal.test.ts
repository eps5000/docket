import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { dispatchState, planDispatch, runDispatcherPass } from '../../src/domain/dispatcher.js';
import { createRuntime } from '../../src/runtime.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer } from '../integration/harness.js';
// The same JavaScript file is copied into the offline rehearsal image.
// @ts-expect-error The CLI module has no TypeScript declaration.
import * as rehearsal from '../../../tools/dkt455-cutover-rehearsal.mjs';
const { audit, preservedBeforeMigration, rehearse, snapshot } = rehearsal;

const at = '2026-11-14T12:00:00.000Z';
const clone = <T>(value: T): T => structuredClone(value);

describe('DKT-455 offline cutover rehearsal', () => {
  it('leaves work for the switch-back pass and catches a forbidden late dispatch', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'dkt455-two-pass-'));
    try {
      const server = createTestServer({ dataDir: folder });
      const sql = server.runtime.db.sqlite;
      insertProject(server.runtime.db, 'RCP');
      insertProject(server.runtime.db, 'OTH');
      sql
        .prepare(
          'UPDATE worker_settings SET role_agents_json=\'{"implementer":"codex"}\',total_workers=2 WHERE project_key=\'RCP\'',
        )
        .run();
      sql.prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='OTH'").run();
      insertItem(server.runtime.db, { id: 'RCP-1', status: 'progress' });
      sql.prepare("UPDATE items SET type='Epic',producer='producer' WHERE id='RCP-1'").run();
      for (const id of ['RCP-2', 'RCP-3']) {
        insertItem(server.runtime.db, { id, status: 'ready' });
        sql.prepare('UPDATE items SET epic_id=? WHERE id=?').run('RCP-1', id);
      }
      sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)",
        )
        .run(at, at, at);
      sql
        .prepare(
          "INSERT INTO worker_machines (id,name,kind,state,sort,slots) VALUES ('wm_local','This PC','local','ready',0,1)",
        )
        .run();
      await server.cleanup();
      const file = join(folder, 'docket.db');
      const badFolder = join(folder, 'bad');
      mkdirSync(badFolder);
      const badFile = join(badFolder, 'docket.db');
      copyFileSync(file, badFile);
      const mutantFolder = join(folder, 'mutant');
      mkdirSync(mutantFolder);
      const mutantFile = join(mutantFolder, 'docket.db');
      copyFileSync(file, mutantFile);
      const deps = {
        Database,
        createRuntime,
        createApp,
        runDispatcherPass,
        dispatchState,
        planDispatch,
      };
      const good = await rehearse(file, 'RCP', at, deps);
      expect(good.status, JSON.stringify(good.rules)).toBe('pass');
      expect(good.counts).toMatchObject({ tickets_eligible: 2, dispatches_queued: 1 });
      let passes = 0;
      const spareSlot = await rehearse(badFile, 'RCP', at, {
        ...deps,
        runDispatcherPass: (
          write: typeof server.runtime.write,
          config: typeof server.runtime.config,
        ) => {
          passes++;
          if (passes === 2)
            write.db.sqlite.prepare("UPDATE worker_machines SET slots=2 WHERE id='wm_local'").run();
          const plan = runDispatcherPass(write, config);
          if (passes === 2)
            write.db.sqlite.prepare("UPDATE worker_machines SET slots=1 WHERE id='wm_local'").run();
          return plan;
        },
      });
      expect(passes).toBe(2);
      expect(spareSlot.status, JSON.stringify(spareSlot.rules)).toBe('pass');
      let mutantPasses = 0;
      const mutant = await rehearse(mutantFile, 'RCP', at, {
        ...deps,
        runDispatcherPass: (
          write: typeof server.runtime.write,
          config: typeof server.runtime.config,
        ) => {
          mutantPasses++;
          if (mutantPasses === 2) {
            // Simulate a planner ignoring Orca after switch-back, with space
            // to queue the remaining ticket.
            write.db.sqlite.prepare("UPDATE worker_machines SET slots=2 WHERE id='wm_local'").run();
            write.db.sqlite
              .prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'")
              .run();
          }
          const plan = runDispatcherPass(write, config);
          if (mutantPasses === 2)
            write.db.sqlite
              .prepare("UPDATE worker_settings SET started_by='orca' WHERE project_key='RCP'")
              .run();
          if (mutantPasses === 2)
            write.db.sqlite.prepare("UPDATE worker_machines SET slots=1 WHERE id='wm_local'").run();
          return plan;
        },
      });
      expect(mutantPasses).toBe(2);
      expect(mutant.rules).toEqual(
        expect.arrayContaining([expect.objectContaining({ rule: 'switch_back' })]),
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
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
          "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?,?)",
        )
        .run(at, '2026-11-14T13:00:00.000Z', at, at);
      sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES ('run_orca','RCP-2','codex','worker',1,'open',?,'report',?,?,?)",
        )
        .run(at, '2026-11-14T13:00:00.000Z', at, at);
      sql
        .prepare(
          "INSERT INTO idempotency (id,key,client,request_hash,response,expires_at,created_at,updated_at) VALUES (?,?, 'owner','fixture','{}',?,?,?)",
        )
        .run('idem_expired', 'expired-fixture', '2026-11-14T11:59:00.000Z', at, at);
      sql
        .prepare(
          "INSERT INTO idempotency (id,key,client,request_hash,response,expires_at,created_at,updated_at) VALUES (?,?, 'owner','fixture','{}',?,?,?)",
        )
        .run('idem_live', 'live-fixture', '2026-11-14T13:00:00.000Z', at, at);
      await server.cleanup();
      const file = join(folder, 'docket.db');
      const result = await rehearse(file, 'RCP', at, {
        Database,
        createRuntime,
        createApp,
        runDispatcherPass,
        dispatchState,
        planDispatch,
      });
      expect(result.status, JSON.stringify(result.rules)).toBe('pass');
      expect(
        result.tables.find((table: { table: string }) => table.table === 'runs'),
      ).toMatchObject({ before: 2, after: 2 });
      expect(
        result.tables.find((table: { table: string }) => table.table === 'dispatches'),
      ).toMatchObject({ before: 0, after: 1 });
      expect(result.local_machine_bootstrap).toMatchObject({ count: 1, status: 'pass' });
      expect(result.idempotency_expiry).toMatchObject({ expired: 1, missing: 1, status: 'pass' });
      expect(result.counts).toMatchObject({
        tickets_ready: 2,
        dispatches_queued: 1,
        tickets_with_open_lead: 2,
      });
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

  it('requires exactly the expired receipt ids to disappear and no receipt to change', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE idempotency (id TEXT PRIMARY KEY, key TEXT, client TEXT, expires_at TEXT);
        INSERT INTO idempotency VALUES ('idem_expired','expired-key','owner','2026-11-14T11:59:00.000Z');
        INSERT INTO idempotency VALUES ('idem_equal','equal-key','owner','2026-11-14T12:00:00.000Z');
        INSERT INTO idempotency VALUES ('idem_live','live-key','owner','2026-11-14T13:00:00.000Z');`);
      const before = snapshot(db);
      const docket = clone(before),
        orca = clone(before);
      const receipts = orca.get('idempotency').rows;
      for (const id of ['idem_expired', 'idem_equal'])
        receipts.splice(
          receipts.findIndex((row: { id: string }) => row.id === id),
          1,
        );
      expect(
        before.get('idempotency').rows.find((row: { id: string }) => row.id === 'idem_live').key,
      ).toBe('["idem_live"]');
      const evaluate = (rows: typeof receipts) =>
        audit(
          before,
          docket,
          new Map([['idempotency', { ...orca.get('idempotency'), rows }]]),
          'RCP',
          undefined,
          at,
        );
      const base = evaluate(receipts);
      expect(base.idempotency_expiry).toMatchObject({ expired: 2, missing: 2, status: 'pass' });
      const stillExpired = clone(receipts);
      stillExpired.push(
        clone(
          before.get('idempotency').rows.find((row: { id: string }) => row.id === 'idem_expired'),
        ),
      );
      expect(evaluate(stillExpired).rules).toEqual(
        expect.arrayContaining([expect.objectContaining({ rule: 'receipt_expiry_set' })]),
      );
      const missingLive = receipts.filter((row: { id: string }) => row.id !== 'idem_live');
      expect(evaluate(missingLive).rules).toEqual(
        expect.arrayContaining([expect.objectContaining({ rule: 'receipt_expiry_set' })]),
      );
      const changed = clone(receipts);
      changed[0].digest = 'changed';
      expect(evaluate(changed).rules).toEqual(
        expect.arrayContaining([expect.objectContaining({ rule: 'receipt_changed' })]),
      );
    } finally {
      db.close();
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
        CREATE TABLE worker_machines (id TEXT PRIMARY KEY, kind TEXT, project_key TEXT);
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
      docket
        .get('worker_settings')
        .rows.find((row: { project_key: string }) => row.project_key === 'RCP').started_by =
        'docket';
      orca.get('idempotency').rows.push(
        {
          id: 'idem_docket',
          key: '["idem_docket"]',
          receipt_key: 'dkt455-docket-1',
          client: 'owner',
        },
        {
          id: 'idem_orca',
          key: '["idem_orca"]',
          receipt_key: 'dkt455-orca-2',
          client: 'owner',
        },
      );
      const expectFailure = (mutate: (a: typeof docket, b: typeof orca) => void, rule: string) => {
        const a = clone(docket),
          b = clone(orca);
        mutate(a, b);
        expect(audit(before, a, b, 'RCP').rules).toEqual(
          expect.arrayContaining([expect.objectContaining({ rule })]),
        );
      };
      expect(
        audit(before, docket, orca, 'RCP').status,
        JSON.stringify(audit(before, docket, orca, 'RCP').rules),
      ).toBe('pass');
      expect(audit(before, docket, orca, 'RCP', { dispatches_queued: 0 }).status).toBe(
        'not_exercised',
      );
      const childBefore = clone(before),
        childDocket = clone(docket),
        childOrca = clone(orca);
      const childRun = {
        key: '["run_child"]',
        digest: 'child',
        item_id: 'RCP-3',
        state: 'open',
        is_lead: 0,
      };
      childBefore.get('runs').rows.push(childRun);
      childDocket.get('runs').rows.push(childRun);
      childOrca.get('runs').rows.push(childRun);
      const childDispatch = {
        key: '["dp_child"]',
        digest: 'dispatch',
        id: 'dp_child',
        project_key: 'RCP',
        item_id: 'RCP-3',
        requested_by: 'docket',
      };
      childDocket.get('dispatches').rows.push(childDispatch);
      childOrca.get('dispatches').rows.push(childDispatch);
      expect(audit(childBefore, childDocket, childOrca, 'RCP').status).toBe('pass');
      const migratedWithDamage = clone(before);
      migratedWithDamage.get('runs').rows[0].digest = 'damaged';
      expect(preservedBeforeMigration(before, migratedWithDamage)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: 'migration_preserved', table: 'runs' }),
        ]),
      );
      const startupWake = clone(before);
      startupWake.get('events').rows.push({
        key: '2',
        digest: 'wake',
        seq: 2,
        type: 'chat.updated',
        project_key: 'RCP',
        item_id: 'RCP-2',
      });
      expect(preservedBeforeMigration(before, startupWake)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: 'startup_new_rows', table: 'events' }),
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
        b
          .get('worker_settings')
          .rows.find((row: { project_key: string }) => row.project_key === 'RCP').started_by =
          'docket';
      }, 'settings');
      expectFailure((_a, b) => {
        b
          .get('worker_settings')
          .rows.find((row: { project_key: string }) => row.project_key === 'RCP').stable_digest =
          'settings-not-restored';
      }, 'settings_restored');
      expectFailure((_a, b) => {
        b
          .get('worker_settings')
          .rows.find((row: { project_key: string }) => row.project_key === 'OTH').started_by =
          'docket';
      }, 'settings_scope');
      expectFailure((_a, b) => {
        b.get('dispatches').rows[0].key = 'changed';
      }, 'dispatch_preserved');
      expectFailure((_a, b) => {
        b.get('items').rows[0].digest = 'changed';
      }, 'changed_rows');
      expectFailure((_a, b) => {
        b.get('idempotency').rows[0].receipt_key = 'wrong';
      }, 'route_receipts');
      expectFailure((_a, b) => {
        b.get('items').rows.push({ id: 'RCP-3' });
      }, 'new_rows');
      expectFailure((_a, b) => {
        b.get('worker_machines').rows.push({
          key: '["wm_bad"]',
          digest: 'bad',
          id: 'wm_bad',
          kind: 'box',
          project_key: 'RCP',
        });
      }, 'local_machine_bootstrap');
      expectFailure((_a, b) => {
        b.get('events').rows.push({ seq: 2, type: 'wrong', project_key: 'RCP', item_id: 'RCP-2' });
      }, 'event_scope');
    } finally {
      db.close();
    }
  });
});
