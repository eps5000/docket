# DKT-628 integrated journeys

See [the live report](RUN.md) for the five observations, including incomplete
journeys. The offline preview validates fixture shapes and never runs a journey.

From the repo root with Node 22 and the workspace dependencies installed, run

```sh
pnpm --filter @docket/shared exec tsc -p tsconfig.build.json
node tools/dkt628-journeys/offline.mjs
```

## Repeating a seeded attempt

Use only on a provisioned worker with local Docker, a new child run under
the epic producer, and the uploaded control bridge. Verify the Docker context
and choose a free, approved local port. From the repo root, for example,
`node tools/dkt628-journeys/live.mjs J4 18628 "$CHILD_RUN_ID"`. Use J3, J1,
J2, J4, J5 order for a full pass. J1 currently stops at Planning. Treat an
assertion or refusal as a finding and inspect its trace before proceeding.
Never report an offline preview or a partial attempt as a pass.

Each invocation builds docker/Dockerfile at the current SHA, starts a unique
loopback-only container with an anonymous /data volume and --rm, then verifies
the ID, binding, mount and Docker health before any fixture traffic. It uses
local trust, a dedicated CSRF jar, the disposable's own agent token and isolated
MCP credential stores. No sample data, restore, Compose environment or host
mount is used. The separate control bridge records the resource and its
release. Check cleanup after interruption. Keep the private JSONL trace local
and publish only selected evidence without session information.

## Observers and remaining coverage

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
- **J2** starts in Build. Run reset and immediate undo on one seed. On the
  restored epic, reset, release the builder, reclaim, useProducer, approveSet with the
  same versions and readiness. Compare outcomes, approval generations,
  verification, pins and status before and after. No owner writes from final
  approval to Ready. Retest after DKT-842. A new epic excludes DKT-621's old cohort.
- **J4** calls failedTwice on the claimed ticket and unattendedExit on the
  other. Use distinct PR numbers. Compare activity cursors and the intended
  recipients' reads. A duplicate snapshot of one event is one alert. The PR
  inputs are synthetic records submitted to Docket Sync, never GitHub writes.
- **J5** starts with a producer-triaged ticket and a verifier's failed scope
  note. The epic question must carry the ticket ID. Use withdraw and inspect
  Needs you alongside the ticket's next_owner and next_action before recheck.
  A pass must advance to readiness. Repeat with gaps, queued scope questions
  and producer loss as applicable. DKT-554 landed. Check DKT-605 and DKT-534.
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
