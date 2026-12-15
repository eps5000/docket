import { afterEach, expect, it, vi } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { createTestDb, insertItem, insertProject, tempDir } from '../helpers.js';
import { flushDueWakes, reconcileDerivedWakes } from '../../src/domain/chat-wakes.js';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { queueTurn } from '../../src/domain/chat-turns.js';
import { producerWakeProblem } from '../../src/domain/needs-you-routing.js';
import { OWNER_ACTOR, SYSTEM_ACTOR, WritePath } from '../../src/domain/write.js';
import { seedFreshGithubSource } from '../contract/fresh-github-source.js';

let server: TestServer;
afterEach(async () => {
  if (server) await server.cleanup();
});

function setup(dataDir?: string) {
  server = createTestServer({ dataDir });
  const db = server.runtime.db.sqlite;
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'progress' });
  insertItem(server.runtime.db, { id: 'RCP-2', status: 'progress' });
  insertItem(server.runtime.db, { id: 'RCP-3', status: 'progress' });
  db.prepare("UPDATE items SET type = 'Epic' WHERE id IN ('RCP-1','RCP-3')").run();
  db.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  const at = server.clock.now().toISOString();
  db.prepare(
    "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
  ).run(at, at);
  db.prepare(
    "INSERT INTO runs (id,item_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_hosted','RCP-1','codex','mcp_hosted',1,'open',?,'session',?,?)",
  ).run(at, at, at);
  // The hosted lead has registered this MCP session through an earlier chat turn.
  db.prepare(
    "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_hosted','ch_e_RCP-1','[]','codex','done','mcp_hosted')",
  ).run();
  return db;
}

function emit(type: string, itemId: string, actor = SYSTEM_ACTOR, data?: Record<string, unknown>) {
  server.runtime.write.run({ actor, operation: `test.${type}`, args: { itemId } }, (w) =>
    w.event({ type: type as never, item_id: itemId, project_key: 'RCP', summary: type, data }),
  );
}

const wakes = () =>
  server.runtime.db.sqlite
    .prepare('SELECT event_cursor,reason,turn_id FROM chat_wakes ORDER BY event_cursor')
    .all() as {
    event_cursor: number;
    reason: string;
    turn_id: string | null;
  }[];
const turns = () =>
  server.runtime.db.sqlite
    .prepare("SELECT id,trigger_json FROM chat_turns WHERE state='queued'")
    .all() as {
    id: string;
    trigger_json: string;
  }[];

it('records only eligible epic wakes and joins an existing queued turn', () => {
  const db = setup();
  emit('question.answered', 'RCP-2', OWNER_ACTOR);
  expect(wakes()).toHaveLength(1);
  emit('item.created', 'RCP-2');
  emit('run.wait_flagged', 'RCP-2');
  emit('run.resume_ready', 'RCP-2');
  emit('run.ended', 'RCP-2');
  emit('run.parked', 'RCP-2');
  emit('run.finished_partly', 'RCP-2');
  emit('run.check_in_overdue', 'RCP-2', SYSTEM_ACTOR, { route: { actor: 'producer' } });
  emit('question.answered', 'RCP-1', OWNER_ACTOR);
  expect(wakes()).toHaveLength(9);
  emit('run.parked', 'RCP-1'); // The epic lead does not wake itself as a child run.
  expect(wakes()).toHaveLength(9);
  const at = server.clock.now().toISOString();
  db.prepare(
    "INSERT INTO runs (id,item_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_no_chat','RCP-3','codex','mcp_other',1,'open',?,'session',?,?)",
  ).run(at, at, at);
  emit('question.answered', 'RCP-3', OWNER_ACTOR);
  emit('item.updated', 'RCP-2');
  emit('run.status_updated', 'RCP-2', SYSTEM_ACTOR, { state: 'working' });
  emit('chat.updated', 'RCP-1', OWNER_ACTOR); // Owner chat message has its own turn.
  emit('run.check_in_overdue', 'RCP-2', SYSTEM_ACTOR, { route: { actor: 'owner' } });
  emit('run.check_in_overdue', 'RCP-2', SYSTEM_ACTOR, { route: { actor: 'coordinator' } });
  expect(wakes()).toHaveLength(9);
  server.clock.advance(60_000);
  expect(flushDueWakes(server.runtime.write)).toBe(1);
  expect(turns()).toHaveLength(1);
  emit('question.answered', 'RCP-2', OWNER_ACTOR);
  expect(turns()).toHaveLength(1);
  expect(JSON.parse(turns()[0]!.trigger_json)).toContainEqual(
    expect.objectContaining({ type: 'wake', event_cursor: expect.any(Number) }),
  );
  // A project pause suppresses subsequent wakes.
  db.prepare(
    "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES ('dec_pause','RCP','project','Pause','paused','owner','owner','active',1,?,?)",
  ).run(server.clock.now().toISOString(), server.clock.now().toISOString());
  emit('question.answered', 'RCP-2', OWNER_ACTOR);
  expect(wakes()).toHaveLength(10);
});

it('wakes nobody for a held answer, and wakes once the answers are sent (DKT-650)', () => {
  setup();
  emit('question.answered', 'RCP-2', OWNER_ACTOR, { held: true });
  expect(wakes()).toHaveLength(0);
  emit('question.answers_sent', 'RCP-2', SYSTEM_ACTOR);
  expect(wakes()).toHaveLength(0);
  emit('question.answers_sent', 'RCP-2', OWNER_ACTOR);
  expect(wakes()).toHaveLength(1);
});

it('batches several expired claims in one sweep into one producer turn', () => {
  const db = setup();
  const at = server.clock.now().toISOString();
  const expired = new Date(server.clock.now().getTime() - 1_000).toISOString();
  for (const id of ['RCP-4', 'RCP-5']) {
    insertItem(server.runtime.db, { id, status: 'progress' });
    db.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = ?").run(id);
    db.prepare(
      `INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at)
       VALUES (?,?,'codex',1,'open',?,'session',?,?,?)`,
    ).run(`run_${id}`, id, at, expired, at, at);
    db.prepare(
      `INSERT INTO runs (id,item_id,client,is_lead,parent_run_id,state,last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES (?,?,'codex',0,?,'open',?,'session',?,?)`,
    ).run(`child_${id}`, id, `run_${id}`, at, at, at);
  }
  seedFreshGithubSource(server.runtime.db, at);
  db.prepare(
    `INSERT INTO github_prs
     (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
     VALUES ('example/repo#545','example/repo',545,'Merged PR','dkt-545','merged','passed',?,?,?,?)`,
  ).run(at, at, at, at);
  db.prepare(
    "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink545','example/repo#545','RCP-4','primary',?,?)",
  ).run(at, at);
  expect(sweepOnce(server.runtime).interrupted).toEqual(['run_RCP-4', 'run_RCP-5']);
  expect(db.prepare("SELECT status FROM items WHERE id = 'RCP-4'").get()).toMatchObject({
    status: 'progress',
  });
  expect(
    db
      .prepare(
        "SELECT type FROM events WHERE item_id IN ('RCP-4','RCP-5') AND type IN ('claim.released','run.ended') ORDER BY seq",
      )
      .all()
      .map((row) => (row as { type: string }).type),
  ).toEqual(['claim.released', 'run.ended', 'claim.released', 'run.ended']);
  server.clock.advance(60_000);
  flushDueWakes(server.runtime.write);
  expect(turns()).toHaveLength(1);
});

it('clears a stale hold once without starting a second stale-lead wake', () => {
  const db = setup();
  const at = server.clock.now().toISOString();
  const expired = new Date(server.clock.now().getTime() - 1_000).toISOString();
  db.prepare(
    `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,producer,producer_hold_until,created_at,updated_at)
     VALUES ('run_old_hold','RCP-2','codex','old',1,'interrupted',?,'session','producer',?,?,?)`,
  ).run(at, expired, at, at);
  db.prepare(
    `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
     VALUES ('run_stale_active','RCP-2','codex','active',1,'open',?,'session',?,?)`,
  ).run(at, at, at);
  server.clock.advance(31 * 60_000);
  const problemRows = () => {
    const view = server.runtime.services.views.needsYou(
      { db: server.runtime.db, actor: SYSTEM_ACTOR, now: server.clock.now().toISOString() },
      { scope: 'RCP' },
    );
    return [...view.problems, ...(view.agent_problems ?? [])];
  };
  const first = problemRows();
  expect(first.some((p) => p.kind === 'stale_run' && p.run_id === 'run_stale_active')).toBe(true);
  expect(reconcileDerivedWakes(server.runtime.write, first)).toBe(1);
  sweepOnce(server.runtime);
  sweepOnce(server.runtime);
  expect(
    db
      .prepare(
        "SELECT count(*) AS n FROM events WHERE type = 'run.status_updated' AND item_id = 'RCP-2'",
      )
      .get(),
  ).toMatchObject({ n: 1 });
  expect(reconcileDerivedWakes(server.runtime.write, problemRows())).toBe(0);
  expect(wakes()).toHaveLength(1);
});

it('records a real derived stale child run only once per quiet episode', () => {
  const db = setup();
  const at = server.clock.now().toISOString();
  db.prepare(
    "INSERT INTO runs (id,item_id,client,label,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_stale_child','RCP-2','codex','child','mcp_child',1,'open',?,'session',?,?)",
  ).run(at, at, at);
  const before = server.runtime.services.views.producerProblems(
    { db: server.runtime.db, actor: SYSTEM_ACTOR, now: at },
    'RCP',
    ['RCP-1'],
  );
  expect(before.nextDeadlineAt).toBeGreaterThan(server.clock.now().getTime());
  server.clock.advance(31 * 60_000);
  const view = server.runtime.services.views.needsYou(
    { db: server.runtime.db, actor: SYSTEM_ACTOR, now: server.clock.now().toISOString() },
    { scope: 'RCP' },
  );
  const problems = [...view.problems, ...(view.agent_problems ?? [])];
  const focused = server.runtime.services.views.producerProblems(
    { db: server.runtime.db, actor: SYSTEM_ACTOR, now: server.clock.now().toISOString() },
    'RCP',
    ['RCP-1'],
  );
  const facts = (rows: typeof problems) =>
    rows
      .map((p) => ({ id: p.id, reason: p.reason, observed_at: p.observed_at }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  expect(facts(focused.problems)).toEqual(facts(problems.filter(producerWakeProblem)));
  expect(
    problems.some(
      (problem) => problem.kind === 'stale_run' && problem.run_id === 'run_stale_child',
    ),
  ).toBe(true);
  expect(reconcileDerivedWakes(server.runtime.write, problems)).toBe(1);
  expect(reconcileDerivedWakes(server.runtime.write, problems)).toBe(0);
  expect(wakes()).toHaveLength(1);
  expect(wakes()[0]!.reason).toContain('silent');
  server.runtime.write.run(
    {
      actor: {
        kind: 'agent',
        client: 'codex',
        label: 'child',
        session_id: 'mcp_child',
        run_id: 'run_stale_child',
      },
      operation: 'test.child-progress',
      args: {},
    },
    (w) =>
      w.event({ type: 'note.added', item_id: 'RCP-2', project_key: 'RCP', summary: 'Progress' }),
  );
  server.clock.advance(31 * 60_000);
  const again = server.runtime.services.views.needsYou(
    { db: server.runtime.db, actor: SYSTEM_ACTOR, now: server.clock.now().toISOString() },
    { scope: 'RCP' },
  );
  expect(
    reconcileDerivedWakes(server.runtime.write, [
      ...again.problems,
      ...(again.agent_problems ?? []),
    ]),
  ).toBe(1);
  expect(wakes()).toHaveLength(2);
});

it('records a producer problem from the real problem view', () => {
  const db = setup();
  const at = server.clock.now().toISOString();
  db.prepare("UPDATE items SET producer='producer',producer_at=? WHERE id='RCP-1'").run(at);
  db.prepare(
    "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_failed_child','RCP-2','codex','child',1,'failed',?,'session',?,?)",
  ).run(at, at, at);
  const view = server.runtime.services.views.needsYou(
    { db: server.runtime.db, actor: SYSTEM_ACTOR, now: at },
    { scope: 'RCP' },
  );
  const problems = [...view.problems, ...(view.agent_problems ?? [])];
  expect(
    problems.some(
      (problem) => problem.kind === 'failed_run' && problem.run_id === 'run_failed_child',
    ),
  ).toBe(true);
  expect(reconcileDerivedWakes(server.runtime.write, problems)).toBe(1);
  expect(reconcileDerivedWakes(server.runtime.write, problems)).toBe(0);
  expect(wakes()).toHaveLength(1);
  expect(db.prepare('SELECT source_key,version FROM chat_wakes').get()).toMatchObject({
    source_key: expect.any(String),
    version: 1,
  });
});

it('does not wake an Orca epic lead and joins an owner message already queued', () => {
  const db = setup();
  db.prepare("UPDATE runs SET session_id = 'orca_session' WHERE id = 'run_hosted'").run();
  emit('question.answered', 'RCP-2', OWNER_ACTOR);
  expect(wakes()).toHaveLength(0);
  db.prepare("UPDATE runs SET session_id = 'mcp_hosted' WHERE id = 'run_hosted'").run();
  emit('claim.granted', 'RCP-1'); // Lead change invalidates the cached negative result.
  server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.owner-message', args: {} }, (w) =>
    queueTurn(w, 'ch_e_RCP-1', { type: 'owner_message', message_id: 'cm_owner' }),
  );
  const queuedId = turns()[0]!.id;
  emit('question.answered', 'RCP-2', OWNER_ACTOR);
  expect(wakes()).toHaveLength(1);
  expect(turns()).toHaveLength(1);
  expect(turns()[0]!.id).toBe(queuedId);
  expect(JSON.parse(turns()[0]!.trigger_json)).toHaveLength(2);
});

it('invalidates a negative cache when chat and lead are created through the write path', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'progress' });
  insertItem(server.runtime.db, { id: 'RCP-2', status: 'progress' });
  const db = server.runtime.db.sqlite;
  db.prepare("UPDATE items SET type='Epic' WHERE id='RCP-1'").run();
  db.prepare("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-2'").run();
  emit('question.answered', 'RCP-2', OWNER_ACTOR);
  expect(wakes()).toHaveLength(0);
  const turn = server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'test.create-chat', args: {} },
    (w) => queueTurn(w, 'ch_e_RCP-1', { type: 'owner_message', message_id: 'cm_owner' }),
  ).result;
  const at = server.clock.now().toISOString();
  server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.host-lead', args: {} }, (w) => {
    w.insert('runs', {
      id: 'run_hosted',
      item_id: 'RCP-1',
      client: 'codex',
      session_id: 'mcp_hosted',
      is_lead: true,
      state: 'open',
      last_signal_at: at,
      last_signal_kind: 'session',
      created_at: at,
      updated_at: at,
    });
    w.update('chat_turns', turn.id, { mcp_session_id: 'mcp_hosted' });
    w.event({
      type: 'claim.granted',
      item_id: 'RCP-1',
      project_key: 'RCP',
      summary: 'Hosted lead claimed',
    });
  });
  emit('question.answered', 'RCP-2', OWNER_ACTOR);
  expect(wakes()).toHaveLength(1);
  expect(wakes()[0]!.turn_id).toBe(turn.id);
});

it('joins pending wakes when an owner message queues a turn before the timer fires', () => {
  setup();
  emit('run.ended', 'RCP-2');
  server.clock.advance(30_000);
  server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.owner-message', args: {} }, (w) =>
    queueTurn(w, 'ch_e_RCP-1', { type: 'owner_message', message_id: 'cm_owner' }),
  );
  expect(turns()).toHaveLength(1);
  expect(wakes()[0]!.turn_id).toBe(turns()[0]!.id);
  expect(JSON.parse(turns()[0]!.trigger_json)).toHaveLength(2);
  server.clock.advance(60_000);
  expect(flushDueWakes(server.runtime.write)).toBe(0);
});

it('wakes when an existing item is added to the epic', () => {
  setup();
  emit('item.updated', 'RCP-2', SYSTEM_ACTOR, {
    changed: { epic_id: { old: null, new: 'RCP-1' } },
  });
  expect(wakes()).toHaveLength(1);
  emit('item.updated', 'RCP-2', SYSTEM_ACTOR, {
    changed: { title: { old: 'old', new: 'new' } },
  });
  expect(wakes()).toHaveLength(1);
});

it('holds a pending wake through a project pause and queues it after resume', () => {
  const db = setup();
  emit('run.ended', 'RCP-2');
  db.prepare(
    "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES ('dec_pause','RCP','project','Pause','paused','owner','owner','active',1,?,?)",
  ).run(server.clock.now().toISOString(), server.clock.now().toISOString());
  server.clock.advance(60_000);
  expect(flushDueWakes(server.runtime.write)).toBe(0);
  expect(turns()).toHaveLength(0);
  server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.owner-message', args: {} }, (w) =>
    queueTurn(w, 'ch_e_RCP-1', { type: 'owner_message', message_id: 'cm_owner' }),
  );
  expect(wakes()[0]!.turn_id).toBeNull();
  db.prepare("UPDATE decision_records SET status = 'withdrawn' WHERE id = 'dec_pause'").run();
  expect(flushDueWakes(server.runtime.write)).toBe(0);
  expect(turns()).toHaveLength(1);
  expect(wakes()[0]!.turn_id).toBe(turns()[0]!.id);
  expect(db.prepare('SELECT version FROM chat_wakes').get()).toEqual({ version: 2 });
});

it('batches with fake clock at 60 seconds quiet or 2 minutes maximum and caps turns per hour', () => {
  const db = setup();
  db.prepare(
    "INSERT INTO chat_settings (project_key,wakes_per_hour,created_at,updated_at) VALUES ('RCP',2,?,?)",
  ).run(server.clock.now().toISOString(), server.clock.now().toISOString());
  emit('item.created', 'RCP-2');
  server.clock.advance(30_000);
  emit('run.parked', 'RCP-2');
  expect(flushDueWakes(server.runtime.write)).toBe(0);
  server.clock.advance(59_000);
  expect(flushDueWakes(server.runtime.write)).toBe(0);
  server.clock.advance(1_000);
  expect(flushDueWakes(server.runtime.write)).toBe(1);
  expect(JSON.parse(turns()[0]!.trigger_json)).toHaveLength(1);
  expect(JSON.parse(turns()[0]!.trigger_json)[0].events).toHaveLength(2);
  db.prepare("UPDATE chat_turns SET state='done' WHERE state='queued'").run();
  for (let i = 0; i < 4; i++) {
    emit('run.ended', 'RCP-2');
    server.clock.advance(30_000);
  }
  expect(flushDueWakes(server.runtime.write)).toBe(1);
  db.prepare("UPDATE chat_turns SET state='done' WHERE state='queued'").run();
  emit('run.ended', 'RCP-2');
  server.clock.advance(120_000);
  expect(flushDueWakes(server.runtime.write)).toBe(0);
  expect(
    db.prepare("SELECT count(*) AS n FROM chat_turns WHERE trigger_json LIKE '%wake%'").get(),
  ).toEqual({ n: 2 });
  server.clock.advance(3_600_001);
  expect(flushDueWakes(server.runtime.write)).toBe(1);
});

it('claims a pending batch once when a second flusher races after the first read', () => {
  setup();
  emit('run.ended', 'RCP-2');
  server.clock.advance(60_000);
  const write = server.runtime.write;
  const other = new WritePath({ db: write.db, clock: server.clock.now });
  const original = write.run.bind(write);
  let raced = false;
  const spy = vi.spyOn(write, 'run').mockImplementation((opts, fn) => {
    if (opts.operation === 'chat.wake' && !raced) {
      raced = true;
      expect(flushDueWakes(other)).toBe(1);
    }
    return original(opts, fn);
  });
  expect(flushDueWakes(write)).toBe(0);
  spy.mockRestore();
  expect(turns()).toHaveLength(1);
  expect(JSON.parse(turns()[0]!.trigger_json)).toHaveLength(1);
  expect(wakes()[0]!.turn_id).toBe(turns()[0]!.id);
});

it('recovers a pending wake after restart without duplicating its turn', async () => {
  const dir = tempDir('dkt430-restart-');
  try {
    setup(dir.dir);
    emit('run.ended', 'RCP-2');
    const clock = server.clock;
    await server.cleanup();
    server = createTestServer({ dataDir: dir.dir, clock });
    expect(wakes()).toHaveLength(1);
    clock.advance(60_000);
    expect(flushDueWakes(server.runtime.write)).toBe(1);
    expect(flushDueWakes(server.runtime.write)).toBe(0);
    expect(turns()).toHaveLength(1);
  } finally {
    await server.cleanup();
    dir.cleanup();
  }
});

it('automatically reconciles a stale child at startup and deduplicates the episode', async () => {
  const dir = tempDir('dkt430-derived-');
  try {
    const db = setup(dir.dir);
    const at = server.clock.now().toISOString();
    db.prepare(
      "INSERT INTO runs (id,item_id,client,label,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_stale_child','RCP-2','codex','child','mcp_child',1,'open',?,'session',?,?)",
    ).run(at, at, at);
    const clock = server.clock;
    clock.advance(31 * 60_000);
    await server.cleanup();
    server = createTestServer({ dataDir: dir.dir, clock });
    expect(wakes()).toHaveLength(1);
    await server.cleanup();
    server = createTestServer({ dataDir: dir.dir, clock });
    expect(wakes()).toHaveLength(1);
  } finally {
    await server.cleanup();
    dir.cleanup();
  }
});

it('queues one producer turn when a child run finishes', () => {
  const db = setup();
  const at = server.clock.now().toISOString();
  db.prepare(
    "INSERT INTO runs (id,item_id,parent_run_id,client,label,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_child','RCP-2','run_hosted','codex','worker','mcp_child',0,'open',?,'session',?,?)",
  ).run(at, at, at);
  server.runtime.write.run(
    {
      actor: {
        kind: 'agent',
        client: 'codex',
        label: 'worker',
        session_id: 'mcp_child',
        run_id: 'run_child',
      },
      operation: 'finish_run',
      args: { run_id: 'run_child' },
    },
    (w) =>
      server.runtime.services.runs.finish(w, {
        run_id: 'run_child',
        result: 'finished',
        summary: 'Done.',
      }),
  );
  server.clock.advance(60_000);
  expect(flushDueWakes(server.runtime.write)).toBe(1);
  expect(turns()).toHaveLength(1);
  expect(JSON.parse(turns()[0]!.trigger_json)[0]).toMatchObject({
    type: 'wake',
    events: [expect.objectContaining({ type: 'run.ended' })],
  });
});

it('adds no SQL query to an unrelated event write', () => {
  const db = setup();
  const plain = createTestDb();
  insertProject(plain.db, 'RCP');
  insertItem(plain.db, { id: 'RCP-2' });
  const baseline = new WritePath({ db: plain.db, clock: server.clock.now });
  const baselinePrepare = vi.spyOn(plain.db.sqlite, 'prepare');
  baseline.run(
    { actor: SYSTEM_ACTOR, operation: 'baseline-unrelated', args: { itemId: 'RCP-2' } },
    (w) =>
      w.event({ type: 'item.updated', item_id: 'RCP-2', project_key: 'RCP', summary: 'unrelated' }),
  );
  const before = baselinePrepare.mock.calls.length;
  baselinePrepare.mockRestore();
  plain.cleanup();
  const prepare = vi.spyOn(db, 'prepare');
  emit('item.updated', 'RCP-2');
  expect(prepare.mock.calls.length).toBe(before);
  prepare.mockRestore();
});
