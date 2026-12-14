// Synthetic fixture only. Run with node --input-type=module - inside the local image.
import { openDb, migrateDb } from '/app/server/dist/db/client.js';

const events = Number(process.env.DKT455_SEED_EVENTS ?? '1000');
if (!Number.isInteger(events) || events < 1 || events > 1_000_000) throw new Error('events');
const db = openDb('/data/docket.db');
try {
  migrateDb(db);
  const at = '2026-11-14T12:00:00.000Z';
  db.sqlite
    .prepare(
      "INSERT INTO projects (id,key,name,short_name,color,next_seq,default_satisfied_when,version,created_at,updated_at) VALUES ('prj_RCP','RCP','Synthetic project','RCP','#3b5bdb',1,'done',1,?,?)",
    )
    .run(at, at);
  const item = db.sqlite.prepare(
    "INSERT INTO items (id,project_key,epic_id,type,title,description_md,outcome_md,status,priority,imported,version,created_at,updated_at) VALUES (?,?,?,?,?,'','',?,2,0,1,?,?)",
  );
  item.run('RCP-1', 'RCP', null, 'Epic', 'Synthetic epic', 'progress', at, at);
  item.run('RCP-2', 'RCP', 'RCP-1', 'Implementation', 'Synthetic held ticket', 'ready', at, at);
  item.run('RCP-3', 'RCP', 'RCP-1', 'Implementation', 'Synthetic free ticket', 'ready', at, at);
  db.sqlite.prepare("UPDATE items SET producer='producer' WHERE id='RCP-1'").run();
  const run = db.sqlite.prepare(
    "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES (?,?,?,?,1,'open',?,'session',?,?,?)",
  );
  run.run('run_epic', 'RCP-1', 'codex', 'producer', at, '2026-11-14T13:00:00.000Z', at, at);
  run.run('run_held', 'RCP-2', 'codex', 'worker', at, '2026-11-14T13:00:00.000Z', at, at);
  const receipt = db.sqlite.prepare(
    `INSERT INTO idempotency
     (id,key,client,request_hash,response,expires_at,created_at,updated_at)
     VALUES (?,?, 'owner','fixture','{}',?,?,?)`,
  );
  receipt.run(
    'idem_expired',
    'expired-fixture',
    '2026-11-14T11:59:00.000Z',
    '2026-11-13T11:00:00.000Z',
    '2026-11-13T11:00:00.000Z',
  );
  receipt.run('idem_live', 'live-fixture', '2026-11-14T13:00:00.000Z', at, at);
  const event = db.sqlite.prepare(
    "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,mutation_id) VALUES (?,'system','RCP',NULL,'seed.event','Synthetic event',?)",
  );
  db.sqlite.transaction(() => {
    for (let i = 0; i < events; i++) event.run(at, `mut_seed_${i}`);
  })();
  process.stdout.write(JSON.stringify({ events }) + '\n');
} finally {
  db.sqlite.close();
}
