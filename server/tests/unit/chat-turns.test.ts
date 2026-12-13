import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';
import { chatTurnsService, queueTurn } from '../../src/domain/chat-turns.js';
import { chatsService } from '../../src/domain/chats.js';
import { readContext } from '../../src/domain/contracts.js';
import { SYSTEM_ACTOR, type WriteContext } from '../../src/domain/write.js';
import { sweepOnce } from '../../src/jobs/sweeper.js';

let server: TestServer;
afterEach(async () => {
  if (server) await server.cleanup();
});

it('expires lost leases while allowing one turn per chat and concurrent different chats', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  insertProject(server.runtime.db, 'ALT');
  const write = <T>(fn: (w: WriteContext) => T): T =>
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-turn', args: {} }, fn)
      .result;
  const first = write((w) =>
    queueTurn(w, 'ch_a_RCP', { type: 'owner_message' }, { agent: 'codex' }),
  );
  expect(write((w) => chatTurnsService.claim(w, first.id)).chat_id).toBe('ch_a_RCP');
  const queued = write((w) =>
    queueTurn(w, 'ch_a_RCP', { type: 'owner_message' }, { agent: 'codex' }),
  );
  expect(() => write((w) => chatTurnsService.claim(w, queued.id))).toThrow(
    'already has a running turn',
  );
  const other = write((w) =>
    queueTurn(w, 'ch_a_ALT', { type: 'owner_message' }, { agent: 'codex' }),
  );
  expect(write((w) => chatTurnsService.claim(w, other.id)).chat_id).toBe('ch_a_ALT');
  server.clock.advance(10 * 60_000 + 1);
  expect(write((w) => chatTurnsService.expire(w))).toBe(2);
  expect(
    server.runtime.db.sqlite.prepare('SELECT state FROM chat_turns WHERE id = ?').get(first.id),
  ).toEqual({ state: 'interrupted' });
  expect(write((w) => chatTurnsService.claim(w, queued.id)).chat_id).toBe('ch_a_RCP');
});

it('expires a stopped runner turn on the server sweep without any runner call', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const write = <T>(fn: (w: WriteContext) => T): T =>
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-turn', args: {} }, fn)
      .result;
  const turn = write((w) =>
    queueTurn(w, 'ch_a_RCP', { type: 'owner_message' }, { agent: 'codex' }),
  );
  write((w) => chatTurnsService.claim(w, turn.id));
  const status = () =>
    chatsService.status(
      readContext(server.runtime.db, SYSTEM_ACTOR, server.runtime.clock()),
      'ch_a_RCP',
    ).chat.status;
  expect(status()).toBe('running');
  expect(status()).toBe('running'); // A page reload re-reads the same stored state.
  server.clock.advance(10 * 60_000 + 1);
  sweepOnce(server.runtime);
  expect(
    server.runtime.db.sqlite
      .prepare('SELECT state, wait_reason FROM chat_turns WHERE id = ?')
      .get(turn.id),
  ).toEqual({ state: 'interrupted', wait_reason: 'Runner lease expired' });
  expect(status()).toBe('interrupted');
});

it('a restarted runner cannot claim a queued follow-up until the old lease expires', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const write = <T>(fn: (w: WriteContext) => T): T =>
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-turn', args: {} }, fn)
      .result;
  const first = write((w) => queueTurn(w, 'ch_a_RCP', {}, { agent: 'codex' }));
  write((w) => chatTurnsService.claim(w, first.id));
  const queued = write((w) => queueTurn(w, 'ch_a_RCP', {}, { agent: 'codex' }));
  const read = () => readContext(server.runtime.db, SYSTEM_ACTOR, server.runtime.clock());
  expect(chatTurnsService.wait(read()).turn).toBeNull();
  server.clock.advance(10 * 60_000 + 1);
  sweepOnce(server.runtime);
  expect(chatTurnsService.wait(read()).turn?.id).toBe(queued.id);
});

it('renews a quiet live turn when its runner repeats session registration', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const write = <T>(fn: (w: WriteContext) => T): T =>
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-turn', args: {} }, fn)
      .result;
  const turn = write((w) =>
    queueTurn(w, 'ch_a_RCP', { type: 'owner_message' }, { agent: 'codex' }),
  );
  const claimed = write((w) => chatTurnsService.claim(w, turn.id));
  const session = { mcp_session_id: 'mcp_quiet', agent_session_id: 'agent_quiet', agent: 'codex' };
  write((w) => chatTurnsService.session(w, turn.id, session, claimed.lease_token));
  server.clock.advance(9 * 60_000);
  write((w) => chatTurnsService.session(w, turn.id, session, claimed.lease_token));
  server.clock.advance(2 * 60_000);
  sweepOnce(server.runtime);
  expect(
    server.runtime.db.sqlite.prepare('SELECT state FROM chat_turns WHERE id = ?').get(turn.id),
  ).toEqual({ state: 'running' });
});

it('a fallback session attributes the completed turn and its message to the answering agent', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const write = <T>(fn: (w: WriteContext) => T): T =>
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-turn', args: {} }, fn)
      .result;
  const turn = write((w) => queueTurn(w, 'ch_a_RCP', {}, { agent: 'Primary' }));
  const claimed = write((w) => chatTurnsService.claim(w, turn.id));
  write((w) =>
    chatTurnsService.session(
      w,
      turn.id,
      {
        mcp_session_id: 'mcp_backup',
        agent_session_id: 'agent_backup',
        agent: 'Backup',
      },
      claimed.lease_token,
    ),
  );
  write((w) =>
    chatTurnsService.output(
      w,
      turn.id,
      {
        sequence: 1,
        text: 'Backup answered',
        kind: 'text',
      },
      claimed.lease_token,
    ),
  );
  write((w) =>
    chatTurnsService.finish(w, turn.id, { outcome: 'ok', agent: 'Backup' }, claimed.lease_token),
  );
  const r = readContext(server.runtime.db, SYSTEM_ACTOR, server.runtime.clock());
  const message = chatsService.messages(r, 'ch_a_RCP').messages.find((m) => m.author === 'agent');
  expect(message?.turn_agent).toBe('Backup');
  expect(
    server.runtime.db.sqlite
      .prepare('SELECT agent, reply_agent FROM chat_turns WHERE id = ?')
      .get(turn.id),
  ).toEqual({ agent: 'Primary', reply_agent: 'Backup' });
});

it('both limited agents leave a waiting turn with its chosen agent', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const write = <T>(fn: (w: WriteContext) => T): T =>
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-turn', args: {} }, fn)
      .result;
  const turn = write((w) => queueTurn(w, 'ch_a_RCP', {}, { agent: 'Primary' }));
  const claimed = write((w) => chatTurnsService.claim(w, turn.id));
  write((w) =>
    chatTurnsService.session(
      w,
      turn.id,
      {
        mcp_session_id: 'm1',
        agent_session_id: 'a1',
        agent: 'Primary',
      },
      claimed.lease_token,
    ),
  );
  write((w) =>
    chatTurnsService.session(
      w,
      turn.id,
      {
        mcp_session_id: 'm2',
        agent_session_id: 'a2',
        agent: 'Backup',
      },
      claimed.lease_token,
    ),
  );
  const reset = new Date(server.clock.now().getTime() + 60_000).toISOString();
  write((w) =>
    chatTurnsService.finish(
      w,
      turn.id,
      {
        outcome: 'usage_limit',
        agent: 'Primary',
        reset_at: reset,
      },
      claimed.lease_token,
    ),
  );
  server.clock.advance(61_000);
  expect(write((w) => chatTurnsService.claim(w, turn.id)).agent).toBe('Primary');
});

it('Retry after an interrupted fallback turn keeps its chosen agent', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const write = <T>(fn: (w: WriteContext) => T): T =>
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-turn', args: {} }, fn)
      .result;
  const turn = write((w) => queueTurn(w, 'ch_a_RCP', {}, { agent: 'Primary' }));
  const claimed = write((w) => chatTurnsService.claim(w, turn.id));
  write((w) =>
    chatTurnsService.session(
      w,
      turn.id,
      {
        mcp_session_id: 'm2',
        agent_session_id: 'a2',
        agent: 'Backup',
      },
      claimed.lease_token,
    ),
  );
  write((w) =>
    chatTurnsService.finish(
      w,
      turn.id,
      {
        outcome: 'interrupted',
        agent: 'Backup',
      },
      claimed.lease_token,
    ),
  );
  const version = (
    server.runtime.db.sqlite.prepare('SELECT version FROM chats WHERE id = ?').get('ch_a_RCP') as {
      version: number;
    }
  ).version;
  const owner = {
    kind: 'owner',
    client: null,
    label: null,
    session_id: null,
    run_id: null,
  } as const;
  const retried = server.runtime.write.run(
    { actor: owner, operation: 'test.chat-retry', args: {} },
    (w) => chatTurnsService.retry(w, 'ch_a_RCP', turn.id, version),
  ).result;
  expect(retried.turn.agent).toBe('Primary');
});
