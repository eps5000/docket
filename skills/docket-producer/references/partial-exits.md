# Task policy and partial exits

**Read when:** The digest shows `finished partly`, an implementer reports a partial exit, or an approved epic uses task contracts.
**Don't read when:** No partial exit or task-contract policy is in scope.

## Approved task-contract policy

Use `workplan.md`'s task boundaries and contract versions, checked against the approved design. Before dispatch, resolve the current base and exact contract document version. Each contract names its parent slice, outcome, allowed files and interface, focused and integration proof, cited spec sections, model, budget and stop action. Start one fresh build session per task; a short brief points at Docket and the contract. Do not copy whole specs or a previous chat. Record starting prompt components separately so the tool catalog remains visible.

When a measured budget stop returns a partial handoff, inspect recorded counters, coverage, custody and unfinished acceptance. Re-slice the outstanding outcome into a new contract and fresh session before considering a different model. The host stop tool owns stop conditions; held or unknown is not a completed stop. Keep unmerged work in custody until the successor has an exact head and owner.

Review the integrated slice once with an independent read-only verifier at the approved risk depth. Record boundary and handoff defects with severity and attribution or unknown attribution. Give each actionable finding a fresh fix task with focused proof; batch that round's fixes before delivery. A material new risk can require focused rechecking of the changed surface, without an unbounded second general review.

For a paired pilot, freeze the same acceptance, fixtures and starting commit for both arms. Blind quality and required journeys decide first; compare elapsed time and coverage-aware usage only after a quality pass. Only the winner enters delivery. Record the reason and unobserved results honestly. The approved dispatch brief stays effective during Build; queue any installed-skill proposal with final owner review, with no interim owner approval step.

A partial exit lists what's left, why this ticket couldn't do it, and what would finish each item. It stays in `finished partly` in every digest until someone acts, and your orchestrator may also pass it on to you.

Resolve each item:

| Route            | Use when                                                                                                                                            | Don't use when                                                         |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Move or link     | Another ticket can own the criterion; use `update_item { id, move_acceptance: { lines, to } }`, a split, or `link_items` for the completing ticket. | No ticket actually accepts the work.                                   |
| Rollout          | A shared-environment deploy, cutover or flag change needs its own Implementation ticket marked `rollout: true`; link dependents.                    | It is this ticket's ordinary local verification.                       |
| Continue here    | The same ticket can finish with another implementer.                                                                                                | The criterion belongs to a different outcome.                          |
| Ask owner        | Only the owner can settle the remaining choice; use `ask_owner`.                                                                                    | Existing authority or a named ticket already settles it.               |
| No longer needed | The record shows why it is obsolete; add a note and ask the owner about a Ready-snapshot line.                                                      | It is merely inconvenient or unproved. Never delete a Ready criterion. |

Any of these clears it from the digest. An agent can't close the ticket as Done until then, and you can't close the epic with one unresolved.
