# DKT-41 installed exact CI links: host PREP v2 / NO-START

## Exact source and resulting-main receipt

- PR #258 reviewed head `6eb9d04a3a663e9aa117dfd82aa881e38df8f7b7`, base `c7adadb4069f95d402d0ba79c519acd1d1feec1d`, three changed collector/test paths. Independent SOURCE/PRIVACY/BEHAVIOR PASS; hosted PR CI `46139426184` success.
- Queue combined #259 `da0722f1dd541e8aa757ddbc0cc3acfb4f5af884`, CI `46140290150` terminal Full success. Mergify merged at 11:39:33Z into main `148ea904d094883bc9fd6fd42c17bfcc7a923dfe`; both commits have parents `c7adadb` + `6eb9d04` and tree `0376fe58233d2b0995093b3cf19d7972bb2517fc`.
- Resulting-main CI `46140914668` success. Image run `46140914656` success; immutable `ghcr.io/eps5000/docket@sha256:9e05f3b15a7ddb3536572fa52c96c4d92ab1686c90d568f37c66ac3cd601df77` has linux/amd64 manifest `sha256:e63ec46e6670eca3ef7851e3b08186995301792b274f26b2b019cd9de781bcb1`. The `main` tag matched the same index at 11:41Z, but installation must pin the digest.

## Installed gap

The current 7420 service and host `docket-sync` helper were installed from prior main `c7adadb`. As of 11:45Z, `/api/work` selects the newly merged **PR #258** as DKT-41's current GitHub association (`number=258`, merged, checks passed), while `github.workflow_runs=[]`; the card's workflow-run phases remain Unknown. A read-only local probe of the new collector against GitHub found exact PR #258 PR-head run `46139426184` at head `6eb9d04a3a663e9aa117dfd82aa881e38df8f7b7` and resulting-main run `46140914668` at merge `148ea904d094883bc9fd6fd42c17bfcc7a923dfe`, both passed. The same probe also found historical PR #249 PR-head `46120160669` and main `46121565220`, but those are not the current Work card's selected PR. Combined membership has no verified collector source and must remain Unknown.

## Sole-writer action-time review before any install

DKT-3 is the sole possible Docket host writer. Recheck live 7420 and occupied dev 7421 IDs, image digests, health, ports and mounts; exact main source and immutable image/helper manifest; complete current Orca audit with `more=false` and no stale/overflow; Sync and Relay health/cursors; every live or retained Docket writer/wake and DKT-12 automation; capacity, protected recovery and rollback; and no overlap with DKT-40 Phase A/B quiet/export. Keep all Gameflow automations disabled and preserve their retained sessions. Require independent action-time host/writer/recovery verdict and an explicit bounded START naming one writer and exact mutation before pulling, pausing, installing or restarting anything. This PREP packet authorizes no host action.

## Installed readback after reviewed action

Record exact installed service image/revision and installed helper files/revision separately, with health and unchanged dev 7421. Wait for a natural GitHub Sync rotation and confirm freshness, exact repository/PR/head/merge identities and `/api/work` DKT-41 current **PR #258** `workflow_runs` containing observed PR-head `46139426184` and main `46140914668`; do not infer combined. If PR #249 remains separately displayed in history, verify its own distinct run identities without substituting them for #258. Recheck the DKT-1 Epic card activity and DKT-41 Work/card with an isolated headless browser: current links must target the exact #258 GitHub runs, open safely, avoid nested anchors, and remain keyboard reachable. The DKT-41 installed check stays TODO until that observed installed receipt is independently reviewed. Re-pin and re-review DKT-40's separate current-export packet after any service/helper change; no DKT-40 START from a DKT-41 install.
