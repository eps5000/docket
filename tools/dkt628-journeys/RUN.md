# DKT-628 live journeys on 2026-12-29

**Two passed, two stopped on observed behavior, one inconclusive.** These are
worker observations for the producer to relay. No epic checks were edited.
All times are UTC. [Selected trace](observations.jsonl) includes timestamps,
run IDs, workflow states, sync inputs and activity, with no session credentials.
Item numbers restart in each new JNY project. Source line numbers below were
checked by text at 13fcfe39, the harness merged with origin/main 36b59e45
(including DKT-554). Only harness files changed during observation.

## Stand-up

Docker 29.9.1-namespace, unix:///var/run/docker.sock, DOCKER_HOST empty on
worker-host-3. Built docker/Dockerfile with DOCKET_COMMIT set to the checkout
SHA. Every attempt used docker run --rm with an anonymous /data volume,
127.0.0.1:18628 mapped to container port 18628, both localhost and 127.0.0.1
allowed, and planning, build and release engine writes. No host proof container,
backup, dev instance or GitHub connection outside Docket Sync was used.
The fresh project's default workflow reported owner-only Ready and still
advanced verified epic tickets automatically.

The first build started 09:55:24.478 and reached container inspection at
09:56:02.198 (37.72 s). Docker treated --until 90s as a time in the past
and rejected the event range. Health still read starting. That attempt was
labelled J4 under the initial dispatch and made no fixture calls. Replaced
the relative value with a future UTC timestamp. The first cached rebuild
started 09:56:27.456, confirmed healthy after 8.088 s and created JNY after
8.639 s. Timing includes resource registration. All eight attempts registered
and released their resources and verified container and volume absence.
Vite warned about large chunks and a ChatView import that was also static.
No product files or tests changed.

## J3 ran, inconclusive at merge (trace 4–39)

JNY-1 entered Build. JNY-2 builder run_01MB0KNXE731NT7QZYEFR0D7XW finished
without a PR. At 09:56:36.453 activity cursor 80 addressed one actionable
producer note and the digest showed one. At .464 the ticket was ready,
claimable, next_owner implementer. Replacement run_01MB0KNXHCVPBQP62MYF2Y8H97
claimed it at .532, supplied seeded check evidence and parked complete.
Sync accepted both queued and merged #609 (one changed each). At .594 the
expected Done was still progress, parked, run_parked, next_owner implementer,
pr_fact_source unknown. Stopped at that immediate read. No later reconciliation,
JNY-3 dependency release, partial exit or JNY-4 settlement was observed.

The fixture sent PR records without a repository success observation.
server/src/domain/sync.ts lines 217–234 treats absent last_sync_at as stale.
This limits the inference about DKT-618. For a new producer-authorized
attempt include the repository observation as in J4 and check freshness before
using the merge as evidence. This result alone cannot establish a product failure.

## J1 ran, blocked in Planning (trace 40–57)

Initial setup validation required the coordinator's live GET stream
(server/src/mcp/tools/runs.ts lines 58–74). Opened it for the bridge-issued
fixture session and retried on a clean instance. Recorded export-producer,
claimed JNY-1 under run_01MB0KRB0RD1TH33CQ93PSJ27J with the replacement as
coordinator, and disconnected the producer at 09:57:55.899. The lead remained
recorded, planning, clarify, next_owner planner. At .919 the recorded
coordinator's update_item to replacement-producer received a Docket refusal.

> JNY-1's producer is export-producer, last seen 09:57 UTC. Work under it, or take over only after it has been silent for 30 min; the owner can change it.

Code conflict, takeover_after 10:27:55.864. DKT-625 is relevant. Stopped
before replacement claim, Build or Review. No host or owner takeover used.
This was the only Docket rule refusal. No connection error occurred.

## J2 ran and passed (trace 58–100)

JNY-1 entered progress/building with JNY-2 claimed. The first owner reset
mut_01MB0KS6G600KZAWFJR0T7CE6Z invalidated both outcomes and set at
09:58:24.006, with planning/clarify and pinned false. Undo at .135 restored
progress/building and the exact two approval records including decision IDs.
The same restored epic was reset again at .234. Released the builder,
reclaimed as run_01MB0KS6V1GQ5BBYZCP97S8NNX, confirmed outcomes and approved
the unchanged document versions. The two new approvals were current at .393.
At .505 it still required verify, next_owner verifier. Verifier
run_01MB0KS6ZV9Q7F83777NBES85Y passed the ticket and both reached Ready by
.560 (approved and claimable) with no further owner write. Approval snapshots
used read-only SQLite in the owned disposable. DKT-842's agent pin path and
DKT-621's grandfathered cohort were outside this fresh-epic observation.

## J4 ran and passed (trace 101–171)

First read omitted get_changes cursor, which correctly returned an empty
baseline (docs/MCP_SPEC.md line 695). Corrected the observer to take its
cursor before sync and repeated from a fresh target. No GitHub calls.
Submitted a successful repo observation plus synthetic PR records through
POST /api/sync/github. JNY-2 was claimed by run_01MB0KTWDKFVXYERKE4VNKSPYS.
Queued #612, failed the same head twice, and saw counts 0, 1, 1. The worker
read the same note as activity cursor 76 at 09:59:19.286, addressed to worker.
Unclaimed JNY-3 got #613 entered then left while open. Cursor 80 at .339
addressed the producer and its digest contained that one alert. For #1378
two observations with changed head and empty queue histories gave zero
alerts. This reproduces the available facts, not a live cancellation.
Both tickets ended progress/in_merge with next_owner implementer and
pr_fact_source sync, including the unattended ticket.

Alerts only are correct. DKT-612 gaps 1–2, decision
dec_01MAV0SVPNTYV77QKN5SZ9XC5R, defer classification and bounded re-queue to
DKT-631. No write was attempted. Gap 3 routes pre-entry silence to DKT-844.

## J5 ran and failed after withdrawal (trace 172–203)

JNY-3 added in Build and triaged at 09:59:36.368 reached scope_check,
next_owner verifier. A failed letter check created JNY-1 question
q_01MB0KVD5N1DBPC8NYVPQ0G7WY naming JNY-3 in form.scope_decision.ticket_id.
The producer withdrew it at .426. At .451 workflow_state still said
owner_scope_decision, next_owner owner, blocking scope_failed, owner_waits 0.
The token ws1.23.JNY-3.75.da49fd700 was unchanged. At .463 the epic question
list was empty. Needs You went from one question group to zero but retained
one review action, “Decide whether to add, defer or drop JNY-3”. Expected
scope_check and verifier. Stopped before the new pass. DKT-605 is relevant.
DKT-554 was present, but producer absence, queued questions, DKT-534 readiness
gaps and DKT-566 parked resume were not exercised.
