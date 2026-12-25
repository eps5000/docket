// Regenerate only in a detached b0911321 worktree with dependencies installed.
// Copy this file there, then from server/ run:
// pnpm exec vitest run tests/unit/dkt595-efficiency.test.ts -t 'pins populated' --update
// Copy tests/fixtures/dkt595-base.txt back unchanged.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const end = '2026-12-09T12:00:00.000Z';
const start = '2026-10-01T00:00:00.000Z';
const monday = '2026-11-30T06:00:00.000Z';
let d: Domain;
let seq = 0;
beforeEach(() => {
  d = startDomain({ seed: false, now: new Date(end) });
  d.sql
    .prepare(
      "INSERT INTO settings(key,value,created_at,updated_at) VALUES('usage_helper_seen_at',?,?,?)",
    )
    .run(JSON.stringify(end), start, end);
  seq = 0;
  addProject(d, 'XX');
  d.sql
    .prepare("INSERT INTO settings(key,value,created_at,updated_at) VALUES('usage_source',?,?,?)")
    .run(JSON.stringify({ enabled: true, coordinator_folders: [] }), start, start);
});
afterEach(() => d.cleanup());
function finish(at: string, n: number) {
  const insert = d.sql.prepare(
    "INSERT INTO items(id,project_key,type,title,status,priority,version,created_at,updated_at,closed_at) VALUES(?,'XX','Implementation','Example','done',2,1,?,?,?)",
  );
  for (let i = 0; i < n; i++) insert.run('XX-' + ++seq, start, at, at);
}
function report() {
  return d.services.estimateTrends.get(d.read(), { project: 'XX', start, end });
}
function section() {
  const result = report();
  expect(result).toHaveProperty('efficiency');
  return Reflect.get(result, 'efficiency') as {
    project: string;
    verdict: string;
    weeks: {
      week: string;
      tokens: number;
      usd: number;
      finished: number;
      steps: number;
      outside: number;
      context: number;
    }[];
  }[];
}
function slot(at: string, count: number, id: string, linked = false) {
  d.sql
    .prepare(
      "INSERT INTO usage_slots(id,project_key,item_id,session_id,quarter_start,provider,role,responses,fresh_input,created_at,updated_at) VALUES(?,'XX',?,?,?,'codex','producer',1,?,?,?)",
    )
    .run(id, linked ? 'XX-1' : null, id, at, count, at, at);
}
const dates = [
  '2026-10-26T05',
  '2026-11-02T06',
  '2026-11-09T06',
  '2026-11-16T06',
  '2026-11-23T06',
  '2026-11-30T06',
].map((s) => s + ':00:00.000Z');
it('pins populated cost and weekly history from b0911321 byte for byte', async () => {
  const turn = d.sql.prepare(`
    INSERT INTO usage_turns(key,project_key,item_id,link,client,session_id,at,workspace,model,
      fresh_input,cached_input,cache_write,output,received_at)
    VALUES (?,'XX',?,'ticket','claude-code',?,?,'ws1','claude-sonnet-4-5',1000,200,0,?,?)`);
  for (const at of dates) {
    finish(at, 1);
    turn.run('turn' + seq, 'XX-' + seq, 's' + seq, at, 1000 * seq, at);
  }
  const result = report();
  expect(result.ticket_rows).toHaveLength(6);
  for (const ticket of result.ticket_rows) expect(ticket.actuals.cost.usd).toBeGreaterThan(0);
  const legacy = { ...result };
  Reflect.deleteProperty(legacy, 'efficiency');
  await expect(JSON.stringify(legacy)).toMatchFileSnapshot('../fixtures/dkt595-base.txt');
});
it.each([
  [75, 'better'],
  [76, 'same'],
  [124, 'same'],
  [125, 'worse'],
] as const)('uses six complete Chicago weeks across DST at %i percent', (count, verdict) => {
  dates.forEach((at) => finish(at, 3));
  function seed(times: string[]) {
    for (const at of times) {
      const tokens = at >= dates[4]! ? count : 100;
      slot(at, tokens, at + 'a', true);
      slot(at, tokens, at + 'b');
    }
    slot('2026-12-07T06:00:00.000Z', 100000, 'current');
  }
  seed(dates);
  const state = section();
  expect(state[0]).toMatchObject({ project: 'XX', verdict });
  expect(state[0]?.weeks[0]).toMatchObject({
    week: '2026-11-30',
    finished: 3,
    context: count,
    steps: 2 / 3,
    outside: 0.5,
    usd: null,
  });
  d.sql.exec('DELETE FROM usage_slots');
  seed([...dates].reverse());
  expect(JSON.stringify(section())).toBe(JSON.stringify(state));
  d.sql.prepare('DELETE FROM usage_slots WHERE quarter_start=?').run(dates[0]);
  expect(section()[0]?.verdict).toBe('insufficient');
});
it('excludes the partial week when uploads stop Wednesday and stay offline past Monday', () => {
  for (const at of dates) {
    finish(at, 3);
    slot(at, 100, at);
  }
  expect(section()[0]?.verdict).toBe('same');
  d.sql
    .prepare("UPDATE settings SET value=? WHERE key='usage_helper_seen_at'")
    .run(JSON.stringify('2026-12-02T18:00:00.000Z'));
  const result = section()[0]!;
  expect(result.verdict).toBe('insufficient');
  expect(result.weeks[0]).toMatchObject({
    finished: 3,
    tokens: null,
    usd: null,
    context: null,
    steps: null,
    outside: null,
  });
  expect(result.weeks[1]?.tokens).toBe(100 / 3);
});
it('distinguishes observed zero, missing readings, ambiguity and unreadable weeks', () => {
  finish(monday, 1);
  slot(monday, 0, 'zero');
  expect(section()[0]?.weeks[0]).toMatchObject({ tokens: 0, outside: null });
  d.sql.exec('UPDATE usage_slots SET ambiguous_responses=1');
  expect(section()[0]?.weeks[0]?.tokens).toBeNull();
  d.sql.exec('UPDATE usage_slots SET ambiguous_responses=0');
  d.sql
    .prepare(
      "INSERT INTO settings(key,value,created_at,updated_at) VALUES('usage_notice_progress',?,?,?)",
    )
    .run(JSON.stringify({ gaps: [{ start: monday, end: null }] }), start, end);
  expect(section()[0]?.weeks[0]?.tokens).toBeNull();
  expect(section()[0]?.weeks[1]?.tokens).toBeNull();
});
// Session ordinals in the mapped project for this week only, from the DKT-588 source export.
const projectSessions = new Set([
  75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98,
  99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118,
  119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137,
  138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 157, 158,
  159, 160, 161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177,
  178, 179, 180, 181, 182, 183, 184, 185, 186, 187, 188, 189, 190, 191, 192, 193, 194, 195, 196,
  197, 198, 199, 200, 201, 202, 203, 207, 208, 213, 222, 225, 233, 234, 252, 261, 262, 263, 264,
  265, 266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281, 282, 283,
  284, 285, 286, 287, 288, 289, 290, 291, 292, 293, 294, 295, 296, 297, 298, 299, 300, 301, 302,
  303, 304, 305, 306, 307, 308, 309, 310, 311, 312, 313, 314, 315, 316, 317, 318,
]);
it('replays the mapped project at list prices, including one-hour writes once', () => {
  finish(monday, 129);
  const rows = gunzipSync(
    readFileSync(new URL('../fixtures/usage-replay/turns.csv.gz', import.meta.url)),
  )
    .toString()
    .trim()
    .split('\n');
  const insert = d.sql.prepare(
    "INSERT INTO usage_turns(key,project_key,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,output,cache_write_1h,received_at) VALUES(?,'XX','unlinked','codex',?,?,'sample',?,?,?,?,?,?,?)",
  );
  d.sql.transaction(() => {
    for (const [index, line] of rows.entries()) {
      const [epoch, session, model, ...counts] = line.split(',');
      const at = new Date(Number(epoch)).toISOString();
      if (
        at < monday ||
        at >= '2026-12-07T06:00:00.000Z' ||
        !projectSessions.has(Number(session!.slice(1)))
      )
        continue;
      insert.run(String(index), session, at, model, ...counts.map(Number), at);
    }
  })();
  d.sql.exec(
    "INSERT INTO usage_slots(id,project_key,session_id,quarter_start,provider,responses,fresh_input,cached_input,cache_write,output,created_at,updated_at) SELECT session_id,'XX',session_id,'2026-11-30T06:00:00.000Z','codex',count(*),sum(fresh_input),sum(cached_input),sum(cache_write),sum(output),min(at),max(at) FROM usage_turns GROUP BY session_id",
  );
  const week = section()[0]!.weeks[0]!;
  expect(week.finished).toBe(129);
  expect(week.steps).toBe(57200 / 129);
  expect(week.tokens).toBe(9483121992 / 129);
  expect(Math.abs(week.tokens / 73500000 - 1)).toBeLessThanOrEqual(0.01);
  expect(Math.abs(week.usd / 18.41 - 1)).toBeLessThanOrEqual(0.01);
});
