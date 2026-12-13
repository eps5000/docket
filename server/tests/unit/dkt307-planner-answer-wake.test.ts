import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertItem, insertProject } from '../helpers.js';
import { flushDueWakes } from '../../src/domain/chat-wakes.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain } from '../us1-helpers.js';
import { registerChatSession } from '../../src/domain/write.js';

let server: TestServer | undefined;
afterEach(async () => {
  if (server) await server.cleanup();
  server = undefined;
});

function setup(
  status: 'planning' | 'ready' | 'progress' | 'review' | 'done' | 'canceled' = 'planning',
) {
  server = createTestServer();
  const db = server.runtime.db.sqlite;
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-1', status });
  insertItem(server.runtime.db, { id: 'RCP-2', status: 'planning' });
  db.prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-1'").run();
  db.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  const at = server.clock.now().toISOString();
  db.prepare(
    "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','planner','idle',?,?)",
  ).run(at, at);
  db.prepare(
    "INSERT INTO runs (id,item_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_lead','RCP-1','codex','mcp_hosted',1,'parked',?,'session',?,?)",
  ).run(at, at, at);
  db.prepare(
    "INSERT INTO runs (id,item_id,parent_run_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_planner','RCP-1','run_lead','codex','mcp_hosted',0,'parked',?,'session',?,?)",
  ).run(at, at, at);
  db.prepare(
    "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_hosted','ch_e_RCP-1','[]','codex','done','mcp_hosted')",
  ).run();
  return db;
}

it.each(['ready', 'review'] as const)('wakes a hosted %s epic after an owner answer', (status) => {
  const db = setup(status);
  event('question.answered', 'RCP-1');
  expect(wakes()).toHaveLength(1);
  server!.clock.advance(60_000);
  expect(flushDueWakes(server!.runtime.write)).toBe(1);
  expect(db.prepare("SELECT count(*) AS n FROM chat_turns WHERE state='queued'").get()).toEqual({
    n: 1,
  });
});

it('keeps a Planning answer wake when the epic becomes Ready before the quiet window ends', () => {
  const db = setup();
  event('question.answered', 'RCP-1');
  expect(wakes()).toHaveLength(1);
  db.prepare("UPDATE items SET status='ready' WHERE id='RCP-1'").run();
  event('item.status_changed', 'RCP-1');
  server!.clock.advance(60_000);
  expect(flushDueWakes(server!.runtime.write)).toBe(1);
  expect(db.prepare("SELECT count(*) AS n FROM chat_turns WHERE state='queued'").get()).toEqual({
    n: 1,
  });
});

it.each(['done', 'canceled'] as const)('does not wake a %s epic', (status) => {
  setup(status);
  event('question.answered', 'RCP-1');
  expect(wakes()).toHaveLength(0);
});

function event(type: string, itemId: string, actor = OWNER_ACTOR) {
  server!.runtime.write.run({ actor, operation: `test.${type}`, args: { itemId } }, (w) =>
    w.event({ type: type as never, item_id: itemId, project_key: 'RCP', summary: type }),
  );
}

function wakes() {
  return server!.runtime.db.sqlite
    .prepare('SELECT event_type FROM chat_wakes ORDER BY event_cursor')
    .all() as { event_type: string }[];
}

it.each(['plain question', 'Confirm outcomes', 'Request changes', 'Approve planning set'])(
  'wakes a parked Planning lead after %s through the owner answer event',
  (_form) => {
    const db = setup();
    event('question.answered', 'RCP-1');
    event('question.answered', 'RCP-2');
    expect(wakes()).toHaveLength(2);
    server!.clock.advance(59_999);
    expect(flushDueWakes(server!.runtime.write)).toBe(0);
    server!.clock.advance(1);
    expect(flushDueWakes(server!.runtime.write)).toBe(1);
    expect(db.prepare("SELECT count(*) AS n FROM chat_turns WHERE state = 'queued'").get()).toEqual(
      { n: 1 },
    );
  },
);

it.each(['planning', 'progress'] as const)(
  'does not wake a %s lead for any event it caused in its own session',
  (status) => {
    setup(status);
    const lead = {
      kind: 'agent' as const,
      client: 'codex',
      label: 'lead',
      session_id: 'mcp_hosted',
      run_id: 'run_lead',
    };
    event('item.created', 'RCP-2', lead);
    event('run.ended', 'RCP-2', lead);
    event('producer_note.added', 'RCP-2', lead);
    expect(wakes()).toHaveLength(0);
  },
);

it('keeps Orca lead and no chat gates for Planning', () => {
  const db = setup();
  db.prepare("UPDATE runs SET session_id = 'orca' WHERE id = 'run_lead'").run();
  event('question.answered', 'RCP-2');
  expect(wakes()).toHaveLength(0);
  db.prepare("UPDATE runs SET session_id = 'mcp_hosted' WHERE id = 'run_lead'").run();
  event('claim.granted', 'RCP-1');
  db.prepare("DELETE FROM chats WHERE id = 'ch_e_RCP-1'").run();
  event('question.answered', 'RCP-2');
  expect(wakes()).toHaveLength(0);
});

it('keeps pause and hourly cap gates for a hosted Planning lead', () => {
  const db = setup();
  const at = server!.clock.now().toISOString();
  db.prepare(
    "INSERT INTO chat_settings (project_key,wakes_per_hour,created_at,updated_at) VALUES ('RCP',1,?,?)",
  ).run(at, at);
  db.prepare(
    "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES ('dec_pause','RCP','project','Pause','paused','owner','owner','active',1,?,?)",
  ).run(at, at);
  event('question.answered', 'RCP-2');
  expect(wakes()).toHaveLength(0);
  db.prepare("UPDATE decision_records SET status='withdrawn' WHERE id='dec_pause'").run();
  event('question.answered', 'RCP-2');
  server!.clock.advance(60_000);
  expect(flushDueWakes(server!.runtime.write)).toBe(1);
  db.prepare("UPDATE chat_turns SET state='done' WHERE state='queued'").run();
  event('question.answered', 'RCP-2');
  server!.clock.advance(60_000);
  expect(flushDueWakes(server!.runtime.write)).toBe(0);
  expect(
    db.prepare("SELECT count(*) AS n FROM chat_turns WHERE trigger_json LIKE '%wake%'").get(),
  ).toEqual({ n: 1 });
});

it.each([false, true])('attributes %s-prefixed current owner message to the owner', (prefixed) => {
  const d = startDomain({ seed: false });
  try {
    addProject(d, 'TST');
    const sent = d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_TST', 'Choose this.', 0));
    d.sql
      .prepare(
        "UPDATE chat_turns SET state='running', mcp_session_id='sess-codex', lease_until='2099-01-01T00:00:00.000Z' WHERE id=?",
      )
      .run(sent.turn.id);
    registerChatSession(d.server.runtime.db, 'sess-codex');
    const source = prefixed ? `chat:${sent.message.id}` : sent.message.id;
    const record = d.write(d.agent('codex'), (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Owner choice',
        decision: 'Use choice.',
        provenance: 'relayed',
        relayed_from: source,
      }),
    );
    const row = d.rows<{ data: string }>(
      "SELECT data FROM events WHERE type='decision.published' ORDER BY seq DESC LIMIT 1",
    )[0]!;
    expect(JSON.parse(row.data)).toMatchObject({
      chat_message: sent.message.id,
      owner_words_via_chat: true,
    });
    expect(record.relayed_from).toBe(source);
    const missing = d.write(d.agent('codex'), (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Unknown source',
        decision: 'No owner authority.',
        provenance: 'relayed',
        relayed_from: prefixed ? 'chat:cm_missing' : 'cm_missing',
      }),
    );
    expect(missing.provenance).toBe('relayed');
    const last = d.rows<{ data: string }>(
      "SELECT data FROM events WHERE type='decision.published' ORDER BY seq DESC LIMIT 1",
    )[0]!;
    expect(JSON.parse(last.data).owner_words_via_chat).toBeUndefined();
    addProject(d, 'OTH');
    const foreign = d.write(OWNER_ACTOR, (w, s) =>
      s.chats.send(w, 'ch_a_OTH', 'A different chat.', 0),
    );
    d.write(d.agent('codex'), (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Wrong chat',
        decision: 'No owner authority.',
        provenance: 'relayed',
        relayed_from: prefixed ? `chat:${foreign.message.id}` : foreign.message.id,
      }),
    );
    const foreignEvent = d.rows<{ data: string }>(
      "SELECT data FROM events WHERE type='decision.published' ORDER BY seq DESC LIMIT 1",
    )[0]!;
    expect(JSON.parse(foreignEvent.data).owner_words_via_chat).toBeUndefined();
  } finally {
    d.cleanup();
  }
});
