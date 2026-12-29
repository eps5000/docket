import { type Db, openDb } from '../../src/db/client.js';
import { createHash } from 'node:crypto';
import { queueTurn } from '../../src/domain/chat-turns.js';
import { gunzipSync } from 'node:zlib';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UsageRecord } from '@docket/shared';
import { readUsageSlots } from '../../src/domain/usage-slots.js';
import { backfillUsageStep } from '../../src/jobs/usage-slots.js';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const folder = new URL('../fixtures/usage-replay/', import.meta.url);
const from = '2026-12-01T00:00:00.000Z';
const to = '2026-12-14T00:00:00.000Z';
function lines() {
  const data = readFileSync(new URL('turns.csv.gz', folder));
  // Reject gzip filename, comment and other optional metadata.
  expect(data[3]).toBe(0);
  const rows = gunzipSync(data).toString().split('\n');
  expect(rows.pop()).toBe('');
  return rows;
}
const safe = /^\d{13},s\d{4},(?:gpt-6-(?:luna|sol)|claude-(?:opus|haiku|sonnet)-5-5)(?:,\d+){5}$/;
it('admits only the replay columns, pseudonyms and known models', () => {
  expect(readdirSync(folder).sort()).toEqual([
    'coordinator-logs.csv',
    'synthetic-limits.csv',
    'turns.csv.gz',
  ]);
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
  upload({ ...record, at: '2026-12-01T00:30:00.000Z', output: 12 }, record);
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

it.each(['s0001', 's0002'])(
  'separates uncertain agent logs from covered MCP logs for %s',
  (session_id) => {
    settings(['ws01']);
    upload(
      { ...record, session_id },
      { ...record, session_id, key: 'late', at: '2026-12-01T00:15:00.000Z' },
    );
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
    const priced = { role: 'advisor', responses: 1, fresh_input: 100, output: 5 };
    expect(slots()).toMatchObject(
      session_id === 's0002'
        ? [{ ...priced, ambiguous_tokens: 0 }]
        : [
            { ...priced, ambiguous_tokens: 25 },
            { responses: 0, ambiguous_tokens: 25 },
          ],
    );
  },
);

it('hides stored counts while tracking is disabled and restores them on re-enable', () => {
  settings(['ws01']);
  upload(record);
  d.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: false }));
  expect(slots()).toEqual([]);
  settings(['ws01']);
  expect(slots()).toHaveLength(1);
});

const coordinatorRows = () =>
  readFileSync(new URL('coordinator-logs.csv', folder), 'utf8').trimEnd().split('\n');
it('replays the coordinator separately through Settings, preserving the three-hour total', () => {
  const rows = coordinatorRows();
  expect(rows).toHaveLength(513);
  expect(
    rows.every((line) =>
      /^2026-\d\d-\d\dT\d\d:(?:00|15|30|45):00Z,s\d{4},claude-(?:opus|sonnet)-5-5,(568|830|831)(?:,\d+){6}$/.test(
        line,
      ),
    ),
  ).toBe(true);
  settings(['ws568', 'ws830', 'ws831']);
  const begin = '2026-12-13T04:00:00Z',
    end = '2026-12-13T07:00:00Z';
  let responses = 0;
  const records: UsageRecord[] = [];
  for (const row of rows) {
    const [at, session_id, model, ws, count, fresh, cached, write, output, hour] = row.split(',');
    if (session_id !== 's0806' || at! < begin || at! >= end) continue;
    responses += Number(count);
    // The provider export is already grouped. Send one aggregate per quarter for attribution only.
    records.push({
      key: 'claude-code:msg_' + records.length,
      session_id,
      at: at!,
      workspace: 'ws' + ws,
      client: 'claude-code',
      model: model!,
      fresh_input: Number(fresh),
      cached_input: Number(cached),
      cache_write: Number(write),
      cache_write_1h: Number(hour),
      output: Number(output),
    });
  }
  upload(...records);
  const totals = slots();
  expect(responses).toBe(221);
  expect(totals.every((r) => r.role === 'coordinator')).toBe(true);
  expect(
    totals.reduce((n, r) => n + r.fresh_input + r.cached_input + r.cache_write + r.output, 0),
  ).toBe(188843427);
});

it('splits a busy quarter across transactions without skipping a session', () => {
  settings([]);
  const add = d.sql
    .prepare(`INSERT INTO usage_turns(key,project_key,link,client,session_id,at,workspace,received_at)
 VALUES (?,'OV','unlinked','codex',?,?,'ws01',?)`);
  for (let i = 0; i < 64; i++) add.run(String(i), 's' + i, from, from);
  expect(backfillUsageStep(d.read().db, to)).toBe(true);
  expect(slots().length).toBeLessThan(64);
  while (backfillUsageStep(d.read().db, to)) {
    /* finish */
  }
  expect(slots()).toHaveLength(64);
  expect(slots().every((r) => r.role === 'outside')).toBe(true);
});

it('does not carry a partial session cursor into a later quarter after a deletion', () => {
  settings([]);
  d.sql
    .prepare(
      "INSERT INTO settings(key,value,created_at,updated_at) VALUES ('usage_slots_backfill_v1',?,?,?)",
    )
    .run(
      JSON.stringify({
        after: ['s0001', 'OV', from, 'earlier'],
        pending: { responses: 3, fresh_input: 10, cached_input: 0, cache_write: 0, output: 1 },
      }),
      from,
      from,
    );
  d.sql
    .prepare(
      `INSERT INTO usage_turns(key,project_key,link,client,session_id,at,workspace,received_at)
 VALUES ('one','OV','unlinked','codex','s0001',?,'ws01',?)`,
    )
    .run('2026-12-01T00:15:00.000Z', from);
  backfillUsageStep(d.read().db, to);
  expect(slots()).toMatchObject([{ responses: 1, fresh_input: 0 }]);
});

const finishProducerTurn = (
  alias: string,
  cost_usd: number | null,
  input_tokens: number | null,
  started: string | null = null,
) => {
  const turn = d.write(OWNER_ACTOR, (w) => queueTurn(w, 'ch_a_OV', { type: 'owner_message' }));
  d.sql
    .prepare(
      `UPDATE chat_turns SET state='running',agent='codex',agent_session_id='s0001',mcp_session_id=?,
 trigger_json='[{"chat_role":"producer"}]',started_at=?,lease_until=?,lease_token_hash=? WHERE id=?`,
    )
    .run(alias, started, to, createHash('sha256').update('lease').digest('hex'), turn.id);
  d.write(SYSTEM_ACTOR, (w, s) =>
    s.chatTurns.finish(
      w,
      turn.id,
      {
        outcome: 'ok',
        usage: input_tokens === null ? null : { input_tokens, output_tokens: 2 },
        cost_usd,
      },
      'lease',
    ),
  );
  d.clock.advance(900000);
};

it('keeps complete unpriced producer turns before and after a priced quarter', () => {
  settings(['ws01']);
  finishProducerTurn('s0011', null, 23);
  upload({ ...record, session_id: 's0011' });
  expect(slots()).toHaveLength(1);
  finishProducerTurn('s0012', 0.01, 42);
  finishProducerTurn('s0013', null, 37);
  const expected = [23, 42, 37].map((fresh_input) => ({
    role: 'producer',
    fresh_input,
    output: 2,
    responses: 1,
  }));
  expect(slots()).toMatchObject(expected);
  expect(upload(record, { ...record, key: 'alias', session_id: 's0011' }).ignored).toBe(2);
  addProject(d, 'OW');
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: [{ project: 'OW', path: 'ws01' }],
    }),
  );
  expect(slots()).toMatchObject(expected);
  d.sql.exec('DELETE FROM usage_slots');
  while (backfillUsageStep(d.read().db, to)) {
    /* reconstruct */
  }
  expect(slots()).toMatchObject(expected);
});

it.each(['OV', 'OW'])(
  'preserves the other project when deleting %s from a shared session-quarter',
  (key) => {
    addProject(d, 'OW');
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, {
        enabled: true,
        coordinator_folders: [
          { project: 'OV', path: 'ws01' },
          { project: 'OW', path: 'ws02' },
        ],
      }),
    );
    upload(record);
    upload({
      ...record,
      key: 'turn2',
      workspace: 'ws02',
      output: 11,
      at: '2026-12-01T00:10:00.000Z',
    });
    const both = [
      { project_key: 'OV', output: 2, responses: 1 },
      { project_key: 'OW', output: 11, responses: 1 },
    ];
    expect(slots()).toMatchObject(both);
    d.sql.exec('DELETE FROM usage_slots');
    while (backfillUsageStep(d.read().db, to)) {
      /* reconstruct */
    }
    expect(slots()).toMatchObject(both);
    d.write(OWNER_ACTOR, (w, s) => s.projects.delete(w, { key, confirm_key: key }));
    expect(slots()).toMatchObject(both.filter((r) => r.project_key !== key));
    expect(d.sql.pragma('foreign_key_check')).toEqual([]);
  },
);

// Count response rows delivered to JS across all page reads in one transaction.
// History materializes a page with all(), while chat streams both sources with
// iterate(). Instrument the current connection even on the first resumed step.
function measurePage(db: Db, pages: number[]) {
  let rows = 0;
  const prepare = db.sqlite.prepare.bind(db.sqlite);
  const spy = vi.spyOn(db.sqlite, 'prepare').mockImplementation((query: string) => {
    const statement = prepare(query);
    if (/\b(?:usage_turns|usage_chat_logs)\b/i.test(query)) {
      const all = statement.all.bind(statement);
      const iterate = statement.iterate.bind(statement);
      statement.all = (...args) => {
        const result = all(...args);
        rows += result.length;
        return result;
      };
      statement.iterate = function* (...args) {
        for (const row of iterate(...args)) {
          rows++;
          yield row;
        }
      };
    }
    return statement;
  });
  try {
    const more = backfillUsageStep(db, to);
    pages.push(rows);
    return more;
  } finally {
    spy.mockRestore();
  }
}

it('bounds every history step with 203,502 responses in one quarter and 64 sessions', () => {
  settings([]);
  d.sql
    .prepare(
      `WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<203502)
 INSERT INTO usage_turns(key,project_key,link,client,session_id,at,workspace,received_at,output)
 SELECT 'turn'||i,'OV','unlinked','codex','s'||(i%64),?,'ws01',?,1 FROM numbers`,
    )
    .run(from, from);
  const db = d.read().db;
  const pages: number[] = [];
  let more = true,
    max = 0,
    steps = 0;
  while (more) {
    const start = performance.now();
    more = measurePage(db, pages);
    max = Math.max(max, performance.now() - start);
    if (++steps > 10000) throw new Error('History did not finish');
  }
  console.info({ steps, max });
  // Each full page reads one lookahead that the next page reads again.
  expect(Math.max(...pages)).toBe(257);
  expect(pages.reduce((sum, n) => sum + Math.min(n, 256), 0)).toBe(203502);
  expect(slots()).toHaveLength(64);
  expect(slots().reduce((n, r) => n + r.output, 0)).toBe(203502);
}, 60000);

it.each(['s0011', 's0001'])(
  'preserves a counted log for %s when the earlier turn lacks ACP counts',
  (session_id) => {
    settings(['ws01']);
    finishProducerTurn('s0011', null, null);
    const log = { ...record, session_id };
    upload(log);
    const first = {
      quarter_start: from,
      role: 'producer',
      fresh_input: 7,
      output: 2,
      responses: 1,
    };
    expect(slots()).toMatchObject([first]);
    finishProducerTurn('s0012', 0.01, 42, '2026-12-01T00:14:00.000Z');
    const second = {
      quarter_start: '2026-12-01T00:15:00.000Z',
      role: 'producer',
      fresh_input: 42,
      output: 2,
      responses: 1,
    };
    expect(slots()).toMatchObject([first, second]);
    expect(upload({ ...log, output: 9 }).changed).toBe(1);
    expect(
      upload({ ...log, key: 'covered', session_id: 's0012', at: second.quarter_start }).ignored,
    ).toBe(1);
    d.sql.exec('DELETE FROM usage_slots');
    const reopened = openDb(d.read().db.path);
    try {
      while (backfillUsageStep(reopened, to)) {
        /* recover from the durable sources */
      }
    } finally {
      reopened.sqlite.close();
    }
    expect(slots()).toMatchObject([{ ...first, output: 9 }, second]);
  },
);

it('keeps the current log source on a priced finish without ACP counts', () => {
  settings(['ws01']);
  upload(record);
  finishProducerTurn('s0011', 0.01, null);
  d.sql.exec('DELETE FROM usage_slots');
  while (backfillUsageStep(d.read().db, to)) {
    /* reconstruct */
  }
  expect(slots()).toMatchObject([{ fresh_input: 7, output: 2, responses: 1 }]);
});

// The oracle below is deliberately independent of the production classifier.
// Each case starts with the same distinct 7/2 log, corrected to 7/9. Only
// ownership evidence changes. Finish order is fixed, upload order is not.
const ledger = {
  disjoint: [2, 49, 11, 0, 0, 0],
  missing: [1, 42, 2, 1, 7, 9],
  overlap: [1, 42, 2, 1, 7, 9],
  duplicate: [1, 42, 2, 0, 0, 0],
  unique: [2, 49, 11, 0, 0, 0],
};
function projection() {
  return d
    .rows(
      `SELECT session_id,quarter_start,project_key,role,responses,fresh_input,output,
 ambiguous_responses,ambiguous_fresh_input,ambiguous_output FROM usage_slots ORDER BY 1,2,3`,
    )
    .map((r) => Object.values(r));
}
function reconstruct() {
  d.sql.exec("DELETE FROM usage_slots; DELETE FROM settings WHERE key='usage_slots_backfill_v1'");
  const db = openDb(d.read().db.path);
  try {
    while (backfillUsageStep(db, to)) {
      /* bounded durable replay */
    }
  } finally {
    db.sqlite.close();
  }
}
it.each(Object.keys(ledger) as (keyof typeof ledger)[])(
  'converges on the %s ledger for every arrival and restart order',
  (mode) => {
    settings(['ws01']);
    for (const order of ['LFCR', 'LCRF', 'FLRC', 'RFCL', 'CFRL', 'RCLF']) {
      d.sql.exec(
        "DELETE FROM usage_slots; DELETE FROM usage_turns; DELETE FROM usage_chat_logs; DELETE FROM chats; DELETE FROM settings WHERE key='usage_slots_backfill_v1'",
      );
      d.clock.current = new Date(from);
      finishProducerTurn('s0011', null, null);
      const session_id = mode === 'duplicate' ? 's0012' : mode === 'unique' ? 's0011' : 's0001';
      const log = {
        ...record,
        key: 'log-' + order,
        session_id,
        cached_input: 0,
        cache_write: 0,
        cache_write_1h: 0,
      };
      let prefix = '';
      for (const action of order) {
        prefix += action;
        if (action === 'F') {
          d.clock.current = new Date('2026-12-01T00:12:00.000Z');
          const start =
            mode === 'disjoint' ? '2026-12-01T00:10:00.000Z' : mode === 'overlap' ? from : null;
          finishProducerTurn('s0012', 0.01, 42, start);
        } else if (action === 'R') reconstruct();
        else upload({ ...log, output: action === 'C' ? 9 : 2 });
        const output = prefix.includes('C') ? 9 : prefix.includes('L') ? 2 : 0;
        const finished = prefix.includes('F');
        const counts = !finished
          ? [1, 7, output, 0, 0, 0]
          : !output
            ? ledger.duplicate
            : ledger[mode].map((n) => (n === 11 ? 2 + output : n === 9 ? output : n));
        expect(projection(), prefix).toEqual(
          !finished && !output
            ? []
            : [
                [
                  finished ? 's0001' : session_id,
                  from,
                  'OV',
                  !finished && mode === 'duplicate' ? 'coordinator' : 'producer',
                  ...counts,
                ],
              ],
        );
      }
      const expected = [['s0001', from, 'OV', 'producer', ...ledger[mode]]];
      expect(projection(), order).toEqual(expected);
      upload({ ...log, at: '2026-12-01T01:00:00.000Z', output: 9 }, log);
      expect(projection()).toEqual(expected);
      for (let i = 0; i < 2; i++) {
        reconstruct();
        expect(projection()).toEqual(expected);
      }
      const slot = slots()[0] as unknown as Record<string, unknown>;
      expect(slot).toMatchObject({
        confident_tokens: ledger[mode][1]! + ledger[mode][2]!,
        ambiguous_tokens: ledger[mode][4]! + ledger[mode][5]!,
      });
      if (mode === 'missing') {
        for (const [start, target] of [
          ['2026-12-01T00:10:00.000Z', 'disjoint'],
          [null, 'missing'],
        ] as const) {
          d.sql
            .prepare("UPDATE chat_turns SET started_at=? WHERE mcp_session_id='s0012'")
            .run(start);
          reconstruct();
          expect(projection()).toEqual([['s0001', from, 'OV', 'producer', ...ledger[target]]]);
        }
      }
    }
  },
  60000,
);

it('keeps a live correction to an already scanned key during a partial page', () => {
  settings(['ws01']);
  upload(...Array.from({ length: 257 }, (_, i) => ({ ...record, key: 'page' + i })));
  d.sql.exec('DELETE FROM usage_slots');
  expect(backfillUsageStep(d.read().db, to)).toBe(true);
  expect(slots()).toEqual([]);
  upload({ ...record, key: 'page0', output: 9 });
  while (backfillUsageStep(d.read().db, to)) {
    /* finish the old snapshot */
  }
  expect(slots()).toMatchObject([{ responses: 257, output: 521 }]);
});

it.each(['OV', 'OW'])('A1 reconstructs surviving log or chat after deleting %s', (key) => {
  settings(['ws01']);
  addProject(d, 'OW');
  upload(record);
  d.clock.current = new Date('2026-12-01T00:12:00.000Z');
  finishProducerTurn('s0012', 0.01, 42, '2026-12-01T00:10:00.000Z');
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: [{ project: 'OW', path: 'ws01' }],
    }),
  );
  d.write(OWNER_ACTOR, (w, s) => s.projects.delete(w, { key, confirm_key: key }));
  const live = slots();
  const before = projection();
  reconstruct();
  expect(projection()).toEqual(before);
  const expected =
    key === 'OV'
      ? { project_key: 'OW', role: 'coordinator', fresh_input: 7, output: 2 }
      : { project_key: 'OV', role: 'producer', fresh_input: 42, output: 2 };
  expect(slots()).toMatchObject([expected]);
  expect(live).toMatchObject([expected]);
});

it.each(['LF', 'FL'])('A2 derives unpriced role in order %s', (order) => {
  settings(['ws01']);
  for (const action of order) {
    if (action === 'L') upload(record);
    else finishProducerTurn('s0011', null, null);
  }
  const live = slots();
  const before = projection();
  reconstruct();
  expect(projection()).toEqual(before);
  expect(slots()).toMatchObject([{ role: 'producer' }]);
  expect(live).toMatchObject([{ role: 'producer' }]);
});

it('A3 pages 30000 archived responses in a priced quarter in bounded steps', () => {
  settings(['ws01']);
  d.clock.current = new Date('2026-12-01T00:12:00.000Z');
  finishProducerTurn('s0012', 0.01, 42, '2026-12-01T00:10:00.000Z');
  d.sql
    .prepare(
      `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30000)
 INSERT INTO usage_chat_logs(key,project_key,link,client,session_id,at,workspace,received_at,output)
 SELECT 'log'||i,'OV','overhead','codex','s0001',?,'ws01',?,1 FROM n`,
    )
    .run(from, from);
  d.sql.exec('DELETE FROM usage_slots');
  const pages: number[] = [];
  let max = 0,
    steps = 0,
    more = true;
  let db = d.read().db;
  try {
    while (more) {
      if (steps === 50) {
        expect(slots()).toEqual([]);
        db = openDb(db.path);
      }
      const start = performance.now();
      more = measurePage(db, pages);
      max = Math.max(max, performance.now() - start);
      if (++steps > 1000) throw new Error('Unfinished archive');
    }
  } finally {
    if (db !== d.read().db) db.sqlite.close();
  }
  console.info({ steps, max });
  expect(slots()).toMatchObject([{ responses: 30001, output: 30002 }]);
  expect(steps).toBeGreaterThan(100);
  expect(pages[50]).toBe(256);
  expect(Math.max(...pages)).toBe(256);
  expect(pages.reduce((sum, n) => sum + n, 0)).toBe(30000);
});

it('leaves the Work ETag write counter unchanged on a fresh database without usage', () => {
  const writes = d.sql.prepare('SELECT total_changes()').pluck();
  const before = writes.get();
  while (backfillUsageStep(d.read().db, to)) {
    /* include every startup checkpoint */
  }
  expect(writes.get()).toBe(before);
});
