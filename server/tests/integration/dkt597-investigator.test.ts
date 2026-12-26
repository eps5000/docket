import { sessionCode } from '../../src/domain/usage-ingest/session.js';
import { runNotices } from '../../src/domain/notices/service.js';
import { requestedBrief, isRequested, requestedSql } from '../../src/domain/requested-workers.js';
import { endRequestedChildrenForItem } from '../../src/domain/run-children.js';
import { insertProject } from '../helpers.js';
import { setImmediate as tick } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { startDomain, type Domain } from '../us1-helpers.js';
import { SYSTEM_ACTOR, OWNER_ACTOR } from '../../src/domain/write.js';
import * as ids from '../../src/domain/ids.js';
import * as investigations from '../../src/domain/notices/investigate.js';
import * as words from '../../../shared/src/notices/wording.js';
let d: Domain;
afterEach(async () => {
  vi.restoreAllMocks();
  await d.cleanup();
});
function setup(workers = true) {
  d = startDomain({ seed: false, autoEstimate: false });
  insertProject(d.server.runtime.db, 'RCP');
  const at = d.read().now;
  for (const [key, value] of Object.entries({
    usage_source: { enabled: true },
    usage_helper_seen_at: at,
    usage_helper_pass: {
      state: 'complete',
      at,
      provider_scan: [],
      backlog_files: 0,
      coverage_start_at: null,
    },
  }))
    d.sql
      .prepare('INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)')
      .run(key, JSON.stringify(value), at, at);
  if (workers)
    d.sql
      .exec(`UPDATE worker_settings SET started_by='docket',role_agents_json='{"investigator":"fake"}' WHERE project_key='RCP';
 INSERT INTO worker_machines(id,name,kind,slots,sort,state) VALUES ('wm_test','Local','local',2,0,'working');`);
}
function notice(id: string, primary = false, complete = true) {
  const at = d.read().now,
    code = 'a'.repeat(64);
  const finding = {
    sample: { sessions: primary ? [code] : [] },
    quarters: [
      {
        slots: [
          {
            project: 'RCP',
            item: 'RCP-17',
            role: 'planner',
            session_code: code,
            confident_tokens: 100,
            responses: 1,
          },
        ],
      },
    ],
    session_checks: complete
      ? [
          {
            session_code: code,
            asked_at: at,
            done_at: at,
            steps: 1,
            largest_context_tokens: 10,
            most_repeated_call_count: 1,
            largest_output_bytes: 2,
            errors: 0,
            helpers_started: 0,
          },
        ]
      : [],
    verdict: { reason: 'not_clear', unexpected: true },
  };
  d.sql
    .prepare(
      "INSERT INTO notices(id,check_name,kind,subject,started_at,last_seen_at,ended_at,findings_json,reason_code,created_at,updated_at) VALUES(?,'usage','unexpected','usage',?,?,?,?,'not_clear',?,?)",
    )
    .run(id, at, at, at, JSON.stringify([finding]), at, at);
}
async function pass() {
  for (let i = 0; i < 2; i++) d.services.notices.schedule(d.read());
  await tick();
  await tick();
  await tick();
}
const read = (id = 'a') => d.services.notices.read(d.read(), id);
const workers = () =>
  d.rows<{ id: string; run_id: string }>(
    "SELECT * FROM dispatches WHERE role='investigator' ORDER BY id",
  );
it('files both unclear scopes but never a pending check, and gives triage words only for known state', async () => {
  setup(false);
  notice('a');
  notice('b', true);
  notice('c', true, false);
  await pass();
  expect(read().bug_id).toBeTruthy();
  expect(read('b').bug_id).toBeTruthy();
  expect(read('b').bug_id).not.toBe(read().bug_id);
  expect(read('c').bug_id).toBeNull();
  expect(workers()).toEqual([]);
  expect(read().investigation_state).toBe('not_needed');
  expect(words.triageWords(read())).toBe(`Docket filed ${read().bug_id} for you to triage.`);
  expect(words.triageWords({ bug_id: read().bug_id })).toBeUndefined();
});
async function request(reverse = false) {
  setup();
  let n = 0;
  vi.spyOn(ids, 'newId').mockImplementation(
    (prefix) => prefix + '_' + String(++n).padStart(26, '0'),
  );
  for (const id of reverse ? ['b', 'a'] : ['a', 'b']) notice(id, id === 'b');
  await pass();
  expect(workers()).toMatchObject([
    { requested_by: 'docket', item_id: read().bug_id, state: 'queued' },
  ]);
  const worker = workers()[0]!;
  expect(d.row('SELECT is_lead,parent_run_id FROM runs WHERE id=?', worker.run_id)).toEqual({
    is_lead: 0,
    parent_run_id: null,
  });
  expect(read().investigation_state).toBe('pending');
  return worker;
}
function bind(id: string) {
  const at = d.read().now;
  d.sql.prepare("UPDATE dispatches SET state='working' WHERE id=?").run(id);
  d.sql
    .prepare(
      "INSERT INTO worker_sessions(id,dispatch_id,agent,acp_session_id,started_at,created_at,updated_at) VALUES('sample',?,'fake','alpha',?,?,?)",
    )
    .run(id, at, at, at);
}
const sweep = () => d.write(SYSTEM_ACTOR, (w) => investigations.sweepInvestigators(w));
function usage(name: string, tokens: number) {
  const at = d.read().now;
  d.sql
    .prepare(
      "INSERT INTO usage_slots(id,project_key,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES(?,'RCP',?,?,'codex',1,?,?,?)",
    )
    .run(name, name, at, tokens, at, at);
}
const messages = () => d.rows('SELECT * FROM worker_messages');
it('uses the own session once and only a due system stop can interrupt that exact run', async () => {
  const { id, run_id } = await request();
  bind(id);
  usage('other', 2000000);
  usage('alpha', 999999);
  sweep();
  expect(messages()).toEqual([]);
  expect(read().investigation_state).toBe('running');
  d.sql.exec("UPDATE usage_slots SET output=1 WHERE session_id='alpha'");
  sweep();
  sweep();
  expect(messages()).toMatchObject([{ from: 'docket', dispatch_id: id }]);
  const stop = (actor: typeof SYSTEM_ACTOR) =>
    d.write(actor, (w) => investigations.stopInvestigator(w, id, run_id));
  expect(stop(SYSTEM_ACTOR)).toBe(false);
  d.clock.advance(600000);
  expect(stop(OWNER_ACTOR)).toBe(false);
  d.sql.prepare("UPDATE dispatches SET requested_by='producer' WHERE id=?").run(id);
  expect(stop(SYSTEM_ACTOR)).toBe(false);
  d.sql.prepare("UPDATE dispatches SET requested_by='docket' WHERE id=?").run(id);
  expect(d.write(SYSTEM_ACTOR, (w) => investigations.stopInvestigator(w, id, 'other'))).toBe(false);
  sweep();
  sweep();
  expect(messages()).toHaveLength(1);
  expect(d.row('SELECT state FROM runs WHERE id=?', run_id)).toEqual({ state: 'interrupted' });
  expect(workers()).toMatchObject([
    { stopped_by_owner_at: null, end_reason: 'investigator_limit' },
  ]);
  expect(read().investigation_state).toBe('failed');
});
it('fails closed on absent usage after grace and preserves serialized results across arrival orders', async () => {
  async function scenario(reverse: boolean) {
    const { id } = await request(reverse);
    bind(id);
    sweep();
    expect(messages()).toHaveLength(0);
    d.clock.advance(21 * 60000);
    sweep();
    expect(messages()).toHaveLength(1);
    d.clock.advance(600000);
    sweep();
    return JSON.stringify([
      workers(),
      messages(),
      read(),
      read('b'),
      d.rows(
        "SELECT at,actor_kind,item_id,summary,data FROM events WHERE type='worker.updated' ORDER BY seq",
      ),
    ]);
  }
  const first = await scenario(false);
  await d.cleanup();
  vi.restoreAllMocks();
  expect(await scenario(true)).toBe(first);
});
it('retries admission after failure, keeps one pending and waits 24 hours from session start across bugs', async () => {
  setup();
  notice('a');
  notice('b', true);
  d.sql.exec('UPDATE worker_settings SET held=1');
  await pass();
  expect(read().bug_id).toBeTruthy();
  expect(workers()).toHaveLength(0);
  d.sql.exec('UPDATE worker_settings SET held=0');
  await pass();
  expect(workers()).toHaveLength(1);
  const first = workers()[0]!;
  const advance = async (ms: number) => {
    d.clock.advance(ms);
    const now = d.read().now;
    d.sql
      .prepare("UPDATE settings SET value=? WHERE key='usage_helper_seen_at'")
      .run(JSON.stringify(now));
    d.sql
      .prepare("UPDATE settings SET value=json_set(value,'$.at',?) WHERE key='usage_helper_pass'")
      .run(now);
    await pass();
  };
  await advance(86400000);
  expect(workers()).toHaveLength(1);
  bind(first.id);
  d.sql.prepare("UPDATE runs SET state='finished' WHERE id=?").run(first.run_id);
  d.sql.prepare("UPDATE dispatches SET state='ended' WHERE id=?").run(first.id);
  await advance(86399999);
  expect(workers()).toHaveLength(1);
  expect(read().investigation_state).toBe('done');
  await advance(1);
  expect(workers()).toHaveLength(2);
  expect(read('b').investigation_state).toBe('pending');
});

it('never stops a dispatch with no authentic request even if the names and timing match', async () => {
  const worker = await request();
  bind(worker.id);
  usage('alpha', 1000000);
  sweep();
  d.clock.advance(600000);
  d.sql.exec(
    "UPDATE events SET data=json_remove(data,'$.investigator') WHERE json_type(data,'$.investigator') IS NOT NULL",
  );
  expect(
    d.write(SYSTEM_ACTOR, (w) => investigations.stopInvestigator(w, worker.id, worker.run_id)),
  ).toBe(false);
  expect(workers()).toMatchObject([{ state: 'working' }]);
});
it('releases the queued slot on closure and gives the request a producer-free privacy brief', async () => {
  const worker = await request();
  const bug = read().bug_id!;
  const brief = requestedBrief(
    d.server.runtime.db,
    { item_id: bug, run_id: worker.run_id, role: 'investigator', requested_by: 'docket' },
    { path: 'sample', base_ref: 'origin/main' },
  );
  expect.soft(brief).not.toMatch(/producer|coordinator/i);
  expect
    .soft(brief)
    .toContain(
      'Never include message text, commands, file names, paths or folder names of unplaced sessions.',
    );
  d.sql.prepare("UPDATE items SET status='canceled' WHERE id=?").run(bug);
  d.write(SYSTEM_ACTOR, (w) =>
    endRequestedChildrenForItem(w, { id: bug, project_key: 'RCP' }, 'canceled'),
  );
  expect(workers()).toMatchObject([{ state: 'ended' }]);
  await pass();
  expect(workers()).toHaveLength(2);
  expect(read('b').investigation_state).toBe('pending');
});
it('leaves out only authenticated investigator usage before comparing and storing evidence', async () => {
  const worker = await request();
  bind(worker.id);
  const now = d.clock.now().getTime();
  const iso = (q: number) => new Date(now - q * 900000).toISOString();
  const insert = d.sql.prepare(
    "INSERT INTO usage_slots(id,project_key,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES(?,'RCP',?,?,'codex',10,?,?,?)",
  );
  for (let i = 1; i <= 224; i++) insert.run('base' + i, 'base', iso(i), 100, iso(i), iso(i));
  for (let i = 1; i <= 12; i++) insert.run('extra' + i, 'alpha', iso(i), 100000, iso(i), iso(i));
  const check = () => {
    const seen: unknown[] = [];
    d.sql.exec('SAVEPOINT comparison;DELETE FROM notices;');
    try {
      runNotices(
        d.read(),
        (input) => {
          seen.push(input);
          return { unexpected: false, reason: 'more_work' };
        },
        {
          state: 'complete',
          at: iso(0),
          coverage_start_at: iso(224),
          backlog_files: 0,
          provider_scan: [],
        },
      );
      return { seen, rows: d.rows('SELECT findings_json FROM notices') };
    } finally {
      d.sql.exec('ROLLBACK TO comparison;RELEASE comparison;');
    }
  };
  expect(check()).toEqual({ seen: [], rows: [] });
  d.sql.exec(
    "UPDATE usage_slots SET session_id='other',role='investigator' WHERE session_id='alpha'",
  );
  const normal = check();
  expect(normal.seen.length).toBeGreaterThan(0);
  expect(normal.rows.length).toBeGreaterThan(0);
  insert.run('extra', 'alpha', iso(1), 9000000, iso(1), iso(1));
  d.sql
    .prepare(
      "INSERT INTO usage_outside(id,session_code,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES('outside',?,?,'codex',10,9000000,?,?)",
    )
    .run(sessionCode('alpha'), iso(2), iso(2), iso(2));
  expect(check()).toEqual(normal);
});
it('requires an eligible notice even at the internal service boundary', async () => {
  setup();
  notice('a');
  d.sql.exec('UPDATE worker_settings SET held=1');
  await pass();
  const bug = read().bug_id!;
  d.sql.exec("UPDATE worker_settings SET held=0; UPDATE notices SET reason_code='more_steps'");
  d.fails(SYSTEM_ACTOR, (w, s) => s.runs.requestInvestigator(w, bug), 'forbidden');
  expect(workers()).toHaveLength(0);
});
it.each(['stale', 'ambiguous', 'unreadable'])(
  'bounds %s usage even without uploads',
  async (kind) => {
    const worker = await request();
    bind(worker.id);
    usage('alpha', 123);
    d.clock.advance(300000);
    if (kind === 'ambiguous')
      d.sql.prepare('UPDATE usage_slots SET ambiguous_responses=1,updated_at=?').run(d.read().now);
    if (kind === 'unreadable') d.sql.exec('ALTER TABLE usage_slots RENAME TO unreadable_slots');
    sweep();
    expect(messages()).toHaveLength(1);
    d.clock.advance(599999);
    sweep();
    expect(workers()).toMatchObject([{ state: 'working' }]);
    d.clock.advance(1);
    sweep();
    expect(workers()).toMatchObject([{ state: 'ending' }]);
  },
);
it('does not rewrite unplaced unclear evidence on replay', async () => {
  setup(false);
  notice('a', true);
  d.sql.exec(
    // DKT-830: removing the ticket alone still leaves a placed planner.
    `UPDATE notices SET findings_json=json_set(findings_json,
      '$[0].quarters[0].slots[0].item',NULL,'$[0].quarters[0].slots[0].role','outside')`,
  );
  const before = read();
  await pass();
  expect(read()).toEqual(before);
});
it('requires a persisted system stop for the poll instruction and preserves it over a racing end', async () => {
  const worker = await request();
  bind(worker.id);
  const token = 'fake';
  d.sql
    .prepare(
      "UPDATE dispatches SET lease_token_hash=?,runner_id='test',lease_until=?,end_reason='investigator_limit' WHERE id=?",
    )
    .run(sessionCode(token), new Date(d.clock.now().getTime() + 3600000).toISOString(), worker.id);
  const heartbeat = () =>
    d.write(SYSTEM_ACTOR, (w, s) =>
      s.dispatches.heartbeat(w, {
        runner_id: 'test',
        machines: [{ id: 'wm_test', state: 'working', facts: {} }],
        workers: [
          {
            dispatch_id: worker.id,
            lease_token: token,
            process_state: 'alive',
            turn_state: 'running',
          },
        ],
      }),
    );
  expect.soft(heartbeat().instructions).toEqual([]);
  usage('alpha', 1000000);
  sweep();
  d.clock.advance(600000);
  sweep();
  expect(heartbeat().instructions).toMatchObject([
    { action: 'stop', reason: 'investigator_limit' },
  ]);
  d.write(SYSTEM_ACTOR, (w, s) =>
    s.dispatches.end(w, worker.id, token, { outcome: 'failed', reason: 'Turn ended' }),
  );
  expect(workers()).toMatchObject([
    { state: 'ended', end_outcome: 'interrupted', end_reason: 'investigator_limit' },
  ]);
});
it('a pending request alone prevents a second start with both machine and project capacity remaining', async () => {
  setup();
  d.sql.exec('UPDATE worker_settings SET total_workers=4; UPDATE worker_machines SET slots=4');
  notice('a');
  notice('b', true);
  await pass();
  expect(workers()).toHaveLength(1);
  expect(read('b').investigation_state).toBe('not_needed');
  // Control: occupy the same slot with a different role. Admission now succeeds.
  d.sql.exec("UPDATE dispatches SET role='verifier'");
  await pass();
  expect(workers()).toMatchObject([{ item_id: read('b').bug_id }]);
});
it('does not launch even a previously eligible request after a filing rollback and retries after commit', async () => {
  setup();
  d.sql.exec('UPDATE worker_settings SET held=1');
  notice('a');
  await pass();
  expect(read().bug_id).toBeTruthy();
  d.sql.exec(
    "UPDATE worker_settings SET held=0; CREATE TRIGGER reject_filing BEFORE INSERT ON items WHEN NEW.type='Bug' BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  notice('b', true);
  await pass();
  expect(read('b').bug_id).toBeNull();
  expect(workers()).toEqual([]);
  d.sql.exec('DROP TRIGGER reject_filing');
  await pass();
  expect(read('b').bug_id).toBeTruthy();
  expect(workers()).toMatchObject([{ item_id: read().bug_id }]);
});
it('preserves whole unclear bug, repeat note and link bytes through the filing cap and closure', async () => {
  async function scenario(reverse: boolean) {
    setup(false);
    let n = 0;
    vi.spyOn(ids, 'newId').mockImplementation(
      (prefix) => prefix + '_' + String(++n).padStart(26, '0'),
    );
    const batch = ['a', 'b', 'c', 'd', 'e'];
    for (const id of reverse ? batch.reverse() : batch) {
      notice(id, id !== 'a' && id !== 'b');
      if (id === 'e')
        d.sql
          .prepare(
            "UPDATE notices SET findings_json=json_set(findings_json,'$[0].quarters[0].slots[0].item','RCP-99') WHERE id=?",
          )
          .run(id);
    }
    const bugs = () =>
      d.rows<{ description_md: string }>("SELECT * FROM items WHERE type='Bug' ORDER BY id");
    const notes = () => d.rows("SELECT * FROM events WHERE type='note.added' ORDER BY seq");
    await pass();
    expect(bugs()).toHaveLength(2);
    expect(read().bug_id).toBe(read('b').bug_id);
    expect(read('c').bug_id).toBe(read('d').bug_id);
    expect(read('e').bug_id).toBeNull();
    expect(notes()).toHaveLength(2);
    expect.soft(bugs()[0]!.description_md).toBe('Tokens: 100\nSteps: 1');
    expect(bugs()[1]!.description_md).toContain('Session (planner): ' + 'a'.repeat(64));
    expect.soft(JSON.stringify(notes()[0])).not.toContain('Session (');
    const old = read().bug_id;
    d.sql.prepare("UPDATE items SET status='done' WHERE id=?").run(old);
    d.clock.advance(86400000);
    const at = d.read().now;
    d.sql
      .prepare("UPDATE settings SET value=? WHERE key='usage_helper_seen_at'")
      .run(JSON.stringify(at));
    d.sql
      .prepare("UPDATE settings SET value=json_set(value,'$.at',?) WHERE key='usage_helper_pass'")
      .run(at);
    notice('f');
    notice('g');
    await pass();
    expect(bugs()).toHaveLength(3);
    expect(read('f').bug_id).not.toBe(old);
    expect(read('g').bug_id).toBe(read('f').bug_id);
    expect(notes()).toHaveLength(3);
    const links = d.rows('SELECT * FROM links ORDER BY id');
    expect(links).toMatchObject([{ from_id: read('f').bug_id, to_id: old, type: 'relates' }]);
    return JSON.stringify([
      bugs(),
      notes(),
      links,
      d.rows('SELECT id,bug_item_id FROM notices ORDER BY id'),
    ]);
  }
  const bytes = await scenario(false);
  await d.cleanup();
  vi.restoreAllMocks();
  expect(await scenario(true)).toBe(bytes);
});
it('preserves the 1eaa8084 requester truth table outside the Docket investigator in SQL and TypeScript', () => {
  setup(false);
  const query = d.sql
    .prepare(`SELECT ${requestedSql('d')} FROM (SELECT ? requested_by,? role) d`)
    .pluck();
  const roles = ['implementer', 'takeover', 'planner', 'verifier', 'reviewer', 'investigator'];
  for (const requested_by of ['producer', 'owner', 'docket']) {
    const baseline =
      requested_by === 'producer' ? '111111' : requested_by === 'owner' ? '000000' : '000001';
    expect(roles.map((role) => Number(isRequested({ role, requested_by }))).join('')).toBe(
      baseline,
    );
    expect(roles.map((role) => query.get(requested_by, role)).join('')).toBe(baseline);
  }
});
