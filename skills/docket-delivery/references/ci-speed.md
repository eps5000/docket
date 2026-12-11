# Reviewed-head delivery and CI speed

**Read when:** CI is slow, you change CI capacity or jobs, or this project ships `tools/docket-deliver` for a reviewed head.
**Don't read when:** You only open or await a PR without a project-owned delivery tool.

## Reviewed-head delivery tool

Read `tools/docket-deliver/README.md` for the request shape and project merge profile. Invoke `node tools/docket-deliver/docket-deliver.mjs reviewed-round.json` with the reviewed branch, exact head, PR and review-round key. The tool owns guarded push, required CI and queue observation, and resulting-main proof; it does not deploy or mark a Docket ticket Done.

Run focused checks before handing over the head. One reviewed round permits one CI-triggering push. A finding gets a fresh fix task and new reviewed round, with fixes batched before the next push. Do not change a submitted head under the same round.

Read the JSON result: `done` confirms the exact merge; `waiting` names the event to await before invoking the same request again; `held` needs investigation and an explicit next action. Missing or failed checks, a changed head, queue uncertainty or absent resulting-main proof never count as success. Keep code-host evidence and Docket status distinct: link the PR and record checks under the project's Workflow, then leave deploy to its authorized owner.

When the ticket requires production confirmation after merge, run the installed `docket-wait --production <resulting-main-sha>` yourself. It checks the running version against that SHA through local git ancestry (or the labelled synced linear-main fallback when git is unavailable). On a bounded timeout, wait again while deployment remains owed; do not idle for a coordinator relay. Then read production state and record the observed result before closing.

The gate rules in the skill always apply: never skip, weaken or bypass a check, and prove the gate whenever you change CI.

## Make CI parallel

1. **Find the slowest step first.** Read the timings of several recent runs. Don't optimize by guesswork.
2. **Split test types into separate jobs:** lint and types, unit, backend, API or contract, browser e2e.
3. **Shard slow suites,** giving each shard its own database, ports, temp folders and data. Shards that share state become flaky.
4. **Build shared artifacts once** and pass them to the jobs that need them.
5. **Measure before and after,** over more than one run. Keep the change only if it helps.

**Can't run jobs in parallel?** Put the fastest checks first so failures show up early.

## Run fewer runs

Count CI runs per merged PR, before and after, alongside how long each run takes. Where the project's tools allow it:

- **Start no CI on draft PRs,** and start the normal run when a PR is marked ready. Skipped required checks must never count as passing, and the merge queue's own temporary branches must still run everything.
- **Let the merge queue batch PRs,** so one full run on the combined code covers several. Keep the batch small and the wait short: a batch only saves runs when PRs arrive close together, and a failure splits it and delays the innocent PRs. Prefer a merge method that lands the tested tree as it is, so the main branch needn't run it again.
- **Missing one of these?** Skip that item; the others still apply.

## Weigh cost against time

- Use free or cheaper CI first when it's enough: parallel jobs on included runners, caching, running less.
- **Moving to paid capacity is the owner's decision.** Bring measured numbers: the time now, the expected time, and the cost. Don't turn it on yourself.
