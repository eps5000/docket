## Scope

- Accept GitHub REST's exact `.github/workflows/ci.yml` workflow path only with the expected repository and canonical run URL.
- For a merged PR whose workflow run has no `pull_requests` links, require the exact PR head SHA on the run and a unique repository/branch/head association from GitHub's read-only commit-to-PR endpoint.
- Look back 24 hours beyond the normal change watermark for merged PR CI, reserve request budget for Actions reads, and rotate candidates across sync cycles. Combined/queue CI stays Unknown without verified membership.
- Reject a run with foreign nonempty PR links in the commit fallback; an unavailable commit association stays Unknown and advances the bounded cycle.

## Evidence

- Installed c7adadb currently returns `workflow_runs=[]` for DKT-41/#249; the Work card correctly keeps PR-head, Combined and Main run links Unknown.
- Read-only GitHub REST shows #249 PR-head run 46120160669 at exact head a10ac561d0b7ed734f544c2cd8d295fa01990bb1 and resulting-main run 46121565220 at merge 6a6086e96a6709fa955fabacd5d80cde24c56dd3. The PR run's `pull_requests` array is empty after merge; the commit-to-PR endpoint uniquely identifies #249.
- Local collector probes at 11:06Z and 11:20Z found both exact runs as passed and returned no combined run. Focused Docket Sync tests at head 6eb9d04: 43 passed, 5 pre-existing Windows skips. Server lint/typecheck passed. The new tests cover request reserve, candidate rotation, oversized and unavailable association, foreign links, and read-only route rejection.
- A concurrent full workspace test run hit timeouts in unrelated Windows install/drift/host-git integration tests and was stopped; hosted CI remains the source gate.

DKT-41 installed acceptance remains TODO until this exact change is independently reviewed, passes hosted CI and queue/resulting-main gates, is installed under a fresh host gate, and the card links are observed on the installed version.
