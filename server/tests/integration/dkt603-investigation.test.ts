import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { insertProject } from '../helpers.js';
import { setImmediate as tick } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { startDomain, type Domain } from '../us1-helpers.js';
import * as ids from '../../src/domain/ids.js';
import * as investigations from '../../src/domain/notices/investigate.js';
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
async function request(reverse = false, primary = false) {
  setup();
  let n = 0;
  vi.spyOn(ids, 'newId').mockImplementation(
    (prefix) => prefix + '_' + String(++n).padStart(26, '0'),
  );
  for (const id of reverse ? ['b', 'a'] : ['a', 'b']) notice(id, primary ? id === 'a' : id === 'b');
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
function note(run: string, text: string) {
  d.sql
    .prepare(
      "INSERT INTO events(mutation_id,at,actor_kind,run_id,item_id,type,summary,data) VALUES('sample',?,'agent',?,?,'note.added',?,?)",
    )
    .run(d.read().now, run, read().bug_id, text, JSON.stringify({ text }));
}
const state = (s: string) =>
  d.sql.prepare("UPDATE notices SET investigation_state=? WHERE id='a'").run(s);
it('tracks the sweeper limit, freshness and deduplication without leaking identifiers', async () => {
  const { id } = await request();
  expect(read()).toMatchObject({ investigation: { status: 'pending', used: null } });
  bind(id);
  sweep();
  expect(read()).toMatchObject({ investigation: { status: 'running', used: null } });
  usage('alpha', 0);
  usage('other', 3);
  expect(read()).toMatchObject({ investigation: { used: 0 } });
  d.sql.exec(
    'UPDATE worker_sessions SET mcp_session_id=acp_session_id; UPDATE usage_slots SET fresh_input=999993,cached_input=1,cache_write=2,output=3',
  );
  sweep();
  expect(messages()).toHaveLength(0);
  expect(read()).toMatchObject({ investigation: { used: 999999, limit: 1000000 } });
  d.sql.exec('UPDATE usage_slots SET output=4');
  sweep();
  expect(messages()).toHaveLength(1);
  expect(read()).toMatchObject({ investigation: { used: 1000000 } });
  d.sql.exec('UPDATE usage_slots SET ambiguous_responses=1');
  expect(read()).toMatchObject({ investigation: { used: null } });
  d.sql.exec('UPDATE usage_slots SET ambiguous_responses=0');
  d.clock.advance(300000);
  expect(read()).toMatchObject({ investigation: { used: null } });
});
it.each(['stopped', 'lost', 'never_started', 'failed'])(
  'distinguishes %s and preserves the bug',
  async (status) => {
    const { id } = await request(),
      bug = read().bug_id;
    if (status !== 'never_started') bind(id);
    d.sql
      .prepare('UPDATE dispatches SET state=?,end_reason=? WHERE id=?')
      .run(
        status === 'failed' ? 'ended' : 'lost',
        status === 'stopped' ? 'investigator_limit' : null,
        id,
      );
    state('failed');
    expect(read()).toMatchObject({ bug_id: bug, investigation: { status } });
  },
);
it.each([
  ['not_clear', 'not_clear'],
  ['more_steps', 'more_steps'],
  ['', 'empty'],
  ['maybe more_steps', 'unavailable'],
])('projects only exact answers (%s), independent of arrival order', async (text, answer) => {
  const { id, run_id } = await request();
  bind(id);
  sweep();
  state('done');
  expect(read()).toMatchObject({ investigation: { answer: null } });
  note(run_id, text);
  const first = JSON.stringify(read());
  expect(read()).toMatchObject({ investigation: { status: 'done', answer } });
  expect(first).not.toContain('maybe');
  d.sql.exec("DELETE FROM events WHERE type='note.added'");
  state('running');
  note(run_id, text);
  expect(read()).toMatchObject({ investigation: { status: 'running', answer } });
  state('done');
  expect(JSON.stringify(read())).toEqual(first);
  const query = { scope: 'all', limit: 5, bug_id: read().bug_id! };
  expect(d.services.notices.list(d.read(), query).notices).toEqual([read()]);
});
it('agrees with the sweep at each edge of the upload cycle', async () => {
  const { id } = await request();
  bind(id);
  usage('alpha', 4);
  sweep();
  d.clock.advance(299999);
  sweep();
  expect(read()).toMatchObject({ investigation: { used: 4 } });
  expect(messages()).toHaveLength(0);
  d.clock.advance(1);
  sweep();
  expect(read()).toMatchObject({ investigation: { used: null } });
  expect(messages()).toHaveLength(1);
  d.sql.exec('ALTER TABLE usage_slots RENAME TO unreadable_slots');
  expect(read()).toMatchObject({ investigation: { used: null } });
});
it('keeps the last observed overrun and only the latest attributed conclusion', async () => {
  const { id, run_id } = await request();
  bind(id);
  usage('alpha', 1200000);
  sweep();
  note(run_id, 'not_clear');
  note(run_id, 'limit faster than the work');
  note('other', 'more_steps');
  state('done');
  d.clock.advance(600000);
  const result = read();
  expect(result).toMatchObject({
    investigation: { status: 'done', used: 1200000, answer: 'limit_faster_than_work' },
  });
  expect(d.services.notices.read(d.read(), 'a', true)).toMatchObject(result);
  for (const value of ['alpha', run_id, id, 'limit faster than the work', 'a'.repeat(64)])
    expect(JSON.stringify(result)).not.toContain(value);
});
it('does not invent an investigator without a matching Docket request', async () => {
  await request();
  d.sql.exec("UPDATE dispatches SET requested_by='owner'");
  expect(read()).toMatchObject({
    investigation: { status: 'unavailable', used: null, answer: null },
  });
});
it('uses only the filed ticket number for measured standouts in the linked bug project', async () => {
  const { id } = await request(false, true);
  bind(id);
  sweep();
  const cause = d.row<{ key: string }>(
    "SELECT json_extract(findings_json,'$[0].bug_cause') AS key FROM notices WHERE id='a'",
  );
  expect(JSON.parse(cause.key)).toEqual(['RCP', 'not_clear', 'ticket', 'RCP-17']);
  const { withInvestigation } = await import('../../src/domain/notices/agent-answer.js');
  const measured = () => withInvestigation(d.read(), { ...read(), numbers: { share: 22 } }).numbers;
  expect(measured()).toEqual({ share: 22, ticket: 17 });
  for (const key of [
    ['ABC', 'not_clear', 'ticket', 'ABC-17'],
    ['RCP', 'not_clear', 'ticket', 'ABC-17'],
    ['RCP', 'not_clear', 'role', 'planner'],
    null,
  ]) {
    d.sql
      .prepare(
        "UPDATE notices SET findings_json=json_set(findings_json,'$[0].bug_cause',?) WHERE id='a'",
      )
      .run(key ? JSON.stringify(key) : null);
    expect(measured()).toEqual({ share: 22 });
  }
});
