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
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
it('real union overnight',async()=>{
 const zone=Date.parse('2026-12-13T02:00Z')
 d=startDomain({now:new Date(zone),autoEstimate:false})
 const set=(k,v)=>d.sql.prepare('INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)').run(k,JSON.stringify(v),d.read().now,d.read().now)
 set('usage_source',{enabled:true})
 const rows=new Map()
 const add=(ms,id,model,n,values,role)=>{
 const time=new Date(Math.floor(ms/900000)*900000).toISOString()
 const key=id+time
 const row=rows.get(key)??[key,id,time,role,model.startsWith('gpt')?'codex':'claude-code',0,0,0,0,0]
 row[5]+=Number(n)
 for(let j=0;j<4;j++)row[6+j]+=Number(values[j])
 rows.set(key,row)
 }
 for(const line of gunzipSync(readFileSync('tests/fixtures/usage-replay/turns.csv.gz')).toString().trim().split('\n')){
 const [ms,id,model,...v]=line.split(',');add(+ms,id,model,1,v,null)
 }
 for(const line of readFileSync('tests/fixtures/usage-replay/coordinator-logs.csv','utf8').trim().split('\n')){
 const [time,id,model,ws,n,...v]=line.split(',');add(Date.parse(time),id,model,n,v,'coordinator')
 }
 const insert=d.sql.prepare("INSERT INTO usage_slots(id,project_key,session_id,quarter_start,role,provider,responses,fresh_input,cached_input,cache_write,output,created_at,updated_at) VALUES(?,'RCP',?,?,?,?,?,?,?,?,?,?,?)")
 d.sql.transaction(()=>{for(const row of rows.values())insert.run(...row,row[2],row[2])})()
 console.log('union slots',rows.size,'session hash',sessionCode('s0806'))
 for(const h of [0,5,9]){
 d.clock.advance(zone+h*3600000-d.clock.now().getTime())
 set('usage_helper_seen_at',d.read().now)
 set('usage_helper_pass',{state:'complete',at:d.read().now,coverage_start_at:'2026-11-27T00:00:00.000Z',backlog_files:0,provider_scan:[{client:'codex',logs_grew:1,usage_lines:1}]})
 d.services.notices.schedule(d.read());await tick();await tick()
 const active=list().filter(n=>!n.ended_at&&n.kind!=='missing')
 console.log("session check",sessionRequest(d.read().db),d.rows("SELECT * FROM notice_sessions LIMIT 10"))
 console.log('UTC',d.read().now,active.map(n=>[n.id,n.kind,n.reason,n.role,n.acknowledged_by,n.bug_id]),d.rows("SELECT asks_json, instr(findings_json,'"+sessionCode('s0806')+"')>0 AS coordinator FROM notices WHERE ended_at IS NULL"))
 if(!h&&active.length===1){
 const n=active[0]
 console.log('ack',(await post('notices/'+n.id+'/acknowledge',{expected_version:n.version})).status,list().find(x=>x.id===n.id)?.acknowledged_by)
 }
 }
})
it('active notice plus simultaneously missing helper at fixed clock',()=>{
 const set=fixture();set('usage_helper_seen_at',new Date(d.clock.now().getTime()-1800000).toISOString())
 const off=()=>set('usage_source',{enabled:false})
 off();const before=effects();set('usage_source',{enabled:true});runNotices(d.read());save('combined')
 console.log('combined parity',before===effects())
})
