import { afterEach, expect, it } from 'vitest';
import type { UsageRecord } from '@docket/shared';
import { queueTurn } from '../../src/domain/chat-turns.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
afterEach(async () => {
  await d?.cleanup();
});

it('does not count a collected CLI row again when its chat session has priced turns', () => {
  d = startDomain({ seed: false });
  addProject(d, 'RCP');
  d.write(OWNER_ACTOR, (w, services) =>
    services.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: [{ project: 'RCP', path: 'c:/work/chats' }],
    }),
  );
  const turn = d.write(OWNER_ACTOR, (w) => queueTurn(w, 'ch_a_RCP', { type: 'owner_message' }));
  d.sql
    .prepare(
      "UPDATE chat_turns SET state = 'done', mcp_session_id = 'chat-session', cost_usd = 0.07 WHERE id = ?",
    )
    .run(turn.id);
  const record: UsageRecord = {
    key: 'codex:chat-session:1',
    client: 'codex',
    session_id: 'chat-session',
    at: d.clock.now().toISOString(),
    workspace: 'c:/work/chats',
    model: 'gpt-5',
    fresh_input: 100,
    cached_input: 0,
    cache_write: 0,
    cache_write_1h: 0,
    output: 50,
  };
  d.services.usage.ingest(d.read(), { records: [record], run: { ok: true, interval_ms: 300_000 } });
  expect((d.sql.prepare('SELECT count(*) AS n FROM usage_turns').get() as { n: number }).n).toBe(0);
});
