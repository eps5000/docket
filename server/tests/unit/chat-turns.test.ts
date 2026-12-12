import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';
import { chatTurnsService, queueTurn } from '../../src/domain/chat-turns.js';
import { SYSTEM_ACTOR, type WriteContext } from '../../src/domain/write.js';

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
