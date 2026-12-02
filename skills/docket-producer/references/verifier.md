# Read-only verification

**Read when:** You prepare Ready, claim an epic, decide a soft dependency, check high-risk code, or prepare the Release.
**Don't read when:** No readiness, epic-start, soft-dependency, high-risk or integrated verification is due.

Start a separate verifier who did not write the ticket or plan the epic. Give it the ticket, exact document versions or code SHA, the acceptance criteria and the question to check. It reads Docket, the repo and evidence; it does not implement or investigate for the producer.

## Readiness

Before each ticket reaches Ready, have the verifier check the current outcome, finishable acceptance, closing evidence, agent checks, owner-only human review, known gaps, shared changes, real links, planning outputs, size and open questions. For an Exploration, check its question, time box and decision fed. The verifier records one `add_note { readiness: "pass" | "gaps" }` on the ticket, naming gaps briefly. The creator never supplies its own pass. The Workflow notes' Ready authority switch determines who may move it after a fresh pass.

Before epic release, run a separate read-only coverage and integrated-readiness check against the current epic and its release path. Report gaps to the producer; this check does not perform owner review.

## Epic start and soft dependencies

Only the owner moves an Epic to Ready, regardless of the Workflow Ready switch; producer authority applies to checked tickets. No ticket of any type starts while its epic is Inbox or Planning. The owner selects Start planning; a producer claims the epic and hosts planner and verifier child runs there.

Before the first ticket starts, `search_items { project, epic }`: every ticket must be at least Ready; canceled tickets do not count. The producer may claim a Planning epic to plan it. An explicit epic start with unshaped tickets lists `epic_not_ready` items; a ticket claim under a Planning epic gets the same code. Research before Ready uses an epic child run. Resolve an Inbox or Planning ticket as follows:

| Choice                | Use when                                                                                                                      | Don't use when                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Shape and Ready       | It belongs here; a planner makes acceptance finishable, a separate verifier passes it, and the Ready switch permits the move. | Its outcome is outside this epic or a question blocks Ready. |
| Name a known gap      | An approved, specific gap remains; record `update_item { known_gaps: [{ gap }] }` and let Docket ask the owner on Ready.      | The gap can be fixed here or lacks owner approval.           |
| Move to another epic  | Its outcome belongs to a named other epic; use `update_item { epic }`.                                                        | This epic's acceptance needs it.                             |
| Remove from this epic | It is outside this epic's outcome; use `update_item { epic: null }` with a reason.                                            | It is unfinished work the Release needs.                     |

A running epic shown as `started unshaped` still needs its tickets resolved. Every open bug holds epic release. With a real bug in this epic, shape and Ready it; don't use that route for inconclusive evidence or a bug owned elsewhere. Move it to a named follow-up epic when current acceptance can still pass; don't move a release blocker out just to close. Cancel only when evidence and authority support it, never because reproduction is unfinished. `release_gates` names any remaining hold.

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
