# Acceptance, task handoff and exit reports

**Read when:** A task contract is in scope, an acceptance item needs another owner, context shows gaps or partial work, or you leave with work undone.
**Don't read when:** No task contract, gap or partial exit is in scope.

## Versioned task contract

The agent-owned contract in `workplan.md` bounds the fresh session and cites the approved design. Check its document version, parent slice, allowed files and shared-part owner, input and output interface, focused tests, integration owner, named spec sections, branch/base, model and separate input/output/time budgets. `get_context { id, budget: "small" }` gives current Docket state; open only cited sections. A changed contract needs a new version and fresh session. Do not edit a neighboring task's file merely because it shares the parent slice.

Keep the handoff to one screen: contract version; exact branch, base and head; changed files and output interface; focused tests and result; unresolved findings or one stop reason; next action and evidence links. Docket renders these bounded facts. Do not attach a transcript, whole spec or copied Workflow notes.

Measure against the contract budget. Stale or incomplete usage is unknown, never zero. A fresh over-budget result goes through the supervised host stop entrypoint (`tools/docket-task-budget/stop.mjs` where shipped). Stop work and return the partial handoff for re-slicing before model escalation. Leave unmerged changes in verified custody until a successor has the exact head and owner; the stopped run does not silently resume.

After local proof, hand the reviewed head to the project's delivery entrypoint. Give each actionable finding a fresh fix task; batch that round's fixes for one CI-triggering push. The delivery tool's README owns invocation and result states.

## Before you start

**Check each acceptance item.** Can this ticket alone do it? One that needs something outside it (another ticket's deploy, a flag, a cutover, an environment), perhaps a leftover from older work, gets clarified first:

- ask your producer;
- propose it as a known gap;
- or move it to the ticket that can do it (`update_item { move_acceptance: { lines, to } }`, or `create_item` with `split_from`).

**`finished partly:`** in your context lists what the last lead left. Settle those too.

**Known gaps to shape** in your context: settle each and record how with `update_item { known_gaps: [{ gap, settled }] }`, the same gaps in order.

**`release held:`** means you hold the epic's Release. Review and Done are refused (`release_gates`) until every other ticket, bug, known gap and partial exit is settled and the Release checklist is done. Ask the producer before moving or canceling work.

## On every exit

Report how you finished on `finish_run`, `release_lead`, or `park_run` when your session ends:

| Outcome    | Use when                                                                                             | Don't use when                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `complete` | Every acceptance item is finished with evidence and no partial exit remains.                         | Any item is deferred, blocked or unproved.                             |
| `partial`  | Work is left; list each item with why and what finishes it in `left: [{ text, why, needs, item? }]`. | All acceptance is complete, or a Ready criterion was silently removed. |

Your producer hears about a partial exit and resolves each item. Closing as Done is a complete exit: with items left, move them to the ticket that will do them (`move_acceptance` or a split), or report a partial exit. Never delete an acceptance line set at Ready (`acceptance_protected`).

Never remove a human-review item set at Ready. If its step can be done by an agent, propose `move_to_check` with the replacement agent check; the owner decides. A declared Release accept-or-defer item remains owner review.

## Stopping before the work is done

Push, `report_commit`, release your resources, then `release_lead { reason, exit }`. A task-contract budget stop follows the supervised custody path above. The item goes back to Ready with your plan and notes kept. Under a producer it waits for the next worker unless you pass `release_story: true`.
