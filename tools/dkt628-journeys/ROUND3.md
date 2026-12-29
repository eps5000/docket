# DKT-628 J3 only, 29 December 2026 UTC

JNY-3 converged to stored and computed Done. The first matching sample
was **300.129 s** after the harness observed the merge at 14:47:53.157.
The engine recorded the actual change earlier, **294.854 s** after that
observation, at 14:52:48.011, with `reconcile_reason: periodic`. Relative
to the synthetic PR's `merged_at` of 14:47:53.131, the intervals were
300.155 s and 294.880 s respectively. Sync returned at 14:47:53.149.

## Reading round3.jsonl

- Lines 19–31 show Ready after the no-PR finish, the same single producer
  note on two digest reads, the replacement claim and #609 reaching Done.
- Lines 32–35 explain round2.jsonl lines 31–33. The first attempt asserted
  zero dependency rows (see ROUND2.md). The API retained one JNY-2 row,
  cleared with no wait. JNY-3 was claimable and the new claim succeeded.
  Counting rows as outstanding blockers caused `1 !== 0`.
- Lines 36–47 show passing fixture checks, the partial exit, #559, the
  acknowledgement and a relates link to JNY-4. Stored Progress and
  computed Done still differed after the link. Four items existed, three
  eligible for a single 25-item page.
- Lines 48–53 show all four full workflow readings through 345.027 s and
  the engine event. Each reading shows delivered, no next owner and no
  disagreement. Round two's immediate equality assertion was premature.

The comparison was still outstanding in the fixture. No further completion
was submitted before reconciliation. A link is an explicit settlement
route in server/src/domain/exit-reports.ts (settledOf and assertNoItemsLeft).
This run cannot isolate the effect of the acknowledgement from the link
or establish that the exit was erased. Producer owns the close decision.

## Reproduction

Built docker/Dockerfile from a git archive of
06b5bf17cf169591d865f41a51a2e7f452378862 with DOCKET_COMMIT set to that
SHA. Harness head 38b0d71f ran with a live worker channel and independent
tracking heartbeats during the wait. On a provisioned worker with that
image and a free port, run from this directory with a fresh child run.

```sh
JOURNEY_IMAGE=j628r3-06b5bf17 node live.mjs J3 18628 "$CHILD_RUN_ID"
```

The record selects fixture calls, sync responses, observations and status
history from the trace. The harness verified removal of the fresh container
and anonymous volume. No production data or shared staging instance used.
