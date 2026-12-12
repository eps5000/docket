import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertItem, insertProject } from '../helpers.js';
import { flushDueWakes } from '../../src/domain/chat-wakes.js';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';

let server: TestServer;
afterEach(async () => {
  if (server) await server.cleanup();
});

function setup() {
  server = createTestServer();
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

function emit(type: string, itemId: string, actor = SYSTEM_ACTOR) {
  server.runtime.write.run({ actor, operation: `test.${type}`, args: { itemId } }, (w) =>
    w.event({ type: type as never, item_id: itemId, project_key: 'RCP', summary: type }),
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
  expect(wakes()).toHaveLength(6);
  emit('question.answered', 'RCP-3', OWNER_ACTOR);
  emit('item.updated', 'RCP-2');
  emit('chat.updated', 'RCP-1', OWNER_ACTOR); // Owner chat message has its own turn.
  expect(wakes()).toHaveLength(6);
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
  expect(wakes()).toHaveLength(7);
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
});

it('queues one producer turn when a child run finishes', () => {
  setup();
  emit('run.ended', 'RCP-2');
  server.clock.advance(60_000);
  expect(flushDueWakes(server.runtime.write)).toBe(1);
  expect(turns()).toHaveLength(1);
  expect(JSON.parse(turns()[0]!.trigger_json)[0]).toMatchObject({
    type: 'wake',
    events: [expect.objectContaining({ type: 'run.ended' })],
  });
});
