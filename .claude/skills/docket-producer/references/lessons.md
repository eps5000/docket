# Mid-flight reasons and epic lessons

**Read when:** A QA handoff, mid-flight ticket or epic close needs triage or postmortem.
**Don't read when:** No new work joined and the epic is not closing.

## Triage before classification

New tickets in a running epic land in Inbox. For a bug handoff, check for an existing ticket, then create one Inbox Bug with the reported symptom and source if needed. Assign a separate investigator through a child run under the Epic lead or the project's approved QA run. The producer routes and decides; it does not gather red evidence. The investigator records exact build/SHA, environment, expected and actual behavior, repro or failing test, evidence and recommended route on the Bug. A failed or unsafe reproduction is an explicit result. It fixes nothing, readies nothing, releases its resources and reports back.

| Bug route      | Use when                                                                                                      | Don't use when                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Ready here     | A real defect affects this epic's outcome; write it up and dispatch an implementer. Bugs skip the scope test. | Evidence is inconclusive or it belongs elsewhere. |
| Move elsewhere | A named other epic or test-reliability owner owns it; record why.                                             | This Release still needs the fix.                 |
| Keep Inbox     | A bounded reproduction or owner decision remains.                                                             | Evidence already supports a route.                |
| Cancel         | A reasonable attempt shows no defect and existing authority permits close; record why.                        | Investigation is merely incomplete.               |

An incomplete investigation holds only that Bug. For non-bug work during Build, use `verifier.md`: the verifier applies the scope test and asks the owner only if the approved design's letter or spirit fails. An owner add, defer or drop decision never blocks unrelated Build work.

Before moving a Bug to Ready here, name the same `Regression test: <test path or name>` in its acceptance criteria and agent checks. If automation is impossible, record `no automated test: <reason>; process fix: <fix>` as a known gap and obtain the owner's approval. Done requires distinct RED and GREEN commit evidence on the passing check, or that approved gap.

At triage, set `update_item { midflight_reason, midflight_note }` on every ticket added after the epic started. The note names the evidence for the reason. A missing reason holds the Release. When two reasons fit, take the first supported test: owner added scope; earlier record named the gap; an outside cause arrived after planning; the plan was right and this epic's build was wrong; otherwise planning missed it. Unclear evidence fails its test, so uncertainty ends at `planning_miss`.

| Reason          | Use when                                                                                                               | Don't use when                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `new_scope`     | The owner added an outcome outside the agreed boundary; cite the decision, answer or owner-created ticket.             | An agent suggested it, or existing acceptance already needs it.   |
| `known_gap`     | An earlier owner-approved gap, deferred decision, planned split or later-ticket record names it; cite that record.     | No earlier record exists, or the ticket goes beyond it.           |
| `external`      | A dependency, environment, service, other epic or outside decision changed after planning; name what changed and when. | The fact was findable at planning, or this epic's code caused it. |
| `defect`        | This epic's code fails correct acceptance criteria.                                                                    | Criteria were missing or wrong, or another epic caused the bug.   |
| `planning_miss` | Planning should have found the requirement, seam, split, dependency or coverage gap.                                   | Evidence supports one of the earlier tests.                       |

After Done, read the project's recent completed epic postmortems and this epic's mid-flight summary. Docket counts workplan.md revisions, ticket additions/splits/rescoping after verifier gaps before Ready, and mid-flight additions as planning signals. Record `update_item { id: <epic>, postmortem: { lessons, answers } }`, even when both lists are empty. Answer every `planning_miss` with a lesson or a one-sentence reason. Consolidate a repeated lesson with its earlier epic in evidence. Record up to five lessons, each with text, evidence, earliest `cause_step`, up to three supported tags, route and a proposal for a project rule change. The postmortem blocks nothing.

Pick the earliest step that could reasonably have caught the problem, rather than where it surfaced:

| Cause step        | Use when                                                                 | Don't use when                                    |
| ----------------- | ------------------------------------------------------------------------ | ------------------------------------------------- |
| `spec`            | Required outcome or state was absent or wrong in the spec.               | The spec was right and an ambiguity went unasked. |
| `clarify`         | A clarify question was missed or answered by assumption.                 | The owner later changed a clear answer.           |
| `plan`            | The plan missed a seam, contract, data change, dependency or owned file. | The plan had it but ticket breakdown was wrong.   |
| `breakdown`       | Ticket size, slice, file ownership or links were wrong.                  | The underlying plan lacked the item.              |
| `readiness_check` | The gap was visible at Ready and the check passed it.                    | The records never showed it.                      |
| `implementation`  | Correct criteria were implemented incorrectly.                           | The criteria were unclear or wrong.               |
| `review`          | Review passed code that failed its criteria.                             | The criteria omitted the issue.                   |
| `release`         | Integration, deploy or integrated journey checks missed it.              | A ticket's own check should have caught it.       |
| `coordination`    | Dispatch, waits, handoffs or shared resources caused it.                 | The ownership map caused the collision.           |
| `other`           | None of these fits; explain why in the lesson text.                      | A named step fits or it is used as a shortcut.    |

Tags must be visible in the lesson text; three is a maximum, not a target:

| Tag            | Use when                                                            | Don't use when                               |
| -------------- | ------------------------------------------------------------------- | -------------------------------------------- |
| `scope`        | Outcome or boundary was wrong.                                      | Only ticket sizing or seams were wrong.      |
| `seams`        | Shared files, contracts, tables or parts lacked ownership or order. | Work was merely larger than expected.        |
| `sizing`       | A ticket was too large, small or needed a split.                    | A correctly sized ticket collided at a seam. |
| `dependencies` | Ordering between work or systems was missing or wrong.              | The issue was a person or owner wait.        |
| `evidence`     | Proof was missing, unclear, misplaced or excessive.                 | The work itself was wrong.                   |
| `parking`      | A wait, park or lost claim cost time.                               | A missing dependency link caused the wait.   |
| `roles`        | The wrong role performed or checked the work.                       | The role was right but tooling failed.       |
| `tooling`      | Docket, CI or project scripts misbehaved or lacked capability.      | A host, network or outside service failed.   |
| `environment`  | Host, network, deploy target or outside service changed or failed.  | A project-owned tool misbehaved.             |

| Route     | Use when                                                                                                                                              | Don't use when                                                      |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `note`    | The lesson is worth retaining with no project rule change.                                                                                            | It should change how this project works.                            |
| `project` | The lesson changes this project's Workflow notes, skill override, agent block or constitution. Make a proposal or amendment ticket and record its ID. | No rule changes, or the proposed change belongs to another project. |

For a rule proposal, use `get_agent_files` and `propose_agent_file_change`; the owner approves it. A constitution change becomes a Planning ticket and PR under that project's governance. Never edit installed instructions from a lesson or send a project's lesson to base Docket automatically.
