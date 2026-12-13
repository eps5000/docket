import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { startHarness, type ContractHarness } from './harness.js';
import {
  createTestServer,
  ORIGIN,
  PROTECTED_MODE,
  type TestServer,
} from '../integration/harness.js';

const lease = 'a'.repeat(64);
let h: ContractHarness;
let server: TestServer;

function setup(db: TestServer['runtime']['db'], now: string, producerSession = 'mcp_producer') {
  insertProject(db, 'RCP');
  insertItem(db, { id: 'RCP-1', status: 'progress' });
  insertItem(db, { id: 'RCP-2', status: 'progress' });
  db.sqlite
    .prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'RCP-1'")
    .run();
  db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  db.sqlite
    .prepare(
      "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
    )
    .run(now, now);
  db.sqlite
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_producer','RCP-1','claude','producer',?,1,'open',?,'session',?,?)",
    )
    .run(producerSession, now, now, now);
  db.sqlite
    .prepare(
      "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_producer','ch_e_RCP-1','[]','claude','done',?)",
    )
    .run(producerSession);
  db.sqlite
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_worker','RCP-2','codex','worker',1,'parked',?,'report',?,?)",
    )
    .run(now, now, now);
  db.sqlite
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,sort) VALUES ('wm_test','This PC','local',0)",
    )
    .run();
}

function dispatch(db: TestServer['runtime']['db'], now: string, state = 'parked') {
  db.sqlite
    .prepare(
      "INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,runner_id,lease_token_hash,lease_until,created_at) VALUES ('dp_test','RCP','RCP-2','implementer','run_worker','wm_test','codex',?,'Ready','docket','runner',?,?,?)",
    )
    .run(
      state,
      createHash('sha256').update(lease).digest('hex'),
      new Date(Date.parse(now) + 600_000).toISOString(),
      now,
    );
}

afterEach(async () => {
  await h?.close();
  await server?.cleanup();
});

it('MCP producer note queues for an open dispatch, refuses a missing dispatch, and worker reply wakes the epic chat in ticket order', async () => {
  h = await startHarness({ seed: false });
  const db = h.server.runtime.db;
  const now = h.server.clock.now().toISOString();
  const identity = (await h.call('whoami')).structuredContent as { session_id: string };
  setup(db, now, identity.session_id);
  const missing = await h.call('add_note', {
    id: 'RCP-2',
    text: 'Please check the edge case.',
    to: 'worker',
    run_id: 'run_producer',
  });
  expect(missing.isError).toBe(true);
  expect(missing.content[0]).toMatchObject({ text: expect.stringMatching(/dispatch|worker/i) });
  dispatch(db, now);
  const outsider = await h.call(
    'add_note',
    { id: 'RCP-2', text: 'I am not the producer.', to: 'worker' },
    h.b,
  );
  expect(outsider.isError).toBe(true);
  expect(
    (
      await h.call('add_note', {
        id: 'RCP-2',
        text: 'Please check the edge case.',
        to: 'worker',
        run_id: 'run_producer',
      })
    ).isError,
  ).not.toBe(true);
  const queued = db.sqlite
    .prepare("SELECT id, `from`, body, state FROM worker_messages WHERE dispatch_id = 'dp_test'")
    .get() as { id: string; from: string; body: string; state: string };
  expect(queued).toMatchObject({
    from: 'producer',
    body: 'Please check the edge case.',
    state: 'queued',
  });
  expect(
    (await h.call('add_note', { id: 'RCP-2', text: 'Done; see the test.', to: 'producer' }, h.b))
      .isError,
  ).not.toBe(true);
  expect(
    db.sqlite.prepare("SELECT reason FROM chat_wakes WHERE chat_id = 'ch_e_RCP-1'").get(),
  ).toMatchObject({ reason: expect.stringContaining('Done; see the test.') });
  const notes = db.sqlite
    .prepare(
      "SELECT summary FROM events WHERE item_id = 'RCP-2' AND type IN ('note.added','producer_note.added') ORDER BY seq",
    )
    .all() as { summary: string }[];
  expect(notes.map((note) => note.summary)).toEqual([
    'Please check the edge case.',
    'Done; see the test.',
  ]);
});

it('does not wake the producer chat for its own note to producer', async () => {
  h = await startHarness({ seed: false });
  const db = h.server.runtime.db;
  const now = h.server.clock.now().toISOString();
  const identity = (await h.call('whoami')).structuredContent as { session_id: string };
  setup(db, now, identity.session_id);
  expect(
    (await h.call('add_note', { id: 'RCP-2', text: 'My own reminder', to: 'producer' })).isError,
  ).not.toBe(true);
  expect(
    db.sqlite.prepare("SELECT count(*) AS n FROM chat_wakes WHERE chat_id='ch_e_RCP-1'").get(),
  ).toEqual({ n: 0 });
});

it('a former producer session can wake the current producer with a ticket note', async () => {
  h = await startHarness({ seed: false });
  const db = h.server.runtime.db;
  const now = h.server.clock.now().toISOString();
  const oldSession = (await h.call('whoami')).structuredContent as { session_id: string };
  const newSession = 'mcp_new_producer';
  setup(db, now, oldSession.session_id);
  db.sqlite.prepare("UPDATE runs SET state = 'finished' WHERE id = 'run_producer'").run();
  db.sqlite
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_new_producer','RCP-1','claude','new producer',?,1,'open',?,'session',?,?)",
    )
    .run(newSession, now, now, now);
  db.sqlite
    .prepare(
      "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_new_producer','ch_e_RCP-1','[]','claude','done',?)",
    )
    .run(newSession);
  h.server.runtime.write.run(
    {
      actor: { kind: 'system', client: null, label: null },
      operation: 'test.new-producer',
      args: {},
    },
    (w) =>
      w.event({
        type: 'run.status_updated',
        item_id: 'RCP-1',
        project_key: 'RCP',
        summary: 'New producer active',
      }),
  );
  expect(
    db.sqlite
      .prepare(
        "SELECT count(*) AS n FROM chats c JOIN items e ON e.id=c.item_id AND e.status='progress' JOIN runs r ON r.item_id=e.id AND r.is_lead=1 AND r.state IN ('open','needs_input','parked') AND r.session_id IS NOT NULL JOIN chat_turns t ON t.chat_id=c.id AND t.mcp_session_id=r.session_id WHERE c.item_id='RCP-1' AND c.scope='epic'",
      )
      .get(),
  ).toEqual({ n: 1 });
  const note = await h.call('add_note', {
    id: 'RCP-2',
    text: 'Reply from former lead',
    to: 'producer',
  });
  expect(note.isError).not.toBe(true);
  expect(
    db.sqlite.prepare("SELECT count(*) AS n FROM chat_wakes WHERE chat_id='ch_e_RCP-1'").get(),
  ).toEqual({ n: 1 });
});

it('does not queue a duplicate receipt note to the worker and explains an unclaimed dispatch', async () => {
  h = await startHarness({ seed: false });
  const db = h.server.runtime.db;
  const now = h.server.clock.now().toISOString();
  const identity = (await h.call('whoami')).structuredContent as { session_id: string };
  setup(db, now, identity.session_id);
  dispatch(db, now);
  const text = `Receipt: commit ${'a'.repeat(40)}`;
  const send = () =>
    h.call('add_note', { id: 'RCP-2', text, to: 'worker', run_id: 'run_producer' });
  expect((await send()).isError).not.toBe(true);
  expect((await send()).isError).not.toBe(true);
  const outsider = await h.call('add_note', { id: 'RCP-2', text, to: 'worker' }, h.b);
  expect(outsider.isError).toBe(true);
  expect(
    db.sqlite
      .prepare("SELECT count(*) AS n FROM worker_messages WHERE dispatch_id='dp_test'")
      .get(),
  ).toEqual({ n: 1 });
  db.sqlite.prepare("UPDATE dispatches SET run_id = NULL WHERE id = 'dp_test'").run();
  const refused = await h.call('add_note', {
    id: 'RCP-2',
    text: 'Please check',
    to: 'worker',
    run_id: 'run_producer',
  });
  expect(refused.isError).toBe(true);
  expect(refused.content[0]).toMatchObject({ text: expect.stringMatching(/claimed run/i) });
});

it('owner Message route enforces CSRF, rejects ended workers and secrets, records via and emits worker.updated', async () => {
  server = createTestServer();
  const now = server.clock.now().toISOString();
  setup(server.runtime.db, now);
  dispatch(server.runtime.db, now);
  const path = '/api/dispatches/dp_test/messages';
  const browser = await server.request('/api/workers', { headers: { origin: ORIGIN } });
  const cookie = browser.headers.get('set-cookie') ?? '';
  const csrf = /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '';
  const send = (text: string, headers: Record<string, string> = {}) =>
    server.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ text, idempotency_key: `message-${text}` }),
    });
  expect((await send('Hello', { origin: ORIGIN, cookie })).status).toBe(403);
  const good = await send('Hello', { origin: ORIGIN, cookie, 'x-docket-csrf': csrf });
  expect(good.status).toBe(200);
  expect(await good.json()).toMatchObject({
    message_id: expect.stringMatching(/^msg_/),
    state: 'queued',
  });
  const replay = await send('Hello', { origin: ORIGIN, cookie, 'x-docket-csrf': csrf });
  expect(replay.status).toBe(200);
  expect(
    server.runtime.db.sqlite.prepare('SELECT count(*) AS n FROM worker_messages').get(),
  ).toEqual({ n: 1 });
  expect((await send('api_key=sk-abcdefghijklmnopqrstuvwxyz1234567890')).status).toBe(400);
  server.runtime.db.sqlite
    .prepare("UPDATE dispatches SET state = 'ended' WHERE id = 'dp_test'")
    .run();
  const ended = await send('Later');
  expect(ended.status).toBe(409);
  expect(((await ended.json()) as { error: { message: string } }).error.message).toMatch(
    /ended|open/i,
  );
  const event = server.runtime.db.sqlite
    .prepare("SELECT data FROM events WHERE type = 'worker.updated' ORDER BY seq DESC LIMIT 1")
    .get() as { data: string };
  expect(JSON.parse(event.data).via).toBe('browser');
  const protectedServer = createTestServer({ env: PROTECTED_MODE });
  try {
    expect((await protectedServer.request(path, { method: 'POST' })).status).toBe(401);
  } finally {
    await protectedServer.cleanup();
  }
});

it('owner Message route uses the injectable dispatches service contract', async () => {
  const ownerMessage = vi
    .fn()
    .mockReturnValue({ message_id: 'msg_override', dispatch_id: 'dp_test', state: 'queued' });
  server = createTestServer({ services: { dispatches: { ownerMessage } } });
  const browser = await server.request('/api/workers', { headers: { origin: ORIGIN } });
  const cookie = browser.headers.get('set-cookie') ?? '';
  const csrf = /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '';
  const response = await server.request('/api/dispatches/dp_test/messages', {
    method: 'POST',
    headers: { origin: ORIGIN, cookie, 'x-docket-csrf': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Message through service', idempotency_key: 'service-route' }),
  });
  expect(response.status).toBe(200);
  expect(ownerMessage).toHaveBeenCalledOnce();
});

it('host heartbeat emits one wake for resume_ready and one for a parked queued message', async () => {
  server = createTestServer();
  const db = server.runtime.db;
  const now = server.clock.now().toISOString();
  setup(db, now);
  dispatch(db, now);
  db.sqlite
    .prepare("UPDATE runs SET waiting_on = ?, parked_at = ? WHERE id = 'run_worker'")
    .run(
      JSON.stringify({ until: new Date(Date.parse(now) - 60_000).toISOString() }),
      new Date(Date.parse(now) - 120_000).toISOString(),
    );
  const beat = () =>
    server.runtime.write.run(
      {
        actor: { kind: 'system', client: null, label: null },
        operation: 'test.heartbeat',
        args: {},
      },
      (w) =>
        dispatchesService.heartbeat(w, {
          runner_id: 'runner',
          machines: [],
          workers: [
            {
              dispatch_id: 'dp_test',
              lease_token: lease,
              process_state: 'exited',
              turn_state: 'parked',
            },
          ],
        }),
    ).result as { instructions: { action: string; dispatch_id: string; reason: string }[] };
  server.runtime.write.run(
    { actor: { kind: 'system', client: null, label: null }, operation: 'test.ready', args: {} },
    (w) =>
      w.event({
        type: 'run.resume_ready',
        item_id: 'RCP-2',
        project_key: 'RCP',
        summary: 'The blocker cleared',
        data: {
          run_id: 'run_worker',
          dispatch_id: 'dp_test',
          instruction: 'Continue run run_worker',
        },
      }),
  );
  expect(beat().instructions).toEqual([
    expect.objectContaining({
      action: 'wake',
      dispatch_id: 'dp_test',
      reason: expect.stringContaining('resume'),
    }),
  ]);
  server.runtime.write.run(
    {
      actor: { kind: 'system', client: null, label: null },
      operation: 'test.ready-again',
      args: {},
    },
    (w) =>
      w.event({
        type: 'run.resume_ready',
        item_id: 'RCP-2',
        project_key: 'RCP',
        summary: 'Ready again',
        data: { run_id: 'run_worker', dispatch_id: 'dp_test' },
      }),
  );
  expect(beat().instructions).toEqual([]);
  db.sqlite
    .prepare(
      "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES ('msg_reply','dp_test','producer','Please continue','queued',?)",
    )
    .run(now);
  expect(beat().instructions).toEqual([
    expect.objectContaining({
      action: 'wake',
      dispatch_id: 'dp_test',
      reason: expect.stringContaining('message'),
    }),
  ]);
  expect(beat().instructions).toEqual([]);
});

it('ignores a resume_ready event from an earlier park and a still blocked run', async () => {
  server = createTestServer();
  const db = server.runtime.db;
  const now = server.clock.now().toISOString();
  setup(db, now);
  dispatch(db, now);
  db.sqlite
    .prepare("UPDATE runs SET parked_at = ?, waiting_on = ? WHERE id = 'run_worker'")
    .run(now, JSON.stringify({ until: new Date(Date.parse(now) - 60_000).toISOString() }));
  const old = new Date(Date.parse(now) - 60_000).toISOString();
  db.sqlite
    .prepare(
      "INSERT INTO events (at,actor_kind,type,item_id,project_key,summary,data,mutation_id) VALUES (?,'system','run.resume_ready','RCP-2','RCP','Ready',?,'old-ready')",
    )
    .run(old, JSON.stringify({ run_id: 'run_worker', dispatch_id: 'dp_test' }));
  const beat = () =>
    server.runtime.write.run(
      {
        actor: { kind: 'system', client: null, label: null },
        operation: 'test.old-ready',
        args: {},
      },
      (w) =>
        dispatchesService.heartbeat(w, {
          runner_id: 'runner',
          machines: [],
          workers: [
            {
              dispatch_id: 'dp_test',
              lease_token: lease,
              process_state: 'exited',
              turn_state: 'parked',
            },
          ],
        }),
    ).result as { instructions: unknown[] };
  expect(beat().instructions).toEqual([]);
  db.sqlite.prepare("UPDATE runs SET waiting_on = NULL WHERE id = 'run_worker'").run();
  server.runtime.write.run(
    {
      actor: { kind: 'system', client: null, label: null },
      operation: 'test.new-but-blocked',
      args: {},
    },
    (w) =>
      w.event({
        type: 'run.resume_ready',
        item_id: 'RCP-2',
        project_key: 'RCP',
        summary: 'Not actually ready',
        data: { run_id: 'run_worker', dispatch_id: 'dp_test' },
      }),
  );
  expect(beat().instructions).toEqual([]);
  db.sqlite
    .prepare("UPDATE runs SET waiting_on = ? WHERE id = 'run_worker'")
    .run(JSON.stringify({ until: new Date(Date.parse(now) - 60_000).toISOString() }));
  expect(beat().instructions).toHaveLength(1);
});

it('holds and a project pause defer resume_ready without consuming its wake receipt', async () => {
  server = createTestServer();
  const db = server.runtime.db;
  const now = server.clock.now().toISOString();
  setup(db, now);
  dispatch(db, now);
  db.sqlite
    .prepare("UPDATE runs SET parked_at = ?, waiting_on = ? WHERE id = 'run_worker'")
    .run(
      new Date(Date.parse(now) - 120_000).toISOString(),
      JSON.stringify({ until: new Date(Date.parse(now) - 60_000).toISOString() }),
    );
  server.runtime.write.run(
    {
      actor: { kind: 'system', client: null, label: null },
      operation: 'test.held-ready',
      args: {},
    },
    (w) =>
      w.event({
        type: 'run.resume_ready',
        item_id: 'RCP-2',
        project_key: 'RCP',
        summary: 'Ready',
        data: { run_id: 'run_worker', dispatch_id: 'dp_test' },
      }),
  );
  const beat = () =>
    server.runtime.write.run(
      {
        actor: { kind: 'system', client: null, label: null },
        operation: 'test.held-heartbeat',
        args: {},
      },
      (w) =>
        dispatchesService.heartbeat(w, {
          runner_id: 'runner',
          machines: [],
          workers: [
            {
              dispatch_id: 'dp_test',
              lease_token: lease,
              process_state: 'exited',
              turn_state: 'parked',
            },
          ],
        }),
    ).result as { instructions: unknown[] };
  db.sqlite.prepare("UPDATE worker_settings SET held = 1 WHERE project_key = 'RCP'").run();
  expect(beat().instructions).toEqual([]);
  db.sqlite.prepare("UPDATE worker_settings SET held = 0 WHERE project_key = 'RCP'").run();
  db.sqlite
    .prepare(
      "INSERT INTO worker_epic_holds (item_id,held,created_at,updated_at) VALUES ('RCP-1',1,?,?)",
    )
    .run(now, now);
  expect(beat().instructions).toEqual([]);
  db.sqlite.prepare("UPDATE worker_epic_holds SET held = 0 WHERE item_id = 'RCP-1'").run();
  db.sqlite
    .prepare(
      "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES ('dec_pause','RCP','project','Pause','paused','owner','owner','active',1,?,?)",
    )
    .run(now, now);
  db.sqlite
    .prepare(
      "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES ('msg_paused','dp_test','owner','Owner message','queued',?)",
    )
    .run(now);
  expect(beat().instructions).toEqual([]);
  db.sqlite
    .prepare("UPDATE decision_records SET status = 'withdrawn' WHERE id = 'dec_pause'")
    .run();
  expect(beat().instructions).toHaveLength(1);
  expect(beat().instructions).toEqual([]);
});

it('an owner message wakes through a hold and receipts every queued message together', async () => {
  server = createTestServer();
  const db = server.runtime.db;
  const now = server.clock.now().toISOString();
  setup(db, now);
  dispatch(db, now);
  db.sqlite.prepare("UPDATE worker_settings SET held = 1 WHERE project_key = 'RCP'").run();
  db.sqlite
    .prepare(
      "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES ('msg_producer','dp_test','producer','Producer message','queued',?)",
    )
    .run(now);
  const beat = () =>
    server.runtime.write.run(
      {
        actor: { kind: 'system', client: null, label: null },
        operation: 'test.message-batch',
        args: {},
      },
      (w) =>
        dispatchesService.heartbeat(w, {
          runner_id: 'runner',
          machines: [],
          workers: [
            {
              dispatch_id: 'dp_test',
              lease_token: lease,
              process_state: 'exited',
              turn_state: 'parked',
            },
          ],
        }),
    ).result as { instructions: unknown[] };
  expect(beat().instructions).toEqual([]);
  for (const id of ['msg_one', 'msg_two', 'msg_three'])
    db.sqlite
      .prepare(
        "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES (?,'dp_test','owner','Continue','queued',?)",
      )
      .run(id, now);
  expect(beat().instructions).toHaveLength(1);
  expect(beat().instructions).toEqual([]);
  const receipts = db.sqlite
    .prepare(
      "SELECT count(*) AS n FROM events WHERE type='worker.updated' AND json_extract(data,'$.wake_instruction.source') LIKE 'message:%'",
    )
    .get();
  expect(receipts).toEqual({ n: 4 });
});
