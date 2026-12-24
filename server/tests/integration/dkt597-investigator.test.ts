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
