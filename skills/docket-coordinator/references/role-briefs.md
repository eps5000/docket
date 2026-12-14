# Briefs for each role

**Read when:** You brief a producer, planner, takeover, verifier, reviewer or investigator, or a bug's implementer.
**Don't read when:** You brief an ordinary implementer (§3).

For Docket-started projects, use Docket's stored role brief and skip this Orca briefing page.

Every brief is stored unchanged and re-sent after a crash. It names the environment and the role; Docket holds the item. Never copy the description, acceptance or Workflow notes into it: copies go stale. Each brief names:

- **the item and role,** and the label to claim with;
- **the workspace:** worktree, branch, base;
- **who it reports to:** you, and for a reviewer also the implementer's dispatch;
- **how it finishes:** the record it leaves in Docket, then its final report to you.

## By role

| Role                | The brief also names                                                                                                                           | Use when                                                                                                                             | Don't use when                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Producer            | The epic, planning-only or build, and that it doesn't implement (`docket-producer`).                                                           | An epic has Start planning, or a Ready epic needs driving.                                                                           | A single standalone ticket: start an implementer.                     |
| Planner             | The tickets to shape and the planning documents to read (`docket-planner`).                                                                    | The digest lists Needs shaping tickets the producer hands off.                                                                       | The ticket is shaped and only needs readiness.                        |
| Implementer, bug    | The `Regression test:` check, passed as `RED <sha>; GREEN <sha>`.                                                                              | The item is a Bug.                                                                                                                   | Any other type.                                                       |
| Takeover            | The released lead, the existing branch to check out (not a new one), and the evidence so far in Docket.                                        | A lead was released (owner route or takeover) and work remains.                                                                      | The old run is parked and its process is alive: send it work instead. |
| Readiness verifier  | Read-only; the item or epic; that it records one readiness note (pass, or gaps as numbered findings) and finishes its run in the same session. | Before Ready, or before an epic's release.                                                                                           | The creator would check its own work.                                 |
| Exact-head reviewer | Read-only; the PR and its **exact head SHA**; the diff against the base at that SHA; the risks to check; the verdict wording.                  | High-risk code (privacy, security, data loss, migrations, infrastructure, engine or broad UI), or the Workflow notes require review. | Routine work where tests and CI are the proportionate evidence.       |
| Investigator        | Read-only; reproduce, collect red evidence, recommend triage; never fix, ready or close.                                                       | A bug report needs reproducing before a producer can write it up.                                                                    | The bug is reproduced and shaped: start an implementer.               |

## Verdicts

- **Readiness:** a note on the item: "readiness: pass" or "readiness: gaps" with numbered findings.
- **Head review:** "Head review `<sha>`: PASS" or "CHANGES NEEDED" with numbered findings (`file:line`, the fix), as a note on the item, and sent to the implementer and to you.
- **A new commit after a verdict** needs a fresh check of what changed. A verdict on an earlier SHA proves nothing about the new head.
- Verifiers and reviewers change no code, claim, status, check or label. They may file a separate Inbox bug with evidence.

## End of dispatch

When a worker reports done, read its item in Docket: status, checks, partial exit. Then release that worker's dispatch and resources in your orchestrator, unless it still owes a step (for example, a confirmation after staging). A finished dispatch left open holds a worktree and memory.
