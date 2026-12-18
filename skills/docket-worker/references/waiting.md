# Waiting and parking

**Read when:** You park, wait on another item, a person or the coordinator, were parked by your coordinator, or hit `project_paused`.
**Don't read when:** You can keep working, including while CI or tests run.

## When to park

**Park only when the work itself stops:** waiting on another item, the coordinator or a person. Running CI or tests, or reviewing their results, is still work in progress: stay live and log a short note ("PR checks running") instead of parking.

| Waiting for   | Use when                                                                                  | Don't use when                                            | Call                                                      |
| ------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------- |
| Items         | Named Docket items must settle before this work can continue.                             | A person or external event owes the next step.            | `park_run { reason, waiting_on: { items: [...] } }`       |
| Coordinator   | Your coordinator must assign or relay a next step.                                        | A ticket or owner decision is the actual blocker.         | `park_run { reason, waiting_on: { orchestrator: true } }` |
| Owner         | A genuine owner decision is needed under the project's delegated bounds.                  | Existing decisions settle it or independent work remains. | `ask_owner` first; then park only the dependent work.     |
| External wake | A named outside actor or event must occur, with a deadline and source item if applicable. | A Docket item or owner question can represent the wait.   | `park_run { reason, waiting_on: { wake: ... } }`          |

**Say what you wait on and who owes it:** "waiting for the schema ticket's merge, owed by its implementer", not "waiting". Ending your session too? Add `exit` (see the exit-reports reference).

An owner question names its reach and whether it can wait (`can_wait` on `ask_owner`). A question tied to a later ticket holds that ticket when it is next; it does not stop independent work now. `docket-wait --decision <item-id> --run <run-id>` (or `DOCKET_RUN_ID`) ends when an answer that run may read is ready, even if another agent still has a needed question on the item. Without a run, it keeps the item-wide fallback: all needed answers must be ready, or the owner must send saved answers now. Read the item to receive every ready answer; an unread answer is not a reason to ask it again.

## While parked

- A parked run keeps its claim and workspace, and its worktree is protected from pruning. Docket flags it `resume_ready` when what it waits on clears.
- **Read the wait card.** `park_run` returns what you're waiting for, who has the next step, and how you resume. An owner's production Update is never a wait condition for work.
- `heartbeat` or any other write with your `run_id` un-parks you; reads don't.

## Parked by your coordinator

"Parked by X until T" works the same way. When that time ends you have a short lease, so make a write to carry on. To wait longer on your own terms, call `park_run`, which replaces their time limit.

## Waiting without spending tokens

After `park_run`, end your turn if something will wake you. If you must stay running, block on the installed script next to `docket-check`:

```bash
bash .claude/docket-wait.sh --item <id> --cursor <cursor> --run <run_id> --timeout 540
```

`docket-wait.ps1` on Windows without bash. Pass your run ID as `--run` (or `DOCKET_RUN_ID`): the installed `docket-mcp.cjs` bridge then rebinds after a server restart before the wait returns. The bridge stores each run's rotating credential under `~/.docket/run-resume/<server-hash>/<run-id>.json`, with a private directory and file mode on POSIX; keep that file out of the repository and agent messages. The bridge reads the credential from private MCP result metadata, and calls `recover_run_session` automatically after a lost session. Runs begun before this installation have no credential and retain the prior-session recovery path. Keep your shell tool's timeout above `--timeout`. Exit 0 means something changed, 2 means it timed out. **Never wait in a `sleep` loop.**

For an owner packet or question, run `docket-wait --decision <item-id> --run <run_id> --timeout <seconds>`; it pins that request across reconnects and exits 0 when your answer is ready or the owner starts a discussion with you. After it changes, read the item with your run ID. On timeout, run another bounded wait while the dependency remains; do not ask the coordinator to relay it. Confirm a merged change on the project's review environment when its Workflow requires it, then close without waiting for production.

## A paused project

`project_paused` means the owner paused this project. Don't retry: take other work, or stop and say so. If you're already running, save your work and `park_run` at the next safe point. While it's paused, a parked run's writes are recorded and it stays parked. Only the owner lifts it.
