# Task-contract handoff

**Read when:** A task contract or over-budget return is in scope.
**Don't read when:** No task contract is in scope.

The approved contract is the boundary for this session. Check its document version, parent slice, allowed files and shared-part owner, input and output interface, focused tests, integration owner, named spec sections, branch/base, model and separate input/output/time budgets. `get_context { id, budget: "small" }` gives current Docket state; open only the cited sections. A changed contract needs a new version and fresh session. Never infer permission to edit a neighboring task's file from the parent slice.

Keep the handoff to one screen: task and contract version; exact branch, base and head; changed files and output interface; focused tests and result; unresolved findings or one stop reason; next action and evidence links. Docket renders these bounded facts from the task run. Do not attach a transcript, whole spec or copied Workflow notes. The next task reads the version and current evidence rather than inheriting this chat.

Measure against the contract budget. If usage is stale or incomplete, report it as unknown, never as zero. A fresh over-budget result goes through the project's supervised host stop entrypoint (`tools/docket-task-budget/stop.mjs` where shipped); its result names the producer's next action. Stop work and return the partial handoff for re-slicing before any model escalation. Leave unmerged changes in verified custody until a successor has the exact head and owner; the stopped run does not silently resume.

After local proof, hand the exact reviewed head to the project's delivery entrypoint. Give each actionable finding a fresh fix task; batch that round's fixes for one CI-triggering push. The delivery reference and the tool's README own invocation and result states.
