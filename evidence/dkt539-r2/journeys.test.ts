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
 console.log("stored",name,JSON.parse(d.sql.prepare("SELECT value FROM settings WHERE key='usage_notice_progress'").pluck().get() as string || "{}").gaps)
 console.log(name,JSON.stringify(page))
 writeFileSync('../evidence/'+name+'.json',JSON.stringify(page))
}
it('gap and combined parity',async()=>{
 const set=fixture();const before=effects()
 runNotices(d.read()); d.clock.advance(minutes(30)); save('gap')
 console.log('gap parity',effects()===before)
 console.log('resume', (await upload()).status);await tick();await tick();save('resumed')
})
it('learning snapshots',async()=>{
 for(const n of [0,12,208,212]){
 if(n) await d.cleanup()
 fixture()
 d.sql.prepare("DELETE FROM usage_slots WHERE session_id='beta' OR quarter_start<?").run(new Date(d.clock.now().getTime()-n*rule.quarter).toISOString())
 runNotices(d.read());save('hours'+n)
 }
})
it('all open',()=>{
 fixture();runNotices(d.read())
 const row=d.row('SELECT * FROM notices')
 d.sql.exec('DELETE FROM notices')
 d.sql.exec("DELETE FROM settings WHERE key='usage_notice_progress'")
 const before=effects()
 d.sql.prepare('INSERT INTO notices('+Object.keys(row).join(',')+') VALUES('+Object.keys(row).map(()=>'?').join(',')+')').run(...Object.values(row))
 d.sql.prepare('INSERT INTO notices('+Object.keys(row).join(',')+') VALUES('+Object.keys(row).map(()=>'?').join(',')+')').run(...Object.values({...row,id:'unexpected',kind:'unexpected',reason_code:'more_steps',started_at:new Date(Date.parse(row.started_at)-900000).toISOString()}))
 d.sql.prepare("UPDATE settings SET value=? WHERE key='usage_helper_seen_at'").run(JSON.stringify(new Date(d.clock.now().getTime()-1800000).toISOString()))
 save('open');console.log('all parity',effects()===before)
})
