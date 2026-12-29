# DKT-628 integrated journeys

**Build-only handoff. All five journeys are stubbed.** No target, stand-up,
duration, ticket IDs, live states or alert counts have been observed. The
offline command checks fixture shapes and prints five JSON lines. Its exit
code only describes that validation. It accepts no address or run flag.

From the repo root with Node 22 and the workspace dependencies installed, run

```sh
pnpm --filter @docket/shared exec tsc -p tsconfig.build.json
node tools/dkt628-journeys/offline.mjs
```

## Seeded stand-up recipe for the later placement

1. Wait for the coordinator's provisioned box and allocated port. Use a clean
   checkout at the revision to be evidenced. Record that SHA and any change
   from the baseline below. Run on the machine owning the new loopback binding,
   with local Docker and the uploaded bridge available. A forwarded port alone
   cannot prove ownership. If Docker and the driver are on different hosts,
   stop for a coordinator-approved split and an instance identity check.
2. Supply the missing observer to `withJourney(id, port, observe, record)`.
   It calls `withSeededInstance` once per case. Use a synchronous JSONL writer
   for `record`, with a new private evidence file for each attempt. Register
   the generated name and volume in the child run heartbeat and release them
   after cleanup. Keep the control client separate from all fixture roles.
3. The recipe builds `docker/Dockerfile` with the checkout SHA, sets both
   loopback Host values, binds only 127.0.0.1 and starts with an anonymous
   Docker volume at /data and local trust. No Compose env file, sample rows,
   host mounts, backup, GitHub client or existing container enter the recipe.
   Each container has a unique docket-proof628 name. A port collision must
   fail the run. Never attach to whatever answered on that port.
4. The driver verifies the returned container ID, mount, binding and Docker
   health before HTTP. It records elapsed build-to-health time, bootstraps
   CSRF, creates JNY through the owner API and uses the disposable's own
   agent token and isolated bridge stores. The fixture clients close in
   finally. Docker stop by exact ID with --rm removes the anonymous volume.
   Check cleanup after interruptions and report any residue by exact ID.
5. Read the trace for API status, tool inputs, IDs, timestamps, responses,
   workflow_state and unexpected results. Keep full failure text. Distinguish
   refusal, invalid input, recovery and transport errors. Never report a setup
   failure as a journey result. Only the producer records the epic checks.

## Live observers still needed

Use J3 first and J5 last. Each observer receives the isolated IO functions and
the prepared fixture helpers and context. The steps in journeys.mjs are
planned observations only. No in-process Docket, direct database edits or
substitute response paths are used.

- **J3** uses a claimed ticket, a second ticket gated on its merge and a third
  for outstanding work. Use noPr, reopen, closeEvidence, complete and merge.
  Check the ticket's producer_note and the producer digest, then the dependent
  ticket. Use partial on the second worker, merge with a distinct PR number,
  confirm the hold persists through reconciliation, then settle via a relates
  link to the third ticket. DKT-618 affects the dependency tail. A hosted
  producer can get a chat wake instead of a note. This seed uses MCP roles.
- **J1** starts at Planning. Preserve the same epic through Build and Review.
  Capture each loss, refusal, named recovery route and successful replacement.
  Switch fixture roles with useProducer only after a real claim. Supply the
  current eligible review packet and release evidence. No owner takeover,
  forced status or invented route. Check DKT-625 first.
- **J2** starts in Build. Run reset and immediate undo on one seed. On a
  second, reset, release the builder, reclaim, useProducer, approveSet with the
  same versions and readiness. Compare outcomes, approval generations,
  verification, pins and status before and after. No owner writes from final
  approval to Ready. Wait for DKT-842. A new epic excludes DKT-621's old cohort.
- **J4** calls failedTwice on the claimed ticket and unattendedExit on the
  other. Use distinct PR numbers. Compare activity cursors and the intended
  recipients' reads. A duplicate snapshot of one event is one alert. The PR
  inputs are synthetic records submitted to Docket Sync, never GitHub writes.
- **J5** starts with a producer-triaged ticket and a verifier's failed scope
  note. The epic question must carry the ticket ID. Use withdraw and inspect
  Needs you alongside the ticket's next_owner and next_action before recheck.
  A pass must advance to readiness. Repeat with gaps, queued scope questions
  and producer loss as applicable. Check DKT-605, DKT-554 and DKT-534 first.
  A parked worker's resume signal is a separate observation for DKT-566.

## FR-008 evidence and source locations

DKT-628 spec.md version `dv_01MABMEXN96T1CK6FM716DF1RE` requires the reviewed
head to be unchanged, a failure classified as not caused by this PR and bounded
attempts. Otherwise the DKT-564 Problem path applies. **DKT-612 gaps 1 and 2**
were approved under `dec_01MAV0SVPNTYV77QKN5SZ9XC5R` at 2026-12-27T05:50:30.613Z.
Docket Sync is read-only. Classification, reviewed-head comparison, retries,
the ceiling and fallback were deferred to DKT-631. Gap 3 separately records
the pre-entry cancellation blind spot on PR #1378, routed to DKT-844. An
entered/left pair cannot prove detection of that case.

Locations rechecked by text at origin/main `4b5eb597`, with local line numbers

- docker/Dockerfile lines 1–4 and 81–96, server/src/config.ts lines 136–138
- server/tests/contract/dkt669-epic-ready.test.ts lines 84–184 and
  server/tests/integration/dkt547-back-to-planning-reset.test.ts lines 184–341
- server/src/domain/runs.ts lines 2248–2305 and
  server/tests/integration/dkt559-close-with-partial-exit.test.ts lines 83–121
- server/tests/integration/dkt612-pr-failure-alerts.test.ts lines 27–112,
  server/src/domain/messages.ts lines 524–569 and tools/docket-sync/lib/gh.mjs lines 106–141
- server/tests/contract/dkt247-scope.test.ts lines 19–102 and 775–789,
  server/src/domain/workflow/scope.ts lines 21–89
