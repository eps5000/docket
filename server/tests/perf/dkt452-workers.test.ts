/** DKT-452: the Workers read with 300 tickets of 20 runs each, beside 100,000 events. */
import { performance } from 'node:perf_hooks';
import { afterEach, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const LIMIT_MS = 200;
let s: TestServer | undefined;
afterEach(async () => s?.cleanup());

it('DKT-452 answers GET /api/workers within its limit at 300 tickets of 20 runs', async () => {
  s = createTestServer();
  const db = s.runtime.db;
  const sql = db.sqlite;
  const at = (hours: number) =>
    new Date(s!.clock.now().getTime() - hours * 3_600_000).toISOString();
  insertProject(db, 'RCP');
  sql.prepare("UPDATE worker_settings SET started_by='docket'").run();
  sql
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,slots,sort,state) VALUES ('wm_pc','This PC','local',4,0,'ready')",
    )
    .run();
  const run = sql.prepare(
    "INSERT INTO runs (id,item_id,client,is_lead,state,workspace,last_signal_at,last_signal_kind,created_at,updated_at) VALUES (?,?,'codex',1,?,?,?,'report',?,?)",
  );
  const dispatch = sql.prepare(
    "INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,created_at,ended_at,last_output) VALUES (?,'RCP',?,'implementer',?,'wm_pc','codex',?,'Ready','docket',?,?,?)",
  );
  const message = sql.prepare(
    "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES (?,?,'owner','Hi','delivered',?)",
  );
  const event = sql.prepare(
    "INSERT INTO events (at,actor_kind,type,item_id,project_key,summary,data,mutation_id) VALUES (?,'system','worker.updated',?,'RCP','Fixture','{}','mut_fixture')",
  );
  sql.transaction(() => {
    for (let e = 1; e <= 10; e++) insertItem(db, { id: `RCP-${e}`, status: 'progress' });
    sql.prepare("UPDATE items SET type='Epic'").run();
    for (let t = 0; t < 300; t++) {
      const id = `RCP-${100 + t}`;
      insertItem(db, { id, status: t % 2 ? 'ready' : 'progress' });
      sql.prepare('UPDATE items SET epic_id=? WHERE id=?').run(`RCP-${(t % 10) + 1}`, id);
      for (let r = 0; r < 20; r++) {
        const open = r === 19 && t % 2 === 0;
        const start = at(20 - r + 1);
        run.run(
          `run_${t}_${r}`,
          id,
          open ? 'open' : 'finished',
          `{"path":"C:/work/${id}","branch":"${id}"}`,
          start,
          start,
          start,
        );
        dispatch.run(
          `dp_${t}_${r}`,
          id,
          `run_${t}_${r}`,
          open ? 'working' : 'ended',
          start,
          open ? null : at(20 - r),
          'x'.repeat(4_000),
        );
        message.run(`msg_${t}_${r}`, `dp_${t}_${r}`, start);
      }
    }
    for (let n = 0; n < 100_000; n++) event.run(at(1), `RCP-${100 + (n % 300)}`);
  })();
  const times: number[] = [];
  let bytes = 0;
  for (let n = 0; n < 7; n++) {
    const start = performance.now();
    const response = await s.request('/api/workers');
    bytes = (await response.text()).length;
    times.push(performance.now() - start);
    expect(response.status).toBe(200);
  }
  times.sort((a, b) => a - b);
  console.log(
    `DKT-452 GET /api/workers: middle ${times[3]!.toFixed(0)} ms, range ${times[0]!.toFixed(0)}-${times[6]!.toFixed(0)} ms, ${(bytes / 1e6).toFixed(1)} MB`,
  );
  expect(bytes).toBeLessThan(1_000_000);
  expect(times[3]).toBeLessThan(LIMIT_MS);
});
