# docket-deliver

After main takes a branch's new migration number, run `node tools/docket-migrations/renumber.mjs` in that branch before delivery. Commit your work first; the command fetches and merges main, resolves migration collisions, and creates the merge commit when no other files conflict. If other files conflict, it stages the migration work, lists the files still to resolve, and leaves the merge open for `git commit`.

`docket-deliver.mjs` advances **one reviewed PR head** one step per invocation. It prints one JSON result: `done`, `waiting`, or `held`, with a reason, evidence, and next action. A caller may invoke it again with the same request after a `waiting` result. It has no internal polling and never cancels a GitHub run or deploys.

Run with Node 22 and the host's signed-in `gh` and `git` CLIs:

```text
node tools/docket-deliver/docket-deliver.mjs reviewed-round.json
```

Example Docket request (replace every identity with the reviewed values):

```json
{
  "repo": "eps5000/docket",
  "task": "DKT-284",
  "worktree": "C:/path/to/the/reviewed-worktree",
  "branch": "eps5000/dkt-284-deliver",
  "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "remoteBefore": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "pr": 123,
  "reviewRound": "review-1",
  "profile": {
    "kind": "mergify",
    "queueChecks": ["build", "e2e"],
    "mergeCheck": "full-suite"
  }
}
```

`remoteBefore` is the exact remote branch SHA observed before this round; omit it only for a new remote branch. A remote already at `head` causes no push. Before a push, the tool checks that the new head descends from `remoteBefore`, then uses an exact remote lease so a concurrent branch change holds. The Docket Mergify profile is checked against the reviewed worktree's `.mergify.yml`; altered or missing queue conditions hold. A missing required PR check holds; a pending check waits. A queue comment carries the round key, so a replay checks for it before writing. Before a batch is visible, the Mergify queue check distinguishes queued from dequeued. The batch read is bounded by a search for this PR number. Every required batch check from the merge profile must have a latest-run `SUCCESS` on the exact batch head. For a merged batch, the latest run is selected among runs completed before the batch merge time, so later skipped pull request runs cannot replace pre-merge proof. Missing or pending checks wait under the bounded workflow rule below; failed, canceled, skipped, neutral and unknown results hold. The tool requires the work PR merge SHA to equal the batch head or lie on its first-parent chain above the batch base on main. It identifies that base from the merged batch PR first parent and confirms the batch head is its second parent, then requires the same main ancestor/tree match. A commit from before the batch or outside that chain holds as uncertain merged identity; unknown or changed batch proof also holds.
Local identity holds are distinct: `changed_repo`, `changed_branch`, and `changed_head` show expected and observed values. `dirty_worktree` shows the total number of changed or untracked paths and up to ten names. Clean or remove those paths and invoke the **same request and review round** again. A dirty worktree does not imply that the reviewed HEAD changed.

Missing or pending batch checks wait for 30 minutes after the batch was first seen. If the exact-head GitHub workflow is still queued or running then, the tool keeps waiting; it never calls pending work a failure. At 120 minutes from first seeing that batch, it holds as `batch_workflow_stuck`, with the workflow URL and up to ten unfinished job names plus their total count. Inspect the stuck run before retrying. If the workflow has ended and checks are still incomplete after 30 minutes, it holds as `batch_checks_incomplete` with the observed check evidence. A later merged batch may still prove delivery.

A closed or dequeued batch holds with its batch identity and failed or missing checks when available. Inspect the failure. If it is unrelated to the unchanged reviewed head, add a new `queueRecovery` name to the same request and invoke it again. The first hold must already have been observed; the tool then makes at most one queue request for that recovery name, preserving the reviewed head and round. Another failed batch needs another inspection and a new name. An attributable failure needs a fix and new review. A retry never counts as merged proof: the new batch must pass its own exact-head full suite.

If Mergify closes a batch and rebuilds it, the same review round follows the newer batch only when the prior batch is visibly closed, the reviewed PR head is unchanged, and the PR remains queued (or the newer batch has merged). The newer batch gets its own check and timeout window. A changed PR head holds earlier as `pr_identity_changed`; an unproven replacement holds as `changed_batch_head`. A PR merged outside the round's queue ledger can complete without a new queue comment only when the exact reviewed head, merged batch checks, PR merge identity and resulting main tree all prove the merge; missing batch proof holds as `untracked_merge`.

For a project without a queue, use a `direct` profile with `method` (`merge`, `squash`, or `rebase`), `requiredChecks`, exact `baseSha`, and `combinedTree` (the reviewed branch tree after current main is integrated). The tool checks that the branch descends from `baseSha`, that the branch tree is `combinedTree`, and that live main is still `baseSha` before requesting a merge. It then checks the resulting merge commit's tree on main. The caller must obtain these values from that project's Workflow and repository CI configuration. A main change before merge holds; a race that changes the resulting tree holds after merge and needs human investigation.

The round ledger is stored under `%LOCALAPPDATA%/docket-deliver` (or `$HOME/docket-deliver`) by a hash of repo, task, PR and review round. It is an action journal, not a Docket status record. A lock prevents concurrent invocations. Keep the ledger until the round is settled. A changed head or profile under the same round holds. A failed or uncertain push permits one additional attempt only with a named `recovery` value in the same request; record the reason in Docket. Start a new review round for a reviewed fix head. A `held` result needs investigation and is never a guessed success.

Fake-port state-machine checks make no live GitHub call:

```text
node --test tools/docket-deliver/docket-deliver.test.mjs
```

The executable reports delivery evidence only. The implementer links the PR and records checks/Done in Docket under its normal workflow. The producer handles the wave deploy.
