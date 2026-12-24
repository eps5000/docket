import { setImmediate as tick } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { startDomain, type Domain } from '../us1-helpers.js';
import * as ids from '../../src/domain/ids.js';

const code = 'a'.repeat(64);
const slot = {
  project: 'RCP',
  item: 'RCP-17',
  role: 'coordinator',
  session_code: code,
  confident_tokens: 120,
  responses: 7,
};
const counts = {
  session_code: code,
  asked_at: '2026-11-01T00:00:00Z',
  done_at: '2026-11-01T01:00:00Z',
  steps: 90,
  largest_context_tokens: 100,
  most_repeated_call_count: 42,
  largest_output_bytes: 123,
  errors: 1,
  helpers_started: 2,
};
function notice(
  d: Domain,
  id: string,
  slots: unknown[] = [slot],
  reason = 'more_steps',
  checks?: unknown[],
  kind = 'unexpected',
) {
  const at = d.read().now;
  const finding = {
    sample: { sessions: reason === 'same_call_repeated' ? [code] : [] },
    quarters: [{ slots }],
    session_checks: checks,
    verdict: { unexpected: kind === 'unexpected', reason },
    ignored: 'PRIVATE LOG',
  };
  d.sql
    .prepare(
      `INSERT INTO notices(id,check_name,kind,subject,started_at,last_seen_at,ended_at,findings_json,reason_code,created_at,updated_at)
 VALUES(?,'usage',?,'usage',?,?,?,?,?,?,?)`,
    )
    .run(id, kind, at, at, at, JSON.stringify([finding]), reason, at, at);
}
function schedule(d: Domain) {
  const r = d.read();
  for (const [name, value] of Object.entries({
    usage_source: { enabled: true },
    usage_helper_seen_at: r.now,
    usage_helper_pass: {
      at: r.now,
      state: 'complete',
      provider_scan: [],
      backlog_files: 0,
      coverage_start_at: null,
    },
  }))
    d.sql
      .prepare('INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)')
      .run(name, JSON.stringify(value), r.now, r.now);
  d.services.notices.schedule(r);
}
async function race(d: Domain) {
  schedule(d);
  schedule(d);
  await tick();
  await tick();
}
const bugs = (d: Domain) =>
  d.rows<{ id: string; description_md: string }>(
    "SELECT * FROM items WHERE title LIKE 'Unexpected usage%' ORDER BY id",
  );
const notes = (d: Domain) =>
  d.rows(
    "SELECT * FROM events WHERE item_id IN (SELECT bug_item_id FROM notices) AND type='note.added' ORDER BY seq",
  );
const links = (d: Domain) =>
  d.rows(
    'SELECT * FROM links WHERE from_id IN (SELECT bug_item_id FROM notices) OR to_id IN (SELECT bug_item_id FROM notices) ORDER BY id',
  );
function setup() {
  return startDomain({ autoEstimate: false, now: new Date('2026-11-06T05:59:59Z') });
}
it('files only checked primary counts once as Docket and exposes the bug on the notice', async () => {
  const d = setup();
  try {
    const needs = () => d.services.views.needsYou(d.read(), { scope: 'all' });
    const before = needs();
    notice(d, 'a', [slot, { ...slot, session_code: 'b'.repeat(64) }], 'same_call_repeated', [
      counts,
    ]);
    await race(d);
    expect(bugs(d)).toMatchObject([
      {
        project_key: 'RCP',
        type: 'Bug',
        status: 'inbox',
        title: 'Unexpected usage - Same call repeated',
        description_md: `Tokens: 120
Steps: 90
Session (coordinator): ${code}
Peak context tokens: 100
Most repeated call: 42
Largest output bytes: 123
Consecutive failures: 1
Helpers started: 2`,
      },
    ]);
    const id = bugs(d)[0]!.id;
    expect(d.services.notices.read(d.read(), 'a').bug_id).toBe(id);
    expect(needs()).toEqual(before);
    expect(
      d.row("SELECT actor_kind FROM events WHERE item_id=? AND type='item.created'", id),
    ).toEqual({ actor_kind: 'system' });
    expect(d.row("SELECT bug_item_id FROM notices WHERE id='a'")).toEqual({ bug_item_id: id });
    expect(notes(d)).toHaveLength(0);
  } finally {
    await d.cleanup();
  }
});
async function sequence(reverse: boolean) {
  const d = setup();
  let n = 0;
  const spy = vi
    .spyOn(ids, 'newId')
    .mockImplementation((prefix) => prefix + '_' + String(++n).padStart(26, '0'));
  try {
    const slots = [
      slot,
      { ...slot, item: 'RCP-18', session_code: 'b'.repeat(64) },
      { ...slot, project: 'ZZ', confident_tokens: 121 },
    ];
    for (const id of reverse ? ['b', 'a'] : ['a', 'b'])
      notice(d, id, reverse ? [...slots].reverse() : slots);
    await race(d);
    expect(bugs(d)).toHaveLength(1);
    expect(bugs(d)[0]!.description_md).toBe(
      `Tokens: 240\nSteps: 14\nSession (coordinator): ${code}\nSession (coordinator): ${'b'.repeat(64)}`,
    );
    expect(notes(d)).toHaveLength(1);
    d.sql.prepare("UPDATE items SET status='done' WHERE id=?").run(bugs(d)[0]!.id);
    notice(d, 'c', slots);
    await race(d);
    expect(bugs(d)).toHaveLength(2);
    expect(links(d)).toMatchObject([{ type: 'relates' }]);
    return JSON.stringify([
      bugs(d),
      notes(d),
      links(d),
      d.rows('SELECT id,bug_item_id FROM notices ORDER BY id'),
    ]);
  } finally {
    spy.mockRestore();
    await d.cleanup();
  }
}
it('persists identical whole bugs, notes and links across batch permutations and concurrent replay', async () => {
  expect(await sequence(true)).toBe(await sequence(false));
});
it('serializes the last Chicago slot, still notes repeats and resets at local midnight', async () => {
  const d = setup();
  try {
    notice(d, 'a');
    await race(d);
    notice(d, 'b', [{ ...slot, item: 'RCP-18' }]);
    notice(d, 'c', [{ ...slot, item: 'RCP-19' }]);
    notice(d, 'd', [{ ...slot, confident_tokens: 222 }]);
    await race(d);
    expect(bugs(d)).toHaveLength(2);
    expect(notes(d)).toHaveLength(1);
    expect(JSON.stringify(notes(d))).toContain('222');
    expect(d.row("SELECT bug_item_id FROM notices WHERE id='c'")).toEqual({ bug_item_id: null });
    d.clock.advance(1000);
    d.write(d.read().actor, (w, s) => s.notices.answer(w, 'c', undefined, 'useful', true));
    notice(d, 'e', [{ ...slot, item: 'RCP-20' }]);
    await race(d);
    expect(bugs(d)).toHaveLength(3);
    expect(d.services.notices.read(d.read(), 'c').bug_id).toBeNull();
    expect(d.services.notices.read(d.read(), 'e').bug_id).toBeTruthy();
  } finally {
    await d.cleanup();
  }
});
it('attaches a capped observation once its cause has an open bug on a later day', async () => {
  const d = setup();
  try {
    notice(d, 'a');
    notice(d, 'b', [{ ...slot, item: 'RCP-18' }]);
    notice(d, 'c', [{ ...slot, item: 'RCP-19', confident_tokens: 333 }]);
    await race(d);
    expect(d.services.notices.read(d.read(), 'c').bug_id).toBeNull();
    d.clock.advance(1000);
    notice(d, 'e', [{ ...slot, item: 'RCP-19' }]);
    schedule(d);
    await tick();
    await tick();
    expect(bugs(d)).toHaveLength(3);
    expect(notes(d)).toHaveLength(1);
    expect(JSON.stringify(notes(d))).toContain('333');
    expect(d.services.notices.read(d.read(), 'c').bug_id).toBe(
      d.services.notices.read(d.read(), 'e').bug_id,
    );
  } finally {
    await d.cleanup();
  }
});
it('skips missing, expected, outside, ambiguous and unconfirmed causes', async () => {
  const d = setup();
  try {
    notice(d, 'a', [slot], 'more_work', [], 'expected');
    notice(d, 'b', [{ ...slot, item: null, role: 'outside' }]);
    notice(d, 'c', [slot], 'not_clear');
    notice(d, 'd', [slot, { ...slot, item: 'RCP-18', role: 'producer' }]);
    for (const [i, list] of [
      undefined,
      [],
      [{ session_code: code, done_at: null }],
      [{ session_code: code, done_at: counts.done_at }],
    ].entries())
      notice(d, 'p' + i, [slot], 'same_call_repeated', list);
    await race(d);
    expect(bugs(d)).toMatchObject([{ title: 'Unexpected usage - Not clear' }]);
    expect(d.services.notices.read(d.read(), 'c').bug_id).toBe(bugs(d)[0]!.id);
    expect(d.services.notices.read(d.read(), 'd').reason).toBe('not_clear');
    expect(
      d.services.notices
        .list(d.read(), { scope: 'all', limit: 50 })
        .notices.find((n) => n.id === 'd')?.reason,
    ).toBe('not_clear');
  } finally {
    await d.cleanup();
  }
});
it('commits the pass before filing and isolates a failed filing for retry', async () => {
  const d = setup();
  try {
    notice(d, 'a');
    d.sql.exec(
      "CREATE TRIGGER reject_bug BEFORE INSERT ON items BEGIN SELECT RAISE(ABORT,'failure'); END",
    );
    const create = vi.spyOn(d.server.runtime.services.items, 'create');
    schedule(d);
    await tick();
    expect(create).not.toHaveBeenCalled();
    expect(d.row("SELECT key FROM settings WHERE key='usage_notice_progress'")).toBeTruthy();
    await tick();
    expect(bugs(d)).toEqual([]);
    expect(create).toHaveBeenCalledOnce();
    create.mockRestore();
    d.sql.exec('DROP TRIGGER reject_bug');
    await race(d);
    expect(bugs(d)).toHaveLength(1);
  } finally {
    await d.cleanup();
  }
});
