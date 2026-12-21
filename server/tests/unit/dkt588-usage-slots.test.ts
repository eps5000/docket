import { openDb } from '../../src/db/client.js';
import { createHash } from 'node:crypto';
import { queueTurn } from '../../src/domain/chat-turns.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { gunzipSync } from 'node:zlib';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { UsageRecord } from '@docket/shared';
import { readUsageSlots } from '../../src/domain/usage-slots.js';
import { backfillUsageStep } from '../../src/jobs/usage-slots.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const folder = new URL('../fixtures/usage-replay/', import.meta.url);
const from = '2026-12-01T00:00:00.000Z';
const to = '2026-12-14T00:00:00.000Z';
const lines = () =>
  gunzipSync(readFileSync(new URL('turns.csv.gz', folder)))
    .toString()
    .trimEnd()
    .split('\n');
const safe = /^\d{13},s\d{4},(?:gpt-6-(?:luna|sol)|claude-(?:opus|haiku|sonnet)-5-5)(?:,\d+){5}$/;
it('admits only the replay columns, pseudonyms and known models', () => {
  expect(readdirSync(folder).sort()).toEqual(['synthetic-limits.csv', 'turns.csv.gz']);
  const turns = lines();
  expect(turns.length).toBe(203502);
  expect(turns.every((line) => safe.test(line))).toBe(true);
  expect(safe.test(turns[0] + ',command')).toBe(false);
  expect(safe.test(turns[0]!.replace(/s\d{4}/, 'private'))).toBe(false);
  const limits = readFileSync(new URL('synthetic-limits.csv', folder), 'utf8')
    .trimEnd()
    .split('\n');
  expect(limits.length).toBeGreaterThan(0);
  for (const line of limits)
    expect(line).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z,(300|10080),\d{1,2},\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/,
    );
});

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false, now: new Date(from) });
  addProject(d, 'OV');
});
afterEach(async () => {
  await d.cleanup();
});
const settings = (paths: string[]) =>
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: paths.map((path) => ({ project: 'OV', path })),
    }),
  );
const record: UsageRecord = {
  key: 'turn1',
  session_id: 's0001',
  client: 'codex',
  workspace: 'ws01',
  model: 'gpt-6-sol',
  fresh_input: 7,
  cached_input: 11,
  cache_write: 5,
  cache_write_1h: 3,
  output: 2,
  at: from,
};
const upload = (...records: UsageRecord[]) =>
  d.services.usage.ingest(d.read(), { records, run: { ok: true, interval_ms: 300000 } });
const slots = () => readUsageSlots(d.read().db, from, to);
it('replaces touched quarters after a correction, duplicate and Settings re-link', () => {
  settings(['ws01']);
  upload(
    record,
    { ...record, key: 'turn2', at: '2026-12-01T00:14:59.999Z' },
    { ...record, key: 'turn3', at: '2026-12-01T00:15:00.000Z' },
  );
  upload({ ...record, output: 12 }, record);
  expect(slots()).toMatchObject([
    {
      quarter_start: from,
      role: 'coordinator',
      link: 'overhead',
      responses: 2,
      fresh_input: 14,
      cached_input: 22,
      cache_write: 10,
      output: 14,
    },
    { responses: 1, output: 2 },
  ]);
  const ticket = d.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'OV',
      type: 'Task',
      title: 'Fixture',
      priority: 2,
      status: 'planning',
    }),
  ).id;
  d.sql.prepare("UPDATE items SET status='ready' WHERE id=?").run(ticket);
  d.write(d.agent(), (w, s) =>
    s.runs.claim(w, {
      id: ticket,
      agent_label: 'test-implementer',
      workspace: { path: 'ws01', branch: 'example' },
    }),
  );
  settings([]);
  expect(slots()).toMatchObject(
    [0, 1].map(() => ({ link: 'ticket', role: 'implementer', item_id: ticket })),
  );
});

it('uses priced producer counts once across session aliases and leaves absent counts missing', () => {
  settings(['ws01']);
  upload(record);
  d.sql
    .prepare(
      "INSERT INTO chats(id,project_key,scope,role,created_at,updated_at) VALUES ('chat','OV','advisor','advisor',?,?)",
    )
    .run(from, from);
  const insert = d.sql
    .prepare(`INSERT INTO chat_turns(id,chat_id,state,agent,agent_session_id,mcp_session_id,trigger_json,usage_json,cost_usd,ended_at)
 VALUES (?,'chat','done','codex',?,?,'[{"chat_role":"producer"}]',?,0.01,?)`);
  insert.run('one', 's0001', 's0002', '{"input_tokens":18,"output_tokens":4}', from);
  insert.run('two', 's0001', 's0003', '{"input_tokens":12,"output_tokens":1}', from);
  insert.run('three', 's0004', 's0005', null, from);
  d.sql.exec('DELETE FROM usage_turns');
  while (backfillUsageStep(d.read().db, to)) {
    /* restart from persisted progress */
  }
  upload(record, { ...record, key: 'alias', session_id: 's0002' });
  expect(slots()).toMatchObject([
    { role: 'producer', session_id: 's0001', responses: 2, fresh_input: 30, output: 5 },
  ]);
});

it('restarts a historical replay and matches every December session-quarter', () => {
  const insert = d.sql
    .prepare(`INSERT INTO usage_turns(key,project_key,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,output,cache_write_1h,received_at)
 VALUES (?,'OV','unlinked',?,?,?,'ws01',?,?,?,?,?,?,?)`);
  const turns = lines();
  d.sql.transaction(() => {
    for (const [i, line] of turns.entries()) {
      const [ms, session, model, ...counts] = line.split(',');
      insert.run(
        String(i),
        model!.startsWith('gpt') ? 'codex' : 'claude-code',
        session,
        new Date(Number(ms)).toISOString(),
        model,
        ...counts.map(Number),
        to,
      );
    }
  })();
  settings([]);
  let db = openDb(d.read().db.path);
  let steps = 0,
    max = 0;
  const step = () => {
    const start = performance.now();
    const more = backfillUsageStep(db, to);
    max = Math.max(max, performance.now() - start);
    steps++;
    return more;
  };
  try {
    for (let n = 0; n < 600; n++) expect(step()).toBe(true);
  } finally {
    db.sqlite.close();
  }
  db = d.read().db;
  const partial = d.row<{ n: number }>('SELECT count(*) n FROM usage_slots').n;
  expect(partial).toBeGreaterThan(0);
  while (step()) expect(steps).toBeLessThan(3000);
  const start = performance.now();
  const result = readUsageSlots(db, '2026-11-30T00:00:00.000Z', to);
  const elapsed = performance.now() - start;
  console.info({ steps, max, elapsed, slots: result.length });
  expect(result.length).toBeGreaterThan(partial);
  const actual = result
    .filter((r) => r.quarter_start >= from)
    .map((r) => [
      r.quarter_start,
      r.session_id,
      r.responses,
      r.fresh_input,
      r.cached_input,
      r.cache_write,
      r.output,
    ]);
  const expected = d.sql
    .prepare(
      `SELECT strftime('%Y-%m-%dT%H:',at)||printf('%02d',cast(strftime('%M',at) AS INTEGER)/15*15)||':00.000Z' q,session_id,count(*),sum(fresh_input),sum(cached_input),sum(cache_write),sum(output) FROM usage_turns WHERE at>=? AND at<? GROUP BY q,session_id ORDER BY q,session_id`,
    )
    .raw()
    .all(from, to);
  expect(actual).toEqual(expected);
  expect(actual.reduce((n, row) => n + Number(row[2]), 0)).toBe(167909);
  expect(step()).toBe(false);
}, 60000);

it('prefers worker over chat and chat over folder for unpriced log sessions', () => {
  settings(['ws01']);
  const ticket = d.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'OV',
      type: 'Task',
      title: 'Example',
      priority: 2,
      status: 'planning',
    }),
  ).id;
  d.sql
    .prepare(
      "INSERT INTO chats(id,project_key,scope,role,created_at,updated_at) VALUES ('chat','OV','advisor','advisor',?,?)",
    )
    .run(from, from);
  d.sql
    .prepare(
      `INSERT INTO chat_turns(id,chat_id,state,agent_session_id,trigger_json,ended_at)
 VALUES ('turn','chat','done','s0001','[{"chat_role":"producer"}]',?)`,
    )
    .run(from);
  upload(record);
  expect(slots()).toMatchObject([{ role: 'producer' }]);
  d.sql
    .prepare(
      `INSERT INTO dispatches(id,project_key,item_id,role,state,reason,requested_by,created_at,updated_at)
 VALUES ('dispatch','OV',?,'verifier','working','test','owner',?,?)`,
    )
    .run(ticket, from, from);
  d.sql
    .prepare(
      `INSERT INTO worker_sessions(id,dispatch_id,agent,acp_session_id,started_at,created_at,updated_at)
 VALUES ('worker','dispatch','codex','s0001',?,?,?)`,
    )
    .run(from, from, from);
  upload({ ...record, output: 8 });
  expect(slots()).toMatchObject([{ role: 'verifier', responses: 1 }]);
});

it('replaces every old CLI quarter as soon as the host prices a chat', () => {
  settings(['ws01']);
  upload(record, { ...record, key: 'late', at: '2026-12-01T00:15:00.000Z' });
  expect(slots()).toHaveLength(2);
  const turn = d.write(OWNER_ACTOR, (w) => queueTurn(w, 'ch_a_OV', { type: 'owner_message' }));
  d.sql
    .prepare(
      `UPDATE chat_turns SET state='running',agent='codex',agent_session_id='s0001',mcp_session_id='s0002',
 lease_until=?,lease_token_hash=? WHERE id=?`,
    )
    .run(to, createHash('sha256').update('lease').digest('hex'), turn.id);
  d.write(SYSTEM_ACTOR, (w, s) =>
    s.chatTurns.finish(
      w,
      turn.id,
      { outcome: 'ok', usage: { input_tokens: 100, output_tokens: 5 }, cost_usd: 0 },
      'lease',
    ),
  );
  expect(slots()).toMatchObject([{ role: 'advisor', responses: 1, fresh_input: 100, output: 5 }]);
});

it('hides stored counts while tracking is disabled and restores them on re-enable', () => {
  settings(['ws01']);
  upload(record);
  d.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: false }));
  expect(slots()).toEqual([]);
  settings(['ws01']);
  expect(slots()).toHaveLength(1);
});
