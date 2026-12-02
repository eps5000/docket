// Synthetic Gameflow report sample, applied only after the e2e disposable-volume guard.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Docker executes this fixture as CommonJS.
const Database = require('/app/server/node_modules/better-sqlite3');
const db = new Database('/data/docket.db');
const now = new Date().toISOString();
const t = (m) => new Date(Date.UTC(2026, 10, 30, 12, m)).toISOString();
db.transaction(() => {
  if (db.prepare("SELECT 1 FROM items WHERE id = 'GF-1'").get()) return;
  db.prepare(
    "INSERT INTO projects (id,key,name,short_name,color,next_seq,default_satisfied_when,version,created_at,updated_at) VALUES ('prj_GF','GF','Gameflow','GF','#3b5bdb',2,'done',1,?,?)",
  ).run(now, now);
  db.prepare(
    "INSERT INTO items (id,project_key,type,title,status,priority,description_md,outcome_md,version,created_at,updated_at,closed_at) VALUES ('GF-1','GF','Implementation','Controlled card editor sample','done',2,'','',1,?,?,?)",
  ).run(t(0), now, t(20));
  const event = db.prepare(
    "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id) VALUES (?,'system','GF','GF-1',?,?,?,?)",
  );
  event.run(
    t(0),
    'item.status_changed',
    'GF-1 Ready',
    JSON.stringify({ status: { old: 'planning', new: 'ready' } }),
    'sample_ready',
  );
  event.run(
    t(2),
    'run.activity_declared',
    'GF-1 waiting for CI',
    JSON.stringify({ run_id: 'run_sample', phase: 'ci', own_session: true, due_at: t(12) }),
    'sample_wait',
  );
  event.run(
    t(20),
    'item.status_changed',
    'GF-1 Done',
    JSON.stringify({ status: { old: 'progress', new: 'done' } }),
    'sample_done',
  );
  const record = db.prepare(
    'INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  for (const [n, link] of ['ticket', 'overhead', 'unlinked'].entries())
    record.run(
      `sample_${n}`,
      'GF',
      link === 'ticket' ? 'GF-1' : null,
      link,
      'codex',
      `sample_session_${n}`,
      t(4 + n),
      link === 'overhead' ? 'c:/coordinator' : 'c:/sample',
      'sample-model',
      10,
      20,
      30,
      0,
      40,
      now,
    );
  const setting = db.prepare(
    'INSERT INTO settings (key,value,created_at,updated_at) VALUES (?,?,?,?) ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
  );
  setting.run(
    'usage_source',
    JSON.stringify({
      enabled: true,
      coordinator_folders: [{ project: 'GF', path: 'c:/coordinator' }],
    }),
    now,
    now,
  );
  setting.run(
    'usage_helper_pass',
    JSON.stringify({
      at: now,
      state: 'complete',
      coverage_start_at: '2026-11-30T00:00:00.000Z',
      backlog_files: 0,
    }),
    now,
    now,
  );
})();
db.close();
