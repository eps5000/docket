import { overviewNoticeWords } from '@docket/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { sessionCode } from '../../src/domain/usage-ingest/session.js';
import * as ids from '../../src/domain/ids.js';
import * as reason from '../../src/domain/notices/reason.js';
import { startDomain, type Domain, minutes } from '../us1-helpers.js';
import { listNotices, runNotices } from '../../src/domain/notices/service.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { rule } from '../../src/domain/notices/rule.js';

let d: Domain;
afterEach(async () => d.cleanup());
function fixture(reverse = false) {
  d = startDomain();
  const now = d.clock.now().getTime();
  const iso = (i: number) => new Date(now - i * rule.quarter).toISOString();
  const setting = d.sql.prepare(
    'INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)',
  );
  const set = (key: string, value: unknown) =>
    setting.run(key, JSON.stringify(value), iso(0), iso(0));
  set('usage_source', { enabled: true });
  set('usage_helper_seen_at', iso(0));
  set('usage_helper_pass', {
    state: 'complete',
    coverage_start_at: iso(224),
    at: iso(0),
    backlog_files: 0,
    provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines: 1 }],
  });
  const slot = d.sql.prepare(
    "INSERT INTO usage_slots(id,project_key,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES(?,'RCP',?,?,'codex',10,100,?,?)",
  );
  const rows = Array.from({ length: 224 }, (_, i) => i + 1).flatMap((i) =>
    (i <= 12 ? ['alpha', 'beta'] : ['alpha']).map((name) => [
      name + i,
      name,
      iso(i),
      iso(i),
      iso(i),
    ]),
  );
  for (const row of reverse ? rows.reverse() : rows) slot.run(...row);
  return set;
}
const list = () => listNotices(d.read(OWNER_ACTOR), { scope: 'all', limit: 50 }).notices;
const expected = () => ({ unexpected: false, reason: 'more_work' }) as const;

function effects() {
  const r = d.read(d.agent('codex'));
  const s = d.services;
  const actor = r.actor;
  let serial = 0;
  const generator = vi
    .spyOn(ids, 'newId')
    .mockImplementation((prefix) => prefix + '_' + String(++serial).padStart(26, '0'));
  const write = d.server.runtime.write;
  const rollback = new Error('rollback');
  let bytes: string | undefined;
  try {
    d.sql.transaction(() => {
      const queue = s.workerMachines.workers(r, 'RCP');
      const digest = s.digest.get(r, { project: 'RCP' });
      const needs = s.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' });
      const claimArgs = { id: 'RCP-17', agent_label: 'worker' };
      const claim = write.run({ actor, operation: 'claim_lead', args: claimArgs }, (w) =>
        s.runs.claim(w, claimArgs),
      );
      const runId = claim.result.run_id;
      const startArgs = { id: 'RCP-17', agent_label: 'helper', parent_run_id: runId };
      const start = write.run({ actor, operation: 'start_run', args: startArgs }, (w) =>
        s.runs.startRun(w, startArgs),
      );
      const budget = s.taskBudget.observe(r, runId);
      const stops = write.run({ actor: d.read().actor, operation: 'budget', args: {} }, (w) =>
        s.taskBudget.stopFromUsage(w),
      );
      expect(start.result.run_id).toBeTruthy();
      expect(budget.run_id).toBe(runId);
      bytes = JSON.stringify({ queue, digest, needs, claim, start, budget, stops });
      throw rollback;
    })();
  } catch (e) {
    if (e !== rollback) throw e;
  } finally {
    generator.mockRestore();
  }
  if (!bytes) throw Error('Missing parity observation');
  return bytes;
}
const post = (path: string, body: unknown) =>
  d.server.request('/api/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const upload = (partial = false, usage_lines = 1) =>
  post('sync/usage', {
    records: [],
    run: {
      ok: true,
      partial,
      coverage_complete: !partial,
      interval_ms: 300000,
      backlog_files: 0,
      provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines }],
    },
  });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
import {writeFileSync} from 'node:fs'
import {sessionRequest,ingestSession} from '../../src/domain/usage-ingest/session.js'
function save(name:string){
 const page=listNotices(d.read(OWNER_ACTOR),{scope:'all',limit:50})
 console.log(name,JSON.stringify(page))
 writeFileSync('../evidence/dkt539/'+name+'.json',JSON.stringify(page))
}
import {backfillUsageStep} from '../../src/jobs/usage-slots.js'
for(const producer of [false,true])it(producer?'chat producer':'repeat',async()=>{
 const set=fixture();const initial=d.clock.now().getTime();const iso=(i:number)=>new Date(initial+i*rule.quarter).toISOString()
 d.sql.exec("DELETE FROM usage_slots")
 const insert=d.sql.prepare("INSERT INTO usage_slots(id,project_key,item_id,link,role,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES(?,'RCP','RCP-17','ticket','coordinator',?,?,'codex',10,?,?,?)")
 for(let i=-224;i<96;i++) insert.run('base'+i,'base'+i,iso(i),100,iso(i),iso(i))
 for(const t of producer?[0]:[0,96]){
 if(t)d.clock.advance(minutes(1440))
 const at=iso(t-2)
 if(producer){
 d.sql.prepare("INSERT INTO chats(id,project_key,scope,role,created_at,updated_at) VALUES ('chat','RCP','advisor','advisor',?,?)").run(at,at)
 d.sql.prepare(`INSERT INTO chat_turns(id,chat_id,state,agent,agent_session_id,mcp_session_id,trigger_json,usage_json,cost_usd,ended_at) VALUES ('turn1','chat','done','codex','sun','alias','[{"chat_role":"producer"}]',?,0.01,?)`).run('{"input_tokens":1000000,"output_tokens":7}',at)
 while(backfillUsageStep(d.read().db,iso(t))){}
 }else insert.run('sun'+t,'sun',at,200,at,at)
 console.log('slot',d.rows("SELECT item_id,role,session_id,quarter_start,responses,fresh_input,output FROM usage_slots WHERE session_id='sun'"))
 set('usage_helper_seen_at',iso(t));set('usage_helper_pass',{state:'complete',at:iso(t),coverage_start_at:iso(-224),backlog_files:0,provider_scan:[{client:'codex',logs_grew:1,usage_lines:1}]})
 const before=effects()
 runNotices(d.read())
 console.log('same clock parity',effects()===before)
 if(!producer)d.sql.prepare("INSERT INTO usage_turns(key,project_key,item_id,link,client,session_id,at,workspace,received_at) VALUES (?,'RCP','RCP-17','ticket','codex','sun',?,'example',?)").run('sun'+t,at,iso(t))
 const request=sessionRequest(d.read().db);console.log('request',request)
 if(request)ingestSession(d.read().db,{...request,checked_at:iso(t),steps:90,largest_context_tokens:100,most_repeated_call_count:42,largest_output_bytes:123,errors:1,helpers_started:2,tools:[]})
 d.services.notices.schedule(d.read());await tick();await tick()
 save(producer?'producer':'repeat'+t)
 console.log('bugs',d.rows("SELECT id,title FROM items WHERE title LIKE 'Unexpected usage%'"),'notes',d.rows("SELECT item_id FROM events WHERE item_id IN (SELECT bug_item_id FROM notices) AND type='note.added'"))
 }
})
