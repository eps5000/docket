# DKT-628 field observations, 29 December 2026 UTC

Child run run_01MB11ZRHMYGSXFHW0C4NDZM9S. Producer to classify and relay.
Selected results, run IDs, timestamps, sync bodies, errors and workflow tokens
are in round2.jsonl in execution order. Each attempt starts again at JNY-1.
I checked source locations by text on 267ace1ace39f06dac3aaf4ebde2b9293bf3950a.
Git ancestry confirmed 346cee4c4, 1bbefab44 and f120a254b.

## Environment

One local Docker 29.9.1-namespace image built in about 27 seconds
(14:07:10–37, config 96e0f967b3a8). Separate disposable containers with
anonymous /data volumes reached health in about 5.3 seconds. Local port
18628 only, both loopback hostnames allowed. Each was registered by heartbeat,
stopped and checked absent with its volume. No restored data or host instance.
The wrapper now overrides the target URL. Only tracking used that wrapper.
For fixtures the underlying uploaded docket-mcp-bridge.cjs used the
container URL and token and isolated per-role stores. No connection errors.
The earlier parent ID was refused as closed. Eric supplied the current lead.
The large context omitted workflow notes, retrieved via get_agent_files.
Dependencies were initially absent for lint. Frozen install and pnpm -r lint passed.

The harness was absent from main. Restored only the common and J3/J5/J1 files
from b43d111c. To reproduce on the same checkout, build docker/Dockerfile
with DOCKET_COMMIT set to the SHA above and tag j628r2-267ace1. Run
node tools/dkt628-journeys/live.mjs JOURNEY 18628 CHILD_RUN_ID with a live
worker channel on a local Docker box. Use J3, J5, J1 separately. Assertions
preserve unexpected states. J2 and J4 were neither run nor edited.

## J3 ran, settlement did not show stored Done

Added the same repo success observation as J4, then supplied synthetic
queued and merged facts through Docket Sync. First attempt expected no
dependency rows but got a retained cleared row. Corrected to require that
exact predecessor, cleared true and waiting_for null. Fresh attempt at
14:08:06.712 returned JNY-2 to ready/claimable after no PR, with exactly one
producer note. Replacement claimed at .785, parked complete, and #609
merged .832 to done/delivered. JNY-3 became claimable and was claimed .869.
Partial park .904, #559 merge .929, acknowledgement .939 and relates link
to JNY-4 .948 all left stored progress. From merge onward workflow already
reported closed/done/delivered with disagrees true, no blocker and no next
owner. Stopped at the failed immediate post-link assertion. No later sweep
observed. This does not establish permanent blockage. See
server/src/domain/exit-reports.ts lines 172–205 for settlement candidates.

## J5 ran, withdrawal GREEN with unexpected direct Ready

RED at 13fcfe39a9dab7383519b5ad87622f508b8f808a (b43d111c evidence):
09:59:36.451 JNY-3 retained owner_scope_decision/owner, scope_failed and
unchanged token after withdrawal of q_01MB0KVD5N1DBPC8NYVPQ0G7WY.
Zero groups but one stale review action remained.

On 267ace1a after DKT-605, a failed letter check on mid-flight JNY-3 created
JNY-1 question q_01MB1231TM0H90AXMRNECM9RFD. At 14:08:27.014 withdrawal
returned planning/scope_check/verifier, blocking [], changed token. All-scope
Needs You went from one question group to zero, zero owner_actions including
zero reviews, and no “Decide whether to add, defer or drop JNY-3”. Epic
question list empty. SQLite still showed fail with null owner_choice and one
producer note including “Recheck against the visible-only export requirement.”
At .172 the new scope pass reached ready/claimable/implementer directly.
The assertion expecting readiness_check failed, so no separate readiness
note was sent. See server/src/domain/workflow/scope.ts lines 114–144.

## J1 ran

Seeded time only on this disposable. A 61-minute backdate allowed producer
replacement but claim_lead refused takeover_risky for recent_activity.
The two-hour holder rule (server/src/config.ts line 153) is separate from
the producer window. Used 125 minutes for producer_at, run creation,
park and signal times and relevant fixture event times (see
server/src/domain/epic-producer.ts lines 190–213). First worker lacked
explicit producer so the later fixture supplied one. An earlier epic
closed automatically before review declaration. Declared review before
merge, then corrected the packet prefix after validation. The packet
uses synthetic .invalid metadata and the required default environment
label only. No request to that URL or actual review environment.

JNY-1's disconnected parked holders had null leases. Recorded coordinator
used update_item then claim_lead. At 14:10:45.576 replacement-producer
kept Planning. After approval, verification and Build, second-producer
kept progress/building at 14:11:03.924. No owner or host recovery.
JNY-2 worker run_01MB12799W3PH9ECR6AJ193X16 disconnected open, lease
shortened to 14:10:46.785. At 14:11:03.480 it was interrupted with
replacement-producer retained, ticket in progress. Successor claimed
with Replacement_Producer and Docket stored replacement-producer.
The successor parked complete and disconnected. At 14:11:04.030 it held
a null lease, #625 sync closed JNY-2 at .070 and run state was finished
by .142. Checks were already passing before park. This proves parked
closure on merge, without a separate last-check write by a producer.

At 14:11:04.172 JNY-1 entered review/owner_review. The recorded coordinator
updated producer after disconnect while the old run was still held.
Its shortened lease expired at 14:11:05.522. After engine interruption,
third-producer claimed Review at 14:11:22.246 and finished
run_01MB128CZQV7XGCTCJH35CETRF at .251. Review remained with the owner
at .263. This finishes the replacement run only. No owner approval or
epic Done is claimed. The Review loss used open expiry, not parked takeover.
