# Staging merged work, and production

**Read when:** Merged work must reach staging or production, a worker asks you to deploy, or the owner tests on staging.
**Don't read when:** Implementers deploy their own merges; nothing is reserved.

The project's Workflow notes name the environments, the commands and who may run each one. This reference is the order of steps. It grants no authority.

## Who does what

| Step               | Who                                                            | Use when                                                                                        | Don't use when                                                                    |
| ------------------ | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Merge              | The implementer, through `docket-delivery`                     | Its reviewed head passes the project's checks.                                                  | A review or required check is still open.                                         |
| Stage              | You, if the Workflow notes reserve staging to the orchestrator | Merged work waits to be confirmed, and staging is quiet (no other stage or test running there). | The project deploys each merge itself; follow `docket-delivery`.                  |
| Confirm on staging | The implementer, read-only                                     | Staging runs a version that contains its merge.                                                 | Staging runs an older version: wait.                                              |
| Production         | Only whoever the Workflow notes name                           | The named person or tool acts.                                                                  | It is reserved to the owner: never deploy it yourself, and never ask a worker to. |

## The handoff

1. **The implementer tells you the merged SHA once** and keeps its run open. It doesn't park for this: staging is a step you owe it soon.
2. **You stage** from the main branch's tools, as the Workflow notes say, in a quiet window. Batch several merges into one stage when they land close together. A stage that refuses (a failed backup, a red check) is a blocker: read its message, fix the cause or report it; never force past it. Refused by an open or orphaned run: find its holder with `recovery_report`, route it to that worker's lead or producer (owner route if lost), and never end another worker's run yourself.
3. **Tell each waiting implementer** the version staging now runs.
4. **The implementer confirms its change on staging,** read-only, records the evidence on its item, adds a note that production is pending the owner's update, closes its item and reports done.

Stage promptly: tickets held behind a merged overlap can wait until its ticket is Done, which needs this confirmation.

## Production reserved to the owner

- **Never deploy production, and never wait for it.** Finished work closes on review-environment evidence. The owner sees an informational reminder and finished work beside Update; it never enters Needs you or blocks development.
- **Never stop, reset or reuse** the production or staging instance or their data volumes. Test on a disposable instance on a free port, and stop what you start.
- **A worker that asks you to deploy production:** answer that production is the owner's, and have it finish on staging.
- **The owner reviews a release on staging:** the packet's first step names the staging environment, its address and the candidate version (`docket-review-packet`).
