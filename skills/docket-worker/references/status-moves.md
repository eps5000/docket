# Status moves and their gates

**Read when:** You move an item with `set_status` other than closing as done, or a move is refused.
**Don't read when:** You close with `set_status { status: "done" }` after your checks pass, or hand off with `submit_packet`.

## Allowed moves

| From                  | To              | Notes                                                                                                     |
| --------------------- | --------------- | --------------------------------------------------------------------------------------------------------- |
| Inbox                 | Planning        |                                                                                                           |
| Planning              | Ready, and back | Only when the Workflow notes' Ready authority switch permits it, after a fresh independent readiness pass |
| Ready                 | In progress     | `claim_lead` does this for you                                                                            |
| In progress           | Ready           | Gives up the work: prefer `release_lead { reason, exit }`                                                 |
| In progress or Review | Done            | Not while a human review item is undecided, or items from a partial exit are left                         |
| Any open status       | Canceled        | `reason` required                                                                                         |
| Done                  | In progress     | Reopens it; `reason` required                                                                             |

Hand off for review with `submit_packet`, not `set_status`.

## What a move can be refused with

| Error            | Why                                                                                                             | What to do                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `not_declared`   | Moving to Ready before declaring shared changes, or closing with changed files in parts the item didn't declare | Declare with `declare_shared_changes` (see the shared-parts reference). On close, leave it: the owner decides. |
| `design_review`  | Starting or closing an item whose change to an approved design the owner hasn't approved                        | Take other work until they do.                                                                                 |
| `release_gates`  | Review or Done on a Release while another ticket, bug, gap, partial exit or checklist item remains open         | Read the named gates; work with the producer to finish, move or cancel each item deliberately.                 |
| `epic_not_ready` | Claiming an epic with tickets still in Inbox or Planning                                                        | Tell your producer; it lists them. Exploration may run while shaping continues.                                |
| `project_paused` | The owner paused the project                                                                                    | See the waiting reference.                                                                                     |

**Moving to Ready with open known gaps** doesn't fail: Docket asks the owner to approve Ready with them. Don't ask again with `ask_owner`.

Choose Ready only for a shaped, independently checked ticket under the Ready switch; don't use it to skip an unresolved question. Choose Review only through a packet for declared owner review; don't use it for an agent test or to bypass Release gates. Choose Done only when acceptance, checks, linked PR and any human review are settled; don't use it for a partial exit. Choose Canceled with a reason when work is deliberately dropped; don't use it to hide unfinished acceptance.

## Closing as done

Pass `changed_files` (every file changed: `git diff --name-only <main>...HEAD`) and `branch`. Closing ends your run and your leases. A Done item with acceptance items left is refused until they are moved to another ticket, or you report a partial exit (see the exit-reports reference).
