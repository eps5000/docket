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
  // DKT-168: linked PR and exact CI attempt facts in the same controlled window.
  db.prepare(
    "INSERT INTO items (id,project_key,type,title,status,priority,description_md,outcome_md,version,created_at,updated_at) VALUES ('GF-2','GF','Implementation','Related sample','planning',2,'','',1,?,?)",
  ).run(t(0), now);
  setting.run('github_connection', JSON.stringify({ enabled: true }), now, now);
  db.prepare(
    "INSERT INTO project_git (project_key,github_repo,branch_rule,created_at,updated_at) VALUES ('GF','acme/gameflow','warn',?,?)",
  ).run(now, now);
  const head = 'a'.repeat(40);
  const insertPr = db.prepare(
    'INSERT INTO github_prs (id,repo,number,title,head_branch,state,draft,head_sha,merged_at,ci,opened_at,remote_updated_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  const insertLink = db.prepare(
    'INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  );
  for (const [number, state, opened, merged] of [
    [1, 'merged', 1, 20],
    [2, 'open', 5, null],
    [3, 'closed', 7, null],
    [4, 'open', 8, null],
  ]) {
    const id = `acme/gameflow#${number}`;
    insertPr.run(
      id,
      'acme/gameflow',
      number,
      `PR ${number}`,
      `dev/GF-${number}`,
      state,
      0,
      head,
      merged === null ? null : t(merged),
      'pending',
      t(opened),
      state === 'closed' ? t(10) : now,
      now,
      now,
    );
    insertLink.run(`${id}|GF-1`, id, 'GF-1', 'primary', now, now);
  }
  insertLink.run('acme/gameflow#1|GF-2', 'acme/gameflow#1', 'GF-2', 'related', now, now);
  const fact = (run, attempt, outcome, terminal, created, first, last, complete = true) => ({
    phase: 'pr_head',
    run_id: run,
    attempt,
    head_sha: head,
    outcome,
    observed_at: now,
    ...(terminal === null ? {} : { terminal_at: t(terminal) }),
    ...(created === null ? {} : { created_at: t(created) }),
    jobs_complete: complete,
    jobs_observed_at: now,
    ...(first === null ? {} : { first_job_started_at: t(first) }),
    ...(last === null ? {} : { last_job_completed_at: t(last) }),
  });
  const snap = (attempts, missing = 'none') => ({
    head_sha: head,
    merged_sha: null,
    attempts,
    missing,
    observed_at: now,
  });
  const detail = {
    repos: { 'acme/gameflow': { last_sync_at: now, error: null } },
    delivery_ci_by_pr: {
      'acme/gameflow#1': snap([
        fact(101, 1, 'failed', 12, 2, 3, 11),
        fact(101, 2, 'passed', 18, null, 15, 17),
      ]),
      'acme/gameflow#2': snap([
        fact(102, 1, 'pending', null, 6, 8, null, false),
        fact(103, 1, 'skipped', 10, 7, null, null, false),
      ]),
      'acme/gameflow#3': snap([]),
      'acme/gameflow#4': snap([], 'ambiguous'),
    },
  };
  db.prepare(
    "INSERT INTO sync_sources (name,interval_ms,last_report_at,last_success_at,records_total,detail,created_at,updated_at) VALUES ('github',300000,?,?,4,?,?,?)",
  ).run(now, now, JSON.stringify(detail), now, now);
})();
db.close();
