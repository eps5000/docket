import { expect, it } from 'vitest';
import { startDomain } from '../us1-helpers.js';
import {
  sessionCode,
  sessionRequest,
  ingestSession,
} from '../../src/domain/usage-ingest/session.js';
import { rule } from '../../src/domain/notices/rule.js';
import { runNotices, type Evidence } from '../../src/domain/notices/service.js';
import { verdictFor } from '../../src/domain/notices/reason.js';

const ordinary = {
  steps: 12,
  largest_context_tokens: 5000,
  most_repeated_call_count: 1,
  largest_output_bytes: 200,
  errors: 0,
  helpers_started: 0,
};
const long = { ...ordinary, steps: 100000, largest_context_tokens: 1000000 };
const spike = 'sun';
async function replay(
  names: string[],
  reverse = false,
  placed = true,
  unavailable = false,
  upgrade = false,
) {
  const d = startDomain();
  try {
    const now = d.clock.now().getTime();
    const iso = (i: number) => new Date(now - i * rule.quarter).toISOString();
    const set = d.sql.prepare(
      'INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)',
    );
    set.run('usage_source', JSON.stringify({ enabled: true }), iso(0), iso(0));
    set.run(
      'usage_helper_pass',
      JSON.stringify({
        state: 'complete',
        coverage_start_at: iso(224),
        at: iso(0),
        backlog_files: 0,
        provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines: 1 }],
      }),
      iso(0),
      iso(0),
    );
    const insert = d.sql
      .prepare(`INSERT INTO usage_slots(id,project_key,item_id,link,role,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at)
 VALUES(?,'RCP',?,?,?, ?,?,'codex',10,?,?,?)`);
    for (let i = 224; i > 0; i--)
      insert.run(
        'base' + i,
        'RCP-17',
        'ticket',
        'coordinator',
        'base' + i,
        iso(i),
        100,
        iso(i),
        iso(i),
      );
    for (const name of names)
      insert.run(
        name,
        placed ? 'RCP-17' : null,
        placed ? 'ticket' : 'unlinked',
        placed ? 'coordinator' : 'outside',
        name,
        iso(2),
        200,
        iso(2),
        iso(2),
      );
    set.run('usage_helper_seen_at', JSON.stringify(iso(0)), iso(0), iso(0));
    const r = d.read();
    const notice = () =>
      d.row<{
        findings_json: string;
        reason_code: string;
        asks_json: string;
        numbers_json: string;
        started_at: string;
      }>('SELECT * FROM notices');
    let original: string | undefined;
    if (upgrade) {
      runNotices(r, verdictFor, {
        state: 'complete',
        at: iso(1),
        coverage_start_at: iso(224),
        backlog_files: 0,
        provider_scan: [{ logs_grew: 1, usage_lines: 1 }],
      });
      const legacy = (JSON.parse(notice().findings_json) as Evidence[])[0]!;
      delete legacy.session_checks;
      const verdict = verdictFor(legacy);
      if ('status' in verdict) throw Error('missing legacy evidence');
      original = JSON.stringify({ ...legacy, verdict });
      d.sql.prepare('DELETE FROM notice_sessions').run();
      d.sql
        .prepare('UPDATE notices SET findings_json=?,reason_code=?')
        .run('[' + original + ']', verdict.reason);
    }
    runNotices(r);
    const before = notice();
    expect(Date.parse(before.started_at) - Date.parse(iso(2))).toBeLessThanOrEqual(rule.span);
    expect(Date.parse(before.started_at)).toBeGreaterThan(Date.parse(iso(2)));
    const findings = () => JSON.parse(notice().findings_json) as Evidence[];
    const { tokens, busy } = findings().at(-1)!.sample;
    expect(tokens).toBeLessThan(rule.high * busy);
    if (!placed) {
      expect(d.rows('SELECT * FROM notice_sessions')).toEqual([]);
    }
    const link = d.sql.prepare(
      `INSERT INTO usage_turns(key,project_key,item_id,link,client,session_id,at,workspace,received_at) VALUES (?,'RCP','RCP-17','ticket','codex',?,?,'example',?)`,
    );
    if (placed)
      for (const name of reverse ? [...names].reverse() : names) {
        link.run(name, name, iso(2), iso(0));
        const request = sessionRequest(r.db);
        expect(request).toEqual({ client: 'codex', session_id: name });
        ingestSession(r.db, {
          ...request!,
          checked_at: iso(0),
          ...(unavailable
            ? { unavailable: true as const }
            : {
                ...(name === spike ? long : ordinary),
                tools: [{ name: 'exampleTool', count: 2 }],
              }),
        });
        runNotices(r);
        expect(sessionRequest(r.db)).toBeNull();
      }
    if (original) {
      for (let i = 0; i < 3; i++) {
        runNotices(r);
        expect.soft(JSON.stringify(findings()[0])).toBe(original);
        expect
          .soft(notice().reason_code)
          .toBe(placed ? 'very_long_conversation' : 'outside_your_tickets');
      }
    }
    const after = notice();
    if (placed)
      expect(findings().at(-1)).toMatchObject({
        session_checks: names
          .map(sessionCode)
          .sort()
          .map((session_code) => ({ session_code, asked_at: iso(0), done_at: iso(0) })),
      });
    expect(after.asks_json).toBe(before.asks_json);
    expect(after.numbers_json).toBe(before.numbers_json);
    expect(after.findings_json).not.toContain('exampleTool');
    const rows = d.rows('SELECT * FROM notice_sessions ORDER BY id');
    expect(rows).toHaveLength(placed ? names.length : 0);
    const state = () =>
      JSON.stringify([
        d.rows('SELECT * FROM notices ORDER BY id'),
        d.rows('SELECT * FROM notice_sessions ORDER BY id'),
        d.rows("SELECT * FROM settings WHERE key='usage_notice_progress'"),
      ]);
    const bytes = state();
    runNotices(r);
    expect(state()).toBe(bytes);
    return { bytes, evidence: findings().at(-1)!, reason: after.reason_code };
  } finally {
    await d.cleanup();
  }
}

it('checks the quiet-day runaway once and refreshes it in the same quarter', async () => {
  const { evidence, reason } = await replay([spike]);
  expect(reason).toBe('very_long_conversation');
  expect(evidence).toMatchObject({
    session_checks: [{ session_code: sessionCode(spike), ...long }],
  });
});
it('persists identical bytes under slot and reply permutations', async () => {
  const names = [spike, 'moon'];
  const first = await replay(names);
  expect((await replay(names, true)).bytes).toBe(first.bytes);
  expect((await replay([...names].reverse())).bytes).toBe(first.bytes);
});
it('never checks outside sessions', async () => {
  const { reason, evidence } = await replay([spike], false, false);
  expect(reason).toBe('not_clear');
  expect(evidence).toMatchObject({ session_checks: [] });
});
it('keeps unavailable distinct from ordinary', async () => {
  const { reason, evidence } = await replay([spike], false, true, true);
  expect(reason).toBe('not_clear');
  expect(evidence).toMatchObject({ session_checks: [{ done_at: expect.any(String) }] });
});
it('names each measured cause and leaves ordinary counts unclear', async () => {
  const { evidence } = await replay([spike], false, false);
  const slot = evidence.quarters
    .flatMap((q) => q.slots)
    .find((s) => s.session_code === sessionCode(spike))!;
  Object.assign(slot, { role: 'coordinator', item: 'RCP-17' });
  for (const [counts, reason] of [
    [long, 'very_long_conversation'],
    [{ ...ordinary, most_repeated_call_count: 10000 }, 'same_call_repeated'],
    [{ ...ordinary, largest_output_bytes: 1000000000 }, 'very_large_outputs'],
    [{ ...ordinary, errors: 10000 }, 'many_failures_in_a_row'],
    [{ ...ordinary, helpers_started: 10000 }, 'many_helpers_started'],
    [ordinary, 'not_clear'],
  ] as const) {
    const input = {
      ...evidence,
      session_checks: [
        {
          session_code: slot.session_code,
          asked_at: new Date(evidence.at).toISOString(),
          done_at: new Date(evidence.at).toISOString(),
          ...counts,
        },
      ],
    };
    expect.soft(verdictFor(input)).toMatchObject({ unexpected: true, reason });
  }
});

it('preserves legacy outside finding bytes and displayed attribution across later passes', async () => {
  await replay([spike], false, false, false, true);
});
it('applies a new reply only to the requesting finding after an upgrade', async () => {
  await replay([spike], false, true, false, true);
});
