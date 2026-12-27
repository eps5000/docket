# DKT-833 independent delta review — CHANGES

Reviewed 2254586008734ae3643f063f929fab9e79e9a1b3. Fetch and ls-remote matched before review and ls-remote matched again before reporting. Compared both 214eb79e and merge base 6ab87f3cdb3c4f77e09a9362dd084b1375b8341a to HEAD. Read 3af164db:DKT833-REVIEW.md, ticket and epic context, and supplied scope rulings.

|Question|Verdict|Evidence|
|---|---|---|
|Q1|PASS|usage-outside.mjs:16–35 and usage.mjs:98–122 reject nonempty or non-array omissions including 42 and require literal false. A missing executable yields no supplementary reply. Invocation and parse errors block coverage.|
|Q2|PASS|shared/src/api/usage.ts:333–345 and usage-outside.mjs:582–587,644–670 add a positive integer and two digests. Placed records retain session_id and workspace.|
|Q3|MEDIUM H|A, B and stale witnessed modern variants pass at outside.ts:105–147. The route also accepts a stale inventory with no totals and marks the pass complete, below.|
|Q4|HIGH P|Witnessed permutations pass. A real multi-batch shape leaves different notice coverage with the same floor depending on arrival order, below.|
|Q5 and guarantee 4|PASS|runner.mjs:212–218,226–235,253,149 passes an opaque key. usage.mjs:377–378 and usage-outside.mjs:582–587,687–745 keep body construction inside the projection module, including errors.|
|Q6|PASS with H caveat|Legacy no-extras and older servers retain their contract. usage-outside.mjs:718–737 and outside.ts:99.|
|Q7 and guarantee 7|PASS with runner notes|Ledger and proof rendering unchanged. runner.mjs:200–209,236–248 gates the child on durable state. Active session tests with inventory advertised pass.|
|Q8|PASS|dkt833-coverage.test.ts:30–133 uses normal settings setup, real GET, runner, store and POST routes, fixture files, Orca response and clock. 675 drive and 28 POSIX rows, zero backlog on first pass (zero extra intervals), no ambiguity, checked_at and learn after simulated window. No injected pass. Session request null.|
|Q9|PASS|Both test-only REDs reproduce failures on unchanged 214eb79e production code. See details below.|
|Q10|MEDIUM qualification|Decision DKT-590.md:15–21 and BUILD_SPEC.md:1031–1032 accurately describe the placed-record caveat and normal witnessed finals. The current-pass guarantees need qualification for P and H. The legacy exception does not explain that a request carrying the new inventory field can also take that path.|
|Q11|PASS|Repeated gaps at one floor are idempotent at outside.ts:119–121. No existing test edits. DKT-588 bounds passed once.|

## P — A delayed first batch erases newer coverage

Reserve 1 and 2. Attempt 1 has 201 records. P is its first 200, F its final one. S is attempt 2's successful empty final. Both orders preserve each reader's send order. PSF ends complete at floor 2. SPF ends partial at floor 2. Every POST returned 200. The persisted inventory winner remains 2, but notices read usage_helper_pass (server/src/domain/notices/service.ts:266,794–795). This breaks order independence for the status that matters to the ticket.

tools/docket-sync/sources/usage-outside.mjs:713–740 puts inventory and outside_totals only on the last batch. server/src/domain/usage-ingest/outside.ts:99 treats P as legacy. server/src/domain/usage.ts:1144–1174 writes partial even after S. F is correctly ignored as stale and cannot repair it. This is a modern reader interleaving, even though P alone is indistinguishable from legacy. A single serial runner need not produce this interleaving.

## H — A stale witness can enter the legacy path

After both reservations, send a successful final with inventory 1 and zero backlog, omitting outside_totals. The route returns 200 and writes complete with 2 pending. shared/src/api/usage.ts:339–370 permits the combination. outside.ts:99 returns undefined before examining inventory. usage.ts:1150–1153 treats undefined as eligible. This does not resolve the stored inventory fact itself. The shipping helper pairs the fields. Flagged for producer scope because this request explicitly claims an attempt, unlike a genuine legacy client, and can supply false notice coverage.

## Runner notes

- A scan exception after reservation sends one matching failure. The integration test replays the same success and remains unknown. An unreachable reservation POST yields one attempted send, no scan completion and no guaranteed server receipt (runner.mjs:147,215–216,252). Abort also skips failure reporting. An accepted reservation with lost response remains pending. This is consistent with the lost-contact caveat.
- A transient second save failure after the successful final sends a second completion for the same attempt (runner.mjs:247–253,145–149). Observed reservation, success, failure. No records or child are delivered twice. A matching failure wins finally, but the success can already have scheduled notices (server/src/api/routes/usage.ts:39 and notices/service.ts:798–805). A persistent save failure can also throw at line 145 before reporting. These are notes because the scan succeeded and the durable child gate holds. No claim that a notice actually fired in the mock.
- First save failure without an active child produced one unwitnessed incomplete upload. With an active child the DKT-585 save-failure case confirms no launch. The runner stores the unresolved local attempt before worktree discovery. The server reservation gets the interpreted generation afterwards.

## Runs

Node 22.23.5 with TMPDIR=/workspaces/tmp. Frozen pnpm install at pin. In server, pnpm exec vitest run dkt833 dkt820 dkt590 dkt587 dkt585 usage-outside docket-sync notice-rule passed 310/310 in 11 files. pnpm exec vitest run dkt588 --reporter=verbose passed 30/30 first run, maxima 7.13 and 4.56 ms against 50 ms at lines 495 and 745. No full suite or flake reruns. git diff --check passed.

Clean git archives, pnpm install --offline --frozen-lockfile, then from server pnpm exec vitest run dkt833.

- Q3 RED 13307f818f2691f17f6a05c9c407d4f70f0dbb81, GREEN c5671160bc6884e7b77d02d08dcff607ed4f0c6d. Three failed, ten passed. A resolves, B loses floor 3 then resolves, wrong generation resolves.
- Q4 RED 30634fb798f283ab1f8bd44e73e6c398786c61e6, GREEN c5671160bc6884e7b77d02d08dcff607ed4f0c6d. Eleven failed including those three, ten passed. Orders 12 and 21 yield floors 1 and 2. Both pass states are incomplete on RED because the old code treats reservation posts as legacy partial. The original 3af164db probe independently reproduced different floors without reservation posts on the same production code. Shared GREEN passed 25/25.
- In a scratch pin archive, copied dkt585-session.test.ts to active2.test.ts adding inventory floor 0 and a 64-character hex basis to the two settings fixtures at lines 447–520. pnpm exec vitest run active2 passed 32/32.
- In that archive put the following route probe in server/tests/integration/review2.test.ts and run pnpm exec vitest run review2 from server. PSF passed, SPF and H failed. A separate fullbatch test replaced [record] with 200 uniquely keyed records and used [record] on F, running just PSF and SPF. Again SPF failed and PSF passed.

```ts
import {it,expect} from 'vitest'
import {startDomain} from '../us1-helpers.js'
import {OWNER_ACTOR} from '../../src/domain/write.js'
for(const order of ['PSF','SPF','H']) it(order,async({onTestFinished})=>{
 const d=startDomain({seed:false})
 onTestFinished(()=>d.cleanup())
 d.write(OWNER_ACTOR,(w,s)=>s.usage.setSettings(w,{enabled:true}))
 const snapshot=()=>d.services.usage.syncConfig(d.read()).settings.inventory!
 const w=(attempt:number)=>({attempt,basis:snapshot().basis,generation:'a'.repeat(64)})
 const post=async(body:any)=>{
 const r=await d.server.request('/api/sync/usage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
 expect(r.status).toBe(200)
 }
 const run={ok:false,partial:true,interval_ms:300000}
 const success={ok:true,coverage_complete:true,backlog_files:0,interval_ms:300000}
 for(const n of [1,2]) await post({records:[],run,reservation:w(n)})
 const record={key:'key',client:'codex',session_id:'example',at:d.clock.now().toISOString(),workspace:'C:/example',model:null,fresh_input:1,cached_input:0,cache_write:0,cache_write_1h:0,output:1}
 for(const c of order){
 if(c==='P') await post({records:[record],run})
 else await post({records:[],run:success,inventory:w(c==='S'?2:1),...(c==='H'?{}:{outside_totals:[]})})
 }
 const state=d.row("SELECT json_extract(value,'$.state') AS state FROM settings WHERE key='usage_helper_pass'").state
 console.log(order,snapshot().floor,state)
 expect(state).toBe(order==='H'?'partial':'complete')
})

```

At pinned root use node --experimental-strip-types --input-type=module on this input. All 120 success and 720 failure permutations passed with stale, retry and replay traffic. The original node:sqlite harness lacked pluck(), so this uses the server dependency.

```js
import DatabaseSync from './server/node_modules/better-sqlite3/lib/index.js'
import {inventoryBasis,admitInventory} from './server/src/domain/usage-ingest/outside.ts'
import {registry} from './tools/docket-sync/sources/usage-outside.mjs'
import assert from 'node:assert/strict'
const db={sqlite:new DatabaseSync(':memory:')}
db.sqlite.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,created_at TEXT,updated_at TEXT)')
const snap=()=>inventoryBasis(db,[])
const w=(attempt,g='a')=>({attempt,generation:g.repeat(64),basis:snap().basis})
const send=body=>admitInventory(db,body,new Date().toISOString(),[])
const reserve=reservation=>send({reservation})
const post=(inventory,ok=true)=>send({inventory,outside_totals:[],run:{ok,coverage_complete:true,backlog_files:0}})
const reset=()=>db.sqlite.exec('DELETE FROM settings')
function* perm(s){if(!s)yield '';for(const c of s)for(const p of perm(s.replace(c,'')))yield c+p}
for(const events of ['stxry','stxryf']){
 let n=0
 for(const order of perm(events)){
  reset()
  const a=w(1),b=w(2,'b')
  reserve(a);reserve(b)
  const ops={s:()=>post(b),t:()=>post(b),x:()=>post(a,false),r:()=>reserve(b),y:()=>post(w(2,'c')),f:()=>post(b,false)}
  for(const c of order)ops[c]()
  assert.equal(snap().floor,2)
  assert.equal(JSON.parse(db.sqlite.prepare('SELECT value FROM settings').get().value).outcome,events.includes('f')?'unresolved':'resolved')
  n++
 }
 console.log(events,n)
}
reset(); post();const a=w(1);reserve(a);post();assert.equal(post(a),null)
const b=w(2),c=w(3,'b');reserve(b);reserve(c);post(b);post(c,false);assert.equal(post(w(3,'b')),null)
assert.equal(post({...c,attempt:4}),null)
assert.equal(registry(['C:/a'],{reply:{ok:true,result:{truncated:false,worktrees:[],hostScope:{omittedHostIds:42}}}}).ambiguous,true)
console.log('A B unreserved C pass')

```

Runner probe at pinned root with node --input-type=module

```js
import * as usage from './tools/docket-sync/sources/usage.mjs'
import {createRunner} from './tools/docket-sync/lib/runner.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
const dir=mkdtempSync(tmpdir()+'/probe-')
for(const mode of ['save','scan','offline','durable']){
 const posts=[],entry={state:{},failures:0,records_sent:0}
 let saves=0
 const store={source:()=>entry,save(){if(++saves===(mode==='save'?2:mode==='durable'?1:0))throw Error('disk')}}
 const settings={enabled:true,session_check:null,workspaces:[],inventory:{floor:0,basis:'a'.repeat(64)}}
 const docket={reader:()=>({}),readSource:()=>({settings}),syncCapabilities:()=>({usageRunMetadata:true}),post:(name,b)=>{posts.push(b);if(mode==='offline')throw Object.assign(Error(),{code:'unreachable'})}}
 const source={...usage,collect:async ctx=>{
 const r=await usage.collect(ctx,{roots:{codex:dir,claude:dir}})
 if(mode==='scan')throw Error()
 return r
 }}
 const runner=createRunner({docket,store,sources:[source],log:()=>{}})
 console.log(mode,await runner.once(),posts.map(b=>[b.reservation?.attempt,b.inventory?.attempt,b.run.ok,b.run.coverage_complete,b.run.error]))
}
rmSync(dir,{recursive:true})
```
