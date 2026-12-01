# Read-only verification

**Read when:** You prepare Ready, claim an epic, decide a soft dependency, check high-risk code, or prepare the Release.
**Don't read when:** No readiness, epic-start, soft-dependency, high-risk or integrated verification is due.

Start a separate verifier who did not write the ticket or plan the epic. Give it the ticket, exact document versions or code SHA, the acceptance criteria and the question to check. It reads Docket, the repo and evidence; it does not implement or investigate for the producer.

## Readiness

Before each ticket reaches Ready, have the verifier check the current outcome, finishable acceptance, closing evidence, agent checks, owner-only human review, known gaps, shared changes, real links, planning outputs, size and open questions. For an Exploration, check its question, time box and decision fed. The verifier records one `add_note { readiness: "pass" | "gaps" }` on the ticket, naming gaps briefly. The creator never supplies its own pass. The Workflow notes' Ready authority switch determines who may move it after a fresh pass.

Before the Release, run a separate read-only coverage and integrated-readiness check against the current epic and Release. Report gaps to the producer, who triages them; this check does not perform the owner's accept-or-defer decision.

## Epic start and soft dependencies

Only the owner moves an Epic to Ready, regardless of the Workflow Ready switch; producer authority applies to checked tickets. For now, only Design and Exploration tickets may start while their epic is neither Ready nor In progress. Implementation, Bug and Release tickets wait.

The epic has one Release, shaped during planning. Before claiming the epic, `search_items { project, epic }`: every ticket, Release included, must be at least Ready; canceled tickets do not count. A failed claim lists `epic_not_ready` items. An Exploration may run while shaping and needs no shared-change declaration. Resolve an Inbox or Planning ticket as follows:

| Choice                | Use when                                                                                                                      | Don't use when                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Shape and Ready       | It belongs here; a planner makes acceptance finishable, a separate verifier passes it, and the Ready switch permits the move. | Its outcome is outside this epic or a question blocks Ready. |
| Name a known gap      | An approved, specific gap remains; record `update_item { known_gaps: [{ gap }] }` and let Docket ask the owner on Ready.      | The gap can be fixed here or lacks owner approval.           |
| Move to another epic  | Its outcome belongs to a named other epic; use `update_item { epic }`.                                                        | This epic's acceptance needs it.                             |
| Remove from this epic | It is outside this epic's outcome; use `update_item { epic: null }` with a reason.                                            | It is unfinished work the Release needs.                     |

A running epic shown as `started unshaped` still needs its tickets resolved. Every open bug holds the Release. With a real bug in this epic, shape and Ready it; don't use that route for inconclusive evidence or a bug owned elsewhere. Move it to a named follow-up epic when current acceptance can still pass; don't move a Release blocker out just to close. Cancel only when evidence and authority support it, never because reproduction is unfinished. The Release's `release_gates` names any remaining hold.

For a soft dependency, read the related item's current state and record one outcome in an `add_note`:

| Outcome         | Use when                                                                                    | Don't use when                                       |
| --------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Proceed         | Related work changes neither acceptance nor implementation.                                 | It changes approach, scope or ability to finish.     |
| Adjust          | This ticket still owns its criteria, but its approach must account for the relation.        | A criterion needs another owner.                     |
| Split           | Only some criteria need separate ownership or a later dependency; move them with the split. | The whole ticket is blocked or nothing needs moving. |
| Upgrade to hard | Current acceptance cannot pass until the other work lands; add a `blocks` link.             | It only affects an implementation choice.            |

## High-risk code

For privacy, security, data loss, migrations or infrastructure, ask a verifier to review the exact pushed head and relevant checks. It reports findings to the implementer, who owns fixes and evidence. For integrated Release checks or readiness, it reports to the producer. A later commit needs a fresh check of the changed surface; a prior SHA does not prove the new head.

## Boundaries

The verifier changes no code, claim, status, check or label, and does not approve human review. It may file a distinct Inbox Bug with evidence, rather than silently folding a separate defect into the ticket under review. The implementer or producer decides and records the resulting work; the verifier's report is evidence, not a release gate bypass.
