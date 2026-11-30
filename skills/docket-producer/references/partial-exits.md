# Resolving partial exits

**Read when:** The digest shows `finished partly`, or an implementer reports a partial exit.
**Don't read when:** No partial exit is waiting.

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
