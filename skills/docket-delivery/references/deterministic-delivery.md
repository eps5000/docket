# Reviewed-head delivery

**Read when:** This project ships `tools/docket-deliver` and you have a reviewed exact head to deliver.
**Don't read when:** No reviewed head or no project-owned delivery tool is available.

Read `tools/docket-deliver/README.md` for the current request shape and the project's merge profile. Invoke `node tools/docket-deliver/docket-deliver.mjs reviewed-round.json` with the reviewed branch, exact head, PR and review-round key. The tool owns guarded push, required CI and queue observation, and resulting-main proof; it does not deploy or mark a Docket ticket Done.

One reviewed round permits one CI-triggering push. Run focused checks before handing over the head. A finding gets a fresh fix task and a new reviewed round, with its fixes batched before the next push. Do not change a submitted head under the same round.

Read the single JSON result: `done` means the exact merge was confirmed; `waiting` names the event to await before invoking the same request again; `held` requires investigation and an explicit next action. A missing or failed check, changed head, queue uncertainty or absent resulting-main proof never counts as success. Keep code-host evidence and Docket status distinct: link the PR and record checks under the project's Workflow, then leave deploy to its authorized owner.
