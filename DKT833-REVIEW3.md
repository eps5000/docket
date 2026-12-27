# DKT-833 round 3 independent review — CHANGES

Reviewed 8d1501e2f59bd4bc2d32026af194df55ccdadb8d against 6ab87f3cdb3c4f77e09a9362dd084b1375b8341a. The stop rule applies. A and B affect evidence authority. The producer owns the release question.

|Question|Verdict|Evidence|
|---|---|---|
|1. Set fold|HIGH A|server/src/domain/usage.ts:1080–1097 snapshots the previous projection. usage-ingest/outside.ts:126–145,183–190,203–214 freezes that snapshot and ignores displaced receipts. The same facts give different coverage intervals and checks. The active reservation alone passed 702 independent orders.|
|2. Model|MEDIUM|server/tests/integration/dkt833-pass.test.ts:13–56,142–195 computes an independent predicate but fixes reservations first, models only floor and complete, and compares the first observed projection with subsequent ones. It cannot detect A, B or C.|
|3. Trigger|HIGH C, MEDIUM D|server/src/api/routes/usage.ts:33–43, domain/usage-ingest/slots.ts:32–37, domain/usage.ts:1145–1174. Six orders, retries, PSF and SPF schedule once. A failed pass can retain an actual check. Incomplete finals schedule too.|
|4. Deferred work|HIGH B, C|server/src/domain/notices/service.ts:794–842. A newer modern reservation or failure before the immediate cancels it. Later failure leaves committed progress. Settings resets can be undone by an old confirmation.|
|5. DKT-590|HIGH A, B|Guarantees 2 and 3 fail for continuous coverage. See individual checks below.|
|6. Runner|PASS for save and missing POST, HIGH C for lost response|tools/docket-sync/lib/runner.mjs:139–160,202–260 and server/tests/integration/dkt833-coverage.test.ts:409–496. A missed POST differs from a committed POST whose reply is lost.|
|7. RED/GREEN|PASS|Both test-only REDs reproduce on unchanged 2254586 production code. Shared GREEN and pin pass.|
|8. Docs|MEDIUM|docs/decisions/DKT-590.md:13–26 correctly describes the witness and reservation snapshot. Its stale exclusion and docs/BUILD_SPEC.md:1031–1035,1564 need qualifications for A–D.|
|9. Slots|PASS|server/src/domain/usage-ingest/slots.ts:5–41 forwards one final callback. Rebuild and observer still run inside the transaction at usage.ts:1143. The new finish callback runs after commit at 1174. All 30 tests passed once.|
|10. Other acceptance|PASS with notes below|server/tests/integration/dkt833-coverage.test.ts:30–139 exercises real routes, runner and store, 675 drive plus 28 POSIX registrations, no injected pass. Zero backlog on the first pass, zero extra drain intervals, no ambiguity diagnostic, checked_at and learn within the simulated window. Session request null. No production measurement.|

## A — The previous confirmation or failure still chooses the next check

The independent route probe makes 35 complete five-minute passes from 11:00 through 13:50 UTC. It reserves 36 and posts its data at 13:55. Reservation 37 is always at 14:00. No clock, witness, payload, batch or attempt number differs between paired runs. Each reservation precedes its own data and confirmation. All routes return 200.

|Delivery around reservation 37, then data and success 37|Final floor and state|coverage_start_at|checked_at|
|---|---|---|---|
|Success 36, reserve 37|37 complete|11:00|14:00|
|Reserve 37, success 36|37 complete|14:00|null|
|Success 36, failure 36, reserve 37|37 complete|14:00|null|
|Success 36, reserve 37, failure 36|37 complete|11:00|14:00|

The failure pair is decisive even if delayed successes should be ignored. A failed 36 breaks the interval only if its failure arrives before reservation 37. The winning number and boolean agree, while notices/service.ts:691–696,724–735 advances through a different window. This is an interleaving test, not a claim that a single serial runner normally overlaps scans. See probe lines 103–123,125–169. It also reproduces with just two reservations three hours apart.

The model scans history independently of join but uses the same JSON serialization convention and never permutes a reservation against a predecessor's reports. Its expected projection is taken from the implementation. It also omits the server's rejection of records or nonempty totals on a success (outside.ts:120). The tests' PSF and SPF use the older unindexed P and F shapes at dkt833-pass.test.ts:109–140. The independent probe also uses indexed P and F. A valid fixed-reservation receipt set is monotone until absorbing failure, and exact retries return null. A/B/C from the previous reviews pass, including the second gap, failed refreshed attempt and malformed omittedHostIds=42.

## B — A disabled interval or changed-and-restored folder set can disappear

After 35 passes and a completed 36, reserve 37 and post its batch. Disable collection, advance one second, enable it, then deliver the pending success. The result is complete from 11:00 with checked_at 14:00. Changing folders and restoring the original set before success does the same. Reordering two folders also resets the pass and then restores the previous interval, though that example alone need not change the effective paths.

usage.ts:936–946 explicitly resets PASS_KEY. It leaves the live reservation and since intact. outside.ts:97–101 hashes sorted workspaces and gap only, so an unchanged or restored set passes the comparison at 210. The success restores the pre-break interval in violation of BUILD_SPEC.md:1564. A folder change left in place is correctly rejected by dkt833-coverage.test.ts:155–229. Probe lines 75–123,125–169. This case requires no concurrent readers.

## C — Failure wins the pass but can lose the notice check

With the same warm-up, confirm 37 and send its matching failure either before or after one setImmediate. Both end failed with null coverage_start_at. Before drain there is no check. After drain usage_notice_progress.through remains 14:00 and health.checked_at is 14:00 even though health no longer treats the pass as healthy (service.ts:265–281). A second probe uses real createRunner, createDocket, usage.collect, empty fixture roots and an in-memory store double. It lets the real route commit the confirmation, drains the immediate and drops the response. The runner reports failure and the server retains the check. This tests a lost response, not a missing request. Probe lines 103–169.

The comparison reads the same stored JSON twice, with a fixed projection field order and attempt number, so no ordinary key-order false cancellation or same-time modern replacement bypass was found. Only the route calls schedule. No duplicate modern scheduling occurred. The guard covers queue to callback entry only. The synchronous transaction cannot interleave another ordinary same-process request mid-walk. A later failure cannot retract progress, written notices or requests. bugs.ts:243–257 queues filing separately without a second pass check. The probe proves progress, not that a bug was filed or an owner was notified. A queued legacy pass also runs after a modern reservation because the guard applies only to modern passes, as observed in the legacy queued newer probe. That legacy behavior predates this change.

## D — Finished and complete are different predicates

outside.ts:128–142 sets finished when all batches and a success exist, even if coverage is false with backlog 1. usage.ts:1145–1169 sets finished on a legacy ok non-partial final even with coverage false, or an unwitnessed anonymous final before reservation. Each schedules once and writes progress.seen. A legacy partial batch schedules zero times and a complete legacy final once. service.ts:794–809 checks the seen timestamp, then 823–842 refreshes sessions and gaps but gates the rule walk on complete and zero backlog. No false checked_at in these incomplete-only probes. This fails the literal scheduling question, with lower severity because no false rule walk was observed and the legacy diagnostic behavior is preserved. Probe lines 75–101,125–169.

## Other checks and scope notes

- Guarantee 1 passes. shared/src/api/usage.ts:333–386 limits new fields to integers and digests. usage-outside.mjs:582–587,644–670,690–763 and the fixture wire assertion at dkt833-coverage.test.ts:119 preserve anonymous privacy. Authorized placed records retain session_id and workspace.
- Guarantees 2 and 3 pass within one stable reserved epoch, including duplicates, stale generations, stale no-totals, gaps, partial and failed attempts. No ingest ID is used. A and B break the broader guarantees. dkt833-pass.test.ts:201–228 and independent lines 31–74 cover the positive controls.
- Guarantee 4 passes. usage.mjs:365–379,687–735 and runner.mjs:215–255 hand opaque keys to usage-outside.mjs:582–587,644–763 for reservation, indexed batches, failure and confirmation. The 201-record integration test verifies 200+1, including save and transport faults.
- Guarantee 5 passes under the round-3 scope. outside.ts:192–211 keeps legacy without a reservation and bars unwitnessed completion after one. Older servers receive no new fields. The schema requires totals for a batch but permits unpaired control uploads. The shipping runner sends paired fields. Noncanonical control extras such as plan limits or session checks are not compared in the success digest, which compares run only at outside.ts:120–123. They still reach usage-ingest/index.ts:8–12. No coverage bypass demonstrated from those extras.
- Guarantee 6 passes. usage-outside.mjs:16–106,119–154 and usage-paths.mjs:43–76 admit only proven roots. Missing readings contribute no placement, malformed replies block coverage, and ledger arithmetic and outside.ts:217 onward are unchanged. The existing reader, path and outside suites pass.
- Guarantee 7 passes. runner.mjs:202–215,241–256 and usage-session.mjs:345–358 launch only after durable save and confirmation. Active-session variants and dkt585 passed. A lost confirmation may leave the saved reservation without a child, consistent with the unavailable-on-restart behavior.
- Runner details. A transient or persistent cursor save failure sends failure without success. A persistent second save cannot suppress reserved reporting. A never-received batch or confirmation cannot complete. With the reservation endpoint unreachable, the runner tries reservation and matching failure, and the server retains the preceding complete attempt, with no evidence of the new one. See independent lines 181 onward. Abort skips reporting at runner.mjs:259. The runner header at lines 1–10 says failure keeps old state, but a lost confirmation occurs after cursor save. That comment no longer describes every failure.
- Fault injection note. Throw once from clearBudgetPending after commit at routes/usage.ts:40–42. The response is 500, the identical retry is 200, the stored pass is complete and schedule calls remain zero (probe lines 171–180). An identical retry has no new transition. This is a demonstrated recovery window, not an observed natural budget failure. A normal runner may report a matching failure after a 500. Also, task-budget-stop.ts:526–536 checks persisted complete on every POST, so a stale upload retaining complete can cause another pending-budget evaluation. No incorrect stop demonstrated.
- Slots note. The comment at slots.ts:31 about both callbacks describes the existing transaction observers. The extra completion callback runs outside it. No rebuild timing regression observed.

## Reproduction

Node 22.23.5, TMPDIR=/workspaces/tmp. git fetch origin and git ls-remote origin refs/heads/eps5000/dkt-833-unplaced-registrations matched the pin before review and on recheck. git merge-base HEAD origin/main matched the requested base. git diff --check passed. Read DKT-833 and DKT-539 context, supplied producer rulings and both earlier reports. Large context omitted full workflow notes. No Docket mutations, PR actions or implementation edits.

- Frozen pnpm install succeeded. In server, `pnpm exec vitest run dkt588 --reporter=verbose` passed 30/30 once. Historical replay max 11.776 ms over 948 steps, 203,502-response quarter 9.730 ms over 796 steps and archived quarter 4.124 ms over 120 steps. The two 50 ms assertions are at dkt588-usage-slots.test.ts:495,745.
- `pnpm exec vitest run dkt833 dkt820 dkt590 dkt587 dkt585 dkt601 dkt593 notice-rule notice-patterns notice-replay notice-reason docket-sync b63-usage usage-outside` passed 431/431 across 19 files. Runner and usage-outside coverage lives in docket-sync and DKT reader tests. No full suite or flake rerun.
- Clean git archives with the pin's frozen node_modules symlinked at root, shared and server, then `node shared/scripts/generate-compatibility.mjs` and from server `pnpm exec vitest run dkt833`. Initial offline install in separate archives lacked cached tarballs and ran no tests. Q4 RED 43a5f9d08d70342d0118a53de8b1d450113b19e9 failed SPF and the prefix model, 40 passed. Q3 RED 5ef94e2eb4f0594ec20d5e18f504e0c9cc9da249 also failed stale no-totals with complete true at floor 2, 40 passed. Only dkt833-pass.test.ts changed across both REDs. GREEN b4a7f6ca1017fd63f77f2aaecd4744b7305ffaf0 passed 43/43.
- In a pin archive, copied dkt585-session.test.ts to active3.test.ts with inventory floor 0 and basis 'a'.repeat(64) added to both settings at lines 449–520. `pnpm exec vitest run active3 -t 'persists the hour|does not launch a session'` passed both selected cases.
- Save the following as server/tests/integration/reviewer3.test.ts in a scratch pin archive and run `pnpm exec vitest run reviewer3 --reporter=verbose` from server. Observation cases log controls. Requirement assertions and the injected exception deliberately expose the counterexamples.

Combined independent result was 25 passing controls and observations, 8 failing requirement assertions and 1 failing injected recovery assertion.

```ts
import {it,expect,vi} from 'vitest'
import {startDomain,addProject} from '../us1-helpers.js'
import {OWNER_ACTOR} from '../../src/domain/write.js'
import {listNotices} from '../../src/domain/notices/service.js'
import {registry} from '../../../tools/docket-sync/sources/usage-outside.mjs'
const partial={ok:false,partial:true,interval_ms:300000}
const ok={ok:true,coverage_complete:true,backlog_files:0,interval_ms:300000}
const drain=()=>new Promise(r=>setImmediate(r))
function setup(end){
 const d=startDomain({seed:false})
 end(()=>d.cleanup())
 addProject(d,'FR')
 const configure=(enabled=true,paths=[])=>d.write(OWNER_ACTOR,(w,s)=>s.usage.setSettings(w,{enabled,coordinator_folders:paths.map(path=>({path,project:'FR'}))}))
 configure()
 const snap=()=>d.services.usage.syncConfig(d.read()).settings.inventory
 const w=(attempt,g='a')=>({attempt,generation:g.repeat(64),basis:snap().basis})
 const get=k=>JSON.parse(d.sql.prepare('SELECT value FROM settings WHERE key=?').pluck().get(k)??'null')
 const view=()=>[get('usage_helper_pass'),get('usage_helper_seen_at'),get('usage_radar_scope:inventory')]
 const status=()=>[view()[0],get('usage_notice_progress'),listNotices(d.read(OWNER_ACTOR),{scope:'all',limit:50}).health.checked_at]
 const route=async p=>{const response=await d.server.request('/api/sync/usage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)});expect(response.status).toBe(200)}
 const ops=inventory=>{
 const s={inventory,run:ok,records:[],outside_totals:[]}
 const batch=(index,total=2)=>({...s,batch:{index,total},run:partial})
 return {r:{reservation:inventory,records:[],run:partial},a:batch(0),b:batch(1),one:batch(0,1),s,f:{...s,run:{ok:false,error:'unreachable',interval_ms:300000}}}
 }
 const schedule=vi.spyOn(d.server.runtime.services.notices,'schedule')
 end(()=>schedule.mockRestore())
 return {d,w,ops,route,view,status,configure,schedule,snap}
}
function* perm(s){if(!s)yield '';for(const c of new Set(s))for(const p of perm(s.replace(c,'')))yield c+p}
it('receipt set after reservations',({onTestFinished})=>{
 const {d,w,ops,view}=setup(onTestFinished)
 const old=ops(w(1)),cur=ops(w(2,'b')),other=ops(w(2,'c'))
 const map={...cur,x:old.a,y:old.s,z:other.s,l:{records:[],run:ok},u:{records:[],run:ok,outside_totals:[]},h:{records:[],run:ok,inventory:w(1)}}
 const send=p=>d.services.usage.ingest(d.read(),p)
 send(old.r);send(cur.r)
 let count=0
 for(const bag of ['absxy','absrl','abszh','aabss','absfu','absff','absur','asx','abz']){
 let ref
 for(const order of perm(bag)){
 d.sql.exec('SAVEPOINT probe')
 for(const ch of order)send(map[ch])
 const v=view()
 expect(v[0].state==='complete').toBe([... 'abs'].every(c=>order.includes(c))&&!/[fu]/.test(order))
 expect(v[2].attempt).toBe(2)
 ref??=v;expect(v).toEqual(ref)
 d.sql.exec('ROLLBACK TO probe; RELEASE probe'); count++
 }}
 console.log('orders',count)
})
it('A B C',async({onTestFinished})=>{
 const {w,ops,route,view}=setup(onTestFinished)
 const u={records:[],outside_totals:[],run:ok}
 await route(u);const a=ops(w(1))
 for(const p of [a.r,u,a.one,a.s])await route(p)
 expect(view()[0].state).toBe('partial')
 const b=ops(w(2)),c=ops(w(3,'b'))
 for(const p of [b.r,c.r,b.one,b.s,c.f,c.one,ops(w(3,'b')).s])await route(p)
 expect(view()[0].state).toBe('failed')
 expect(registry(['C:/a'],{reply:{ok:true,result:{worktrees:[],truncated:false,hostScope:{omittedHostIds:42}}}}).ambiguous).toBe(true)
})
it('schedule on each permutation and PSF SPF',async({onTestFinished})=>{
 const {w,ops,route,schedule,view,d}=setup(onTestFinished)
 let n=0
 for(const order of [...perm('abs'),'PSF','SPF']){
 const old=ops(w(++n)),cur=ops(w(++n))
 await route(old.r);await route(cur.r);d.clock.advance(1000)
 schedule.mockClear()
 const events={...cur,P:old.a,S:cur.one,F:old.b}
 for(const c of order){await route(events[c]);if(c==='S')await route(cur.s);if(c==='F')await route(old.s)}
 await route(cur.s);await route(old.f)
 expect(view()[0].state).toBe('complete');expect(schedule).toHaveBeenCalledTimes(1);await drain()
 }
})
for(const mode of ['before','after','off-on','change-revert','queued failure','late failure','queued newer','backlog','legacy incomplete','legacy complete','legacy partial','legacy queued newer','unwitnessed']){
 it(mode,async({onTestFinished})=>{
 const {d,w,ops,route,view,status,configure,schedule}=setup(onTestFinished)
 const x=ops(w(1)),y=ops(w(2))
 if(mode.startsWith('legacy')||mode==='unwitnessed'){
 await route({records:[],run:mode==='legacy partial'?partial:{...ok,coverage_complete:mode!=='legacy incomplete'},...(mode==='unwitnessed'?{outside_totals:[]}:{})})
 if(mode==='legacy queued newer')await route(x.r)
 }else{
 await route(x.r);await route(x.one)
 if(mode==='before'||mode==='after'){
 d.clock.advance(3*3600000)
 if(mode==='before')await route(x.s)
 await route(y.r)
 if(mode==='after')await route(x.s)
 await route(y.one);await route(y.s)
 }else if(mode==='off-on'||mode==='change-revert'){
 if(mode==='off-on')configure(false);else configure(true,['C:/new'])
 d.clock.advance(300000);configure();await route(x.s)
 }else{
 await route(mode==='backlog'?{...x.s,run:{...ok,backlog_files:1,coverage_complete:false}}:x.s)
 if(mode==='late failure')await drain()
 if(mode.endsWith('failure'))await route(x.f)
 if(mode==='queued newer')await route(y.r)
 }}
 await drain()
 console.log(mode,schedule.mock.calls.length,JSON.stringify(status()))
 })
}
for(const mode of ['success early','success late','failure early','failure late','fail before drain','fail after drain','off during confirmation','reordered folders']){
 it(mode,async({onTestFinished})=>{
 const {d,w,ops,route,status,configure}=setup(onTestFinished)
 if(mode==='reordered folders')configure(true,['C:/one','C:/two'])
 const pass=async n=>{const p=ops(w(n));await route(p.r);await route(p.one);await route(p.s);await drain()}
 for(let i=1;i<=35;i++){await pass(i);d.clock.advance(300000)}
 const x=ops(w(36)),y=ops(w(37));await route(x.r);await route(x.one)
 if(mode!=='success late')await route(x.s)
 if(mode==='failure early')await route(x.f)
 await drain();d.clock.advance(300000);await route(y.r)
 if(mode==='success late')await route(x.s)
 if(mode==='failure late')await route(x.f)
 await route(y.one)
 if(mode==='off during confirmation'){configure(false);d.clock.advance(1000);configure()}
 if(mode==='reordered folders')configure(true,['C:/two','C:/one'])
 await route(y.s)
 if(mode==='fail after drain')await drain()
 if(mode.startsWith('fail '))await route(y.f)
 await drain()
 console.log(mode,JSON.stringify(status()))
 })
}
for(const mode of ['success late','failure late','fail after drain','off-on','changed back','modern incomplete','legacy incomplete','lost confirmation response']){
 it('requirement '+mode,async({onTestFinished})=>{
 const {d,w,ops,route,status,configure,schedule}=setup(onTestFinished)
 if(mode==='legacy incomplete'){
 await route({records:[],run:{...ok,coverage_complete:false}})
 await drain();expect(schedule).toHaveBeenCalledTimes(0);return
 }
 const pass=async n=>{const p=ops(w(n));await route(p.r);await route(p.one);await route(p.s);await drain()}
 for(let i=1;i<=35;i++){await pass(i);d.clock.advance(300000)}
 const x=ops(w(36)),y=ops(w(37));await route(x.r);await route(x.one)
 if(mode!=='success late')await route(x.s)
 await drain();d.clock.advance(300000)
 schedule.mockClear()
 if(mode==='lost confirmation response'){
 const {createRunner}=await import('../../../tools/docket-sync/lib/runner.mjs')
 const {createDocket}=await import('../../../tools/docket-sync/lib/docket.mjs')
 const usage=await import('../../../tools/docket-sync/sources/usage.mjs')
 const {mkdtempSync,rmSync}=await import('node:fs')
 const dir=mkdtempSync(process.env.TMPDIR+'/empty-')
 onTestFinished(()=>rmSync(dir,{recursive:true,force:true}))
 const docket=createDocket({baseUrl:'http://fixture.invalid',fetchImpl:async(url,init)=>{
 const response=await d.server.request(new URL(url).pathname,init)
 if(init.body&&JSON.parse(init.body).run.ok){await drain();throw Error('lost response')}
 return response
 }})
 const entry={state:{},failures:0,records_sent:0}
 const runner=createRunner({docket,store:{source:()=>entry,save(){}},log:()=>{},sources:[{...usage,collect:ctx=>usage.collect(ctx,{roots:{codex:dir,claude:dir}})}]})
 expect(await runner.once()).toEqual({usage:'failed'})
 }else{
 await route(y.r)
 if(mode==='success late')await route(x.s)
 if(mode==='failure late')await route(x.f)
 await route(y.one)
 if(mode==='off-on'){configure(false);d.clock.advance(1000);configure()}
 if(mode==='changed back'){configure(true,['C:/new']);configure()}
 await route(mode==='modern incomplete'?{...y.s,run:{...ok,coverage_complete:false,backlog_files:1}}:y.s)
 if(mode==='fail after drain'){await drain();await route(y.f)}
 }
 await drain()
 const [p,progress,checked]=status()
 console.log(mode,JSON.stringify(status()))
 if(mode==='modern incomplete')expect(schedule).toHaveBeenCalledTimes(0)
 else if(mode==='success late')expect(checked).toBe('2026-11-06T14:00:00.000Z')
 else {if(mode==='lost confirmation response')expect(p.state).toBe('failed');expect(checked).toBeNull()}
 })
}
it('budget exception between commit and schedule',async({onTestFinished})=>{
 const {d,w,ops,route,status,schedule}=setup(onTestFinished)
 const p=ops(w(1));await route(p.r);await route(p.one)
 const spy=vi.spyOn(d.server.runtime.services.taskBudget,'clearBudgetPending').mockImplementationOnce(()=>{throw Error('fixture failure')})
 const response=await d.server.request('/api/sync/usage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p.s)})
 spy.mockRestore()
 await route(p.s);await drain()
 console.log('fault',response.status,schedule.mock.calls.length,JSON.stringify(status()))
 expect(schedule).toHaveBeenCalledTimes(1)
})
it('reservation unreachable',async({onTestFinished})=>{
 const {d,status,ops,w,route}=setup(onTestFinished)
 const prior=ops(w(1))
 for(const p of [prior.r,prior.one,prior.s])await route(p)
 await drain()
 const {createRunner}=await import('../../../tools/docket-sync/lib/runner.mjs')
 const usage=await import('../../../tools/docket-sync/sources/usage.mjs')
 const entry={state:{},failures:0,records_sent:0},posts=[]
 const docket={reader:()=>({}),readSource:()=>d.services.usage.syncConfig(d.read()),syncCapabilities:()=>({usageRunMetadata:true}),post:(_name,p)=>{posts.push(p);throw Object.assign(Error(),{code:'unreachable'})}}
 const runner=createRunner({docket,store:{source:()=>entry,save(){}},log:()=>{},sources:[usage]})
 expect(await runner.once()).toEqual({usage:'failed'})
 expect(posts).toHaveLength(2)
 expect(posts[0].reservation.attempt).toBe(2)
 expect(posts[1].inventory).toEqual(posts[0].reservation)
 expect(status()[0]).toMatchObject({inventory_attempt:1,state:'complete'})
})
```
