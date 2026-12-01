# Acceptance, known gaps and exit reports

**Read when:** An acceptance item needs something outside this ticket, your context shows `known gaps`, `finished partly:` or `release held:`, or you leave with work undone.
**Don't read when:** Every acceptance item is this ticket's own and you finish it all.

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

Push, `report_commit`, release your resources, then `release_lead { reason, exit }`. The item goes back to Ready with your plan and notes kept. Under a producer it waits for the next worker unless you pass `release_story: true`.
