import { afterEach, describe, expect, it } from 'vitest';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertItem, insertProject } from '../helpers.js';

let server: TestServer;
afterEach(async () => {
  await server?.cleanup();
});

function setup() {
  server = createTestServer();
  const db = server.runtime.db.sqlite;
  for (const project of ['AAA', 'BBB']) insertProject(server.runtime.db, project);
  insertItem(server.runtime.db, { id: 'AAA-1', project: 'AAA', status: 'progress' });
  insertItem(server.runtime.db, { id: 'BBB-1', project: 'BBB', status: 'progress' });
  db.prepare("UPDATE items SET type = 'Bug', regression_gate = 1 WHERE id = 'AAA-1'").run();
  const at = server.clock.now().toISOString();
  const expired = new Date(server.clock.now().getTime() - 1_000).toISOString();
  const addRun = db.prepare(
    `INSERT INTO runs
      (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at)
     VALUES (?,?,'codex','worker',1,'open',?,'session',?,?,?)`,
  );
  addRun.run('run_bad', 'AAA-1', at, expired, at, at);
  addRun.run('run_good', 'BBB-1', at, expired, at, at);
  return db;
}

describe('DKT-545 expiry isolation', () => {
  it('releases a claimed Bug with no regression line and a claim in another project', () => {
    const db = setup();
    const pass = sweepOnce(server.runtime);
    expect(pass.interrupted).toEqual(['run_bad', 'run_good']);
    expect(db.prepare("SELECT state FROM runs WHERE id = 'run_bad'").get()).toMatchObject({
      state: 'interrupted',
    });
    expect(db.prepare("SELECT state FROM runs WHERE id = 'run_good'").get()).toMatchObject({
      state: 'interrupted',
    });
    expect(db.prepare("SELECT status FROM items WHERE id = 'AAA-1'").get()).toMatchObject({
      status: 'ready',
    });
    expect(db.prepare("SELECT status FROM items WHERE id = 'BBB-1'").get()).toMatchObject({
      status: 'ready',
    });
  });
});
