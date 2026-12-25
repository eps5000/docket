import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDb } from '../../src/db/client.js';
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
const run = { ok: true, interval_ms: 300000, coverage_complete: true, backlog_files: 0 };
const tokens = { fresh_input: 7, cached_input: 11, cache_write: 5, output: 2 };
const outside = {
  ...tokens,
  client: 'codex' as const,
  quarter_start: at,
  session_code: 'a'.repeat(64),
  responses: 1,
};
it('counts an anonymous reader remainder once across retries and only globally', () => {
  expect(backfillUsageStep(d.read().db, at)).toBe(false);
  for (let i = 0; i < 2; i++)
    d.services.usage.ingest(d.read(), { records: [], outside_totals: [outside], run });
  expect(summary()).toMatchObject({
    shares: { state: 'ready', tokens, rows: [{ key: 'outside', pct: 100 }] },
  });
  // Anonymous evidence is never assigned to OV and cannot certify an empty inventory.
  expect(summary('OV')).toMatchObject({ shares: { state: 'unavailable' } });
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
  expect(backfillUsageStep(d.read().db, at)).toBe(false);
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

const legacy = {
  ...tokens,
  key: 'turn3',
  session_id: 's0004',
  client: 'codex' as const,
  workspace: 'ws01',
  model: 'gpt-6-sol',
  cache_write_1h: 0,
  at,
};
it('waits for legacy turns to be backfilled on upgrade, including before the first cursor', () => {
  d.services.usage.ingest(d.read(), { records: [legacy], run });
  d.sql.exec("DELETE FROM usage_slots; DELETE FROM settings WHERE key='usage_slots_backfill_v1'");
  expect(d.row('SELECT count(*) AS n FROM usage_turns')).toEqual({ n: 1 });
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
  expect(backfillUsageStep(d.read().db, at)).toBe(true);
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
  while (backfillUsageStep(d.read().db, at)) {
    /* finish history */
  }
  expect(summary()).toMatchObject({
    shares: { state: 'ready', tokens, rows: [{ key: 'coordinator', pct: 100 }] },
  });
});
it('waits for the first empty-history check without writing a completion marker', () => {
  d.services.usage.ingest(d.read(), { records: [], run });
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
  const changes = () => d.row('SELECT total_changes() AS n');
  const before = changes();
  expect(backfillUsageStep(d.read().db, at)).toBe(false);
  expect(changes()).toEqual(before);
  expect(summary()).toMatchObject({ shares: { state: 'empty' } });
});
it('does not carry empty-history proof across a reopen with legacy data', () => {
  expect(backfillUsageStep(d.read().db, at)).toBe(false);
  d.services.usage.ingest(d.read(), { records: [legacy], run });
  expect(summary()).toMatchObject({ shares: { state: 'ready' } });
  d.sql.exec('DELETE FROM usage_slots');
  const db = openDb(d.read().db.path);
  try {
    const reopened = () =>
      d.services.usage.summary({ ...d.read(), db }, { scope: 'all', window: '7d' });
    expect(reopened()).toMatchObject({ shares: { state: 'unavailable' } });
    while (backfillUsageStep(db, at)) {
      /* finish history */
    }
    expect(reopened()).toMatchObject({ shares: { state: 'ready', tokens } });
  } finally {
    db.sqlite.close();
  }
});
it('an incomplete cursor takes priority over an earlier empty-history check', () => {
  expect(backfillUsageStep(d.read().db, at)).toBe(false);
  d.services.usage.ingest(d.read(), { records: [legacy], run });
  expect(backfillUsageStep(d.read().db, at)).toBe(true);
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
});
it('requires zero known backlog and complete inventory to confirm empty', () => {
  // Finish real history outside the requested window so the reader pass is the only variable.
  d.services.usage.ingest(d.read(), {
    records: [{ ...legacy, at: '2026-11-01T00:00:00.000Z' }],
    run,
  });
  while (backfillUsageStep(d.read().db, at)) {
    /* finish history */
  }
  d.services.usage.ingest(d.read(), { records: [], run });
  expect(summary()).toMatchObject({ shares: { state: 'empty' } });
  d.services.usage.ingest(d.read(), { records: [], run: { ...run, backlog_files: 2 } });
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
  d.services.usage.ingest(d.read(), { records: [], run: { ...run, backlog_files: undefined } });
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
});
it('cannot confirm empty from an unresolved anonymous inventory even with no backlog', () => {
  d.services.usage.ingest(d.read(), {
    records: [{ ...legacy, at: '2026-11-01T00:00:00.000Z' }],
    run,
  });
  while (backfillUsageStep(d.read().db, at)) {
    /* finish history */
  }
  d.services.usage.ingest(d.read(), { records: [], outside_totals: [], run });
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
});
it('keeps a known backlog unavailable even if a turn arrived', () => {
  d.services.usage.ingest(d.read(), { records: [legacy], run: { ...run, backlog_files: 1 } });
  while (backfillUsageStep(d.read().db, at)) {
    /* finish history */
  }
  expect(summary()).toMatchObject({ shares: { state: 'unavailable' } });
});
