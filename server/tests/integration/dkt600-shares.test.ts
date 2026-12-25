import { afterEach, beforeEach, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';
import { backfillUsageStep } from '../../src/jobs/usage-slots.js';

const at = '2026-12-01T00:00:00.000Z';
let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false, now: new Date(at) });
  addProject(d, 'OV');
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: [{ project: 'OV', path: 'ws01' }],
    }),
  );
});
afterEach(async () => {
  await d.cleanup();
});
const summary = (scope = 'all') => d.services.usage.summary(d.read(), { scope, window: '7d' });
const run = { ok: true, interval_ms: 300000 };
const tokens = { fresh_input: 7, cached_input: 11, cache_write: 5, output: 2 };
const outside = {
  ...tokens,
  client: 'codex' as const,
  quarter_start: at,
  session_code: 'a'.repeat(64),
  responses: 1,
};
it('counts an anonymous reader remainder once across retries and only globally', () => {
  for (let i = 0; i < 2; i++)
    d.services.usage.ingest(d.read(), { records: [], outside_totals: [outside], run });
  expect(summary()).toMatchObject({
    shares: { state: 'ready', tokens, rows: [{ key: 'outside', pct: 100 }] },
  });
  expect(summary('OV')).toMatchObject({ shares: { state: 'empty' } });
});
it('counts a producer chat once even with its matching log and unrelated anonymous work', () => {
  d.sql
    .prepare(
      "INSERT INTO chats(id,project_key,scope,role,created_at,updated_at) VALUES ('chat','OV','advisor','advisor',?,?)",
    )
    .run(at, at);
  d.sql
    .prepare(
      `INSERT INTO chat_turns(id,chat_id,state,agent,agent_session_id,mcp_session_id,trigger_json,usage_json,cost_usd,ended_at)
 VALUES ('turn1','chat','done','codex','s0001','s0002','[{"chat_role":"producer"}]',?,0.01,?)`,
    )
    .run('{"input_tokens":18,"output_tokens":7}', at);
  while (backfillUsageStep(d.read().db, at)) {
    /* exhaust persisted history */
  }
  d.services.usage.ingest(d.read(), {
    records: [
      {
        ...tokens,
        key: 'turn1',
        session_id: 's0002',
        client: 'codex',
        workspace: 'ws01',
        model: 'gpt-6-sol',
        cache_write_1h: 0,
        at,
      },
    ],
    outside_totals: [outside],
    run,
  });
  expect(summary()).toMatchObject({
    shares: {
      state: 'ready',
      tokens: { ...tokens, fresh_input: 25, output: 9 },
      rows: [
        { key: 'producer', pct: 50 },
        { key: 'outside', pct: 50 },
      ],
    },
  });
  expect(summary('OV')).toMatchObject({ shares: { rows: [{ key: 'producer', pct: 100 }] } });
});
it('distinguishes absent, successful empty, ambiguous and unknown attribution', () => {
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
  d.services.usage.ingest(d.read(), { records: [], run });
  expect(summary()).toMatchObject({ shares: { state: 'empty' } });
  d.services.usage.ingest(d.read(), {
    records: [
      {
        ...tokens,
        key: 'turn2',
        session_id: 's0003',
        client: 'codex',
        workspace: 'ws01',
        model: 'gpt-6-sol',
        cache_write_1h: 0,
        at,
      },
    ],
    run,
  });
  d.sql.exec('UPDATE usage_slots SET ambiguous_output=1');
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
  d.sql.exec('UPDATE usage_slots SET ambiguous_output=0,role=NULL');
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
});
