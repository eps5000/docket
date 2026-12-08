# DKT-41 a7 installed readback: producer evidence / independent verdict pending

## Service action and host identity

The coordinator explicitly STARTed DKT-41 service-only quiet at `2026-11-28T18:00:04Z` and explicitly RELEASED it at `18:08:38Z`. DKT-3's post-RELEASE host receipt reports sole 7420 container `ba46419c0b69` healthy/ready, immutable image index `sha256:30d5948793f6ca1d3fcf4fbae039950dc0f2aac71ee5bc19b4f463e7eef774b5`, OCI revision `a7bed7109fb5f183f6464a722edcf7fbbdba72ef`, the same `docket-data:/data` and `/host-code` mounts, and loopback port 7420. The separate occupied dev 7421 container `f073ecdb3897` remained unchanged and healthy. DKT-3 reports host Sync helper main148 hash 16/16 and Relay main92de hash 14/14, each Running with one exact node process; Relay was connected, hold-null, cursor `17857` at 18:10:34Z. Its full Orca audit at 18:09:11Z was complete, N137/P9/E128, error-null. This paragraph is relayed DKT-3 host evidence; the producer did not mutate or independently inspect the host.

## Two natural post-RELEASE rotations and aged snapshot

DKT-3 observed natural GitHub Sync success/error-null at `18:09:27.399Z` and `18:10:42.805Z` after RELEASE. No forced ingest, Sync reset or collector restart was used. Its read-only a7 SQLite check at 18:11:01Z found 197 retained snapshots and DKT-41's selected #260 exact head and merge. The stored PR-head/main run observation remained `17:56:34.107Z` (snapshot `17:56:38.805Z`), so it naturally crossed the 15-minute age threshold at about 18:11:39Z. These rotation and database facts are DKT-3's readback, separate from the producer's HTTP/UI observations below.

## Producer API observation

At `18:15:58.510Z`, read-only `GET /api/work` selected merged PR #260 for DKT-41 in `eps5000/docket`, with PR checks passed and `stale=false`. Its `workflow_runs` contained exactly PR-head run `46148058743`, attempt 1, head `5275020387bafb9acecb5b1c1bc731949bf2cd9b`, passed and observed `17:56:34.107Z`; and resulting-main run `46149580492`, attempt 1, head `a7bed7109fb5f183f6464a722edcf7fbbdba72ef`, passed and observed at the same time. At this readback, the observations were more than 19 minutes old. The API did not claim a combined run. PR #258 is historical and was not substituted for the current card's #260 association.

## Isolated headless browser observation

An isolated headless Edge session on the installed 7420 UI showed DKT-41's Work row and DKT-1 Epic card with #260 PR checks separately labeled, PR-head and resulting-main links both labeled **last observed passed** with the exact `17:56:34.107Z` timestamp and attempt 1, and Combined **Unknown**. DKT-41's item card also showed #260 with those two exact aged links and Combined Unknown. The Work and Epic links had these exact targets:

- PR-head: `https://github.com/eps5000/docket/actions/runs/46148058743/attempts/1`
- Main: `https://github.com/eps5000/docket/actions/runs/46149580492/attempts/1`

DOM inspection found the four Work/Epic run anchors and two item-card run anchors with `target="_blank"`, `rel="noreferrer noopener"`, `tabIndex=0`, and no parent anchor. Starting from the DKT-41 Work row link, Tab reached #260 PR, PR checks, PR run and Main in sequence. Starting from the DKT-1 Epic link, Tab reached the same sequence. At the Work PR and Main links and Epic Main link, `:focus-visible` matched with a solid 3px outline. Enter opened a new tab at the exact PR-head or Main attempt-1 URL; the Docket Work page stayed in place. The session was closed after the readback. The Epic card described DKT-1 as Live/Lead reviewing work; read-only item detail showed DKT-1's same claimed run `run_01M8HJMPE8B0S5ZPB2NMRNT2NS`, and DKT-38 remained Done with its finished run retained.

## Review boundary

This is a producer readback, not an independent installed PASS or owner acceptance. The independent verifier must check the exact service/Sync/Relay/audit receipts, current #260 API/UI evidence, link safety and keyboard behavior against this frozen document. Keep DKT-41's installed checks TODO and its same claim parked until the verdict. DKT-40's v11 PREP installed-c7 pin became stale after this service change; re-pin its separate export packet only after the DKT-41 installed verdict, then obtain independent DKT-40 action-time review. No DKT-40 export START, forced Sync, real-client pilot or Epic Done follows from this readback.
