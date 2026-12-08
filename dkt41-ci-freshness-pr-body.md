## Scope

- Keep exact passed CI run links beyond the 15-minute snapshot threshold while the GitHub source and repository are fresh and the PR head and merge SHA still match.
- Hide aged pending or failed runs. Label every link with its exact last observed status and time so a historical result is not presented as the current verdict.
- Invalidate cached run evidence when an unexamined PR changes its head or merge SHA. Keep combined CI Unknown unless separately observed and associated.

## Evidence

- Installed c7 service plus main148 helper retained exact #258 `ci_by_pr` snapshots from 12:35Z, but the current DKT-41 and Epic cards lost both links at 12:50Z when the server's 15-minute snapshot limit elapsed. The healthy helper rotates 198 candidates much more slowly than that limit. DKT-41 installed acceptance is HOLD.
- Exact local head `5275020387bafb9acecb5b1c1bc731949bf2cd9b` is based on main `148ea904d094883bc9fd6fd42c17bfcc7a923dfe`; four registered paths, no DKT-40/DKT-12 overlap or lease/radar hold.
- Focused server CI tests: 53 passed; Work card tests: 10 passed. Server and web typechecks, exact-path ESLint, formatting and diff checks passed. Independent exact-head review, hosted CI, queue, resulting-main and installed proof remain separate gates.

## Review limits

- Independent exact-head review passed source, privacy, behavior and accessibility. The 200-snapshot cap is near the current ~198 candidate rotation, so a larger roster could evict an older link; this change does not widen that cap or force a Sync cursor/host action.
- An aged failed run becomes Unknown/waiting after 15 minutes, deliberately avoiding a stale failure verdict. The visible accessible link uses raw ISO observation time; compact visual wrapping was not checked in the source review.
- A direct Work card aging regression and direct PR-head aging regression were not added; the server's shared `runsFromSnapshot` path is exercised through item GitHub tests, and card keyboard/text behavior through Work tests. `merged_sha` is retained in the CI snapshot rather than a PR table column; drift is invalidated on the next unexamined PR ingest.

Installed DKT-41 acceptance stays HOLD until reviewed source delivery and a separate installed readback proves stable exact links. DKT-40 export remains independent PREP/NO-START.
