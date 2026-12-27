# DKT-833 independent review — CHANGES

|Q|Verdict|Evidence at 214eb79eb64173c55be272680522f2e177715ab3|
|---|---|---|
|1|MEDIUM|tools/docket-sync/sources/usage-outside.mjs:16–26,81–94 and usage.mjs:680–692. Probe C accepts omittedHostIds=42 because length is undefined. With an otherwise clean scan this malformed Orca reply allows complete coverage. dkt833-coverage.test.ts:87–107,174–192 passes for anonymous POSIX usage, omitted arrays, bad rows and limits. Drive roots have one reading, with containment checked at usage-outside.mjs:125–141 and conflicting contexts rejected.|
|2|PASS for new data|shared/src/api/usage.ts:333–345 and usage-outside.mjs:643–652 constrain the witness to an integer and two digests. dkt833:101–105 checks all fixture posts. The literal all-POST claim has a legacy exception. Authorized placed records still carry session_id and canonical workspace (usage-outside.mjs:398,635 and dkt590-reader.test.ts:1667), unchanged under guarantee 6.|
|3|HIGH|server/src/domain/usage-ingest/outside.ts:75–120 and usage.ts:1130–1151. Probe A shows two distinct unwitnessed passes straddling a reservation leave its basis valid and the delayed success resolves. Probe B shows a failed #3 discarded after #2 changes the basis, then the same #3 and generation with refreshed basis resolves. Generation is compared only indirectly via prior state, never against an independently selected current generation. dkt833:144–168 covers one gap, failed current attempts, partial, backlog, changed registrations, replay and later-first ordering only.|
|4|HIGH|outside.ts:103–120 folds a singleton after checking the prior basis. Probe B with two successes reserved on one basis leaves floor 1 in order 1,2 and floor 2 in order 2,1. First arrival selects the winner even within one generation. No ingest ID participates. Compare dkt590-outside.test.ts:390–400 and dkt833:161–168.|
|5|PASS|usage-outside.mjs:632–657,677–704 builds and delivers the witness, usage.mjs:700–705 passes basis metadata and lib/runner.mjs:215–224 hands off a key. dkt590-reader.test.ts:1027 and dkt833:98 passed.|
|6|PASS|outside.ts:86–103, usage.ts:1130, usage.mjs:705 and usage-outside.mjs:693–704 preserve legacy omission, unwitnessed modern partial and capability gating. docket-sync-usage.test.ts:283–307 and dkt590-outside.test.ts:342–356 passed.|
|7|PASS|usage-outside.mjs:120–141,632–643 retains proof rendering and ledger projection. lib/runner.mjs:199–206,227–238 retains durable session gating. dkt585-session.test.ts:454–489 and dkt590-reader.test.ts:925 passed.|
|8|PASS|dkt833-coverage.test.ts:11–41,62–107 uses real runner, store and routes with normal setSettings setup, fixture roots, Orca reply and simulated time. 675 drives plus 28 POSIX, backlog zero on first pass, checked_at and learn. GET session_check is null so no active session child is exercised here.|
|9|PASS|RED 28ac9f8f5b5699f0415529e87370509a5ee3fed7; GREEN 66534da8776831d7e1dd715517a0aa3573d6b945. Exact ticket regression check and evidence match. RED adds only the test and fails at 64–66,84 for incomplete, ambiguous, warning and null checked_at. GREEN 10/10 and head pass. GREEN expanded RED to route-level coverage at 62–107.|
|10|MEDIUM|docs/decisions/DKT-590.md:15–17 and docs/BUILD_SPEC.md:1031 cite DKT-833 but overstate order independence and malformed-reply rejection per probes B and C.|
|11|PASS with Q3 caveat|214eb79e changes interrupted from chained basis to true at outside.ts:78,99 so repeated unwitnessed retries serialize identically. No assertion changed. dkt590-outside.test.ts:444–475 compares entire persisted permutations. DKT-588 first run passed including bounds at dkt588-usage-slots.test.ts:495,745. No full-suite claim independently repeated.|

## Reproduction

From the pinned repository root with Node 22.23.5, using only an in-memory database. A covers successive gaps, B competing reservations and C malformed host metadata. These are direct function probes, not observations of concurrent production readers.

```sh
node --experimental-strip-types --input-type=module <<'JS'
import {DatabaseSync} from 'node:sqlite'
import {inventoryBasis,admitInventory} from './server/src/domain/usage-ingest/outside.ts'
import {registry} from './tools/docket-sync/sources/usage-outside.mjs'
const db={sqlite:new DatabaseSync(':memory:')}
db.sqlite.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,created_at TEXT,updated_at TEXT)')
const snapshot=()=>inventoryBasis(db,[])
const post=(inventory,ok=true)=>admitInventory(db,{inventory,outside_totals:[],run:{ok,coverage_complete:true,backlog_files:0}},new Date().toISOString(),[])
const reserve=(n,g)=>({basis:snapshot().basis,attempt:n,generation:g.repeat(64)})
post()
const pending=reserve(1,'a')
post()
console.log('second gap preserves basis',pending.basis===snapshot().basis,'pre-gap success resolves',post(pending))
const old=reserve(2,'a'), newer=reserve(3,'b')
console.log('older success',post(old),'newer failure',post(newer,false),'floor',snapshot().floor,'reused failed attempt success',post(reserve(3,'b')))
db.sqlite.exec('DELETE FROM settings')
const earlier=reserve(1,'a'), later=reserve(2,'a')
console.log('1 then 2',post(earlier),post(later),snapshot().floor)
db.sqlite.exec('DELETE FROM settings')
console.log('2 then 1',post(later),post(earlier),snapshot().floor)
const result={truncated:false,worktrees:[],hostScope:{omittedHostIds:42}}
console.log('malformed omittedHostIds blocks',registry(['C:/a'],{reply:{ok:true,result}}).ambiguous)
JS
```

Observed

```
second gap preserves basis true pre-gap success resolves true
older success true newer failure false floor 2 reused failed attempt success true
1 then 2 true false 1
2 then 1 true false 2
malformed omittedHostIds blocks false
```

## Test results

TMPDIR=/workspaces/tmp throughout. Frozen pnpm install succeeded. From server at the pinned head:

- `pnpm exec vitest run dkt833 dkt820 dkt590 dkt587 dkt585 dkt588 usage-outside docket-sync-usage notice-rule` passed 246 tests in 10 files, first run.
- `pnpm exec vitest run b63-usage docket-sync-compat notice-replay notice-patterns` passed 79 tests in 5 files.
- In clean git archives at RED and GREEN after offline frozen installs, `pnpm exec vitest run dkt833` exited 1 and 0 respectively as detailed above.

