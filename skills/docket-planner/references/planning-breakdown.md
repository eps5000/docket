# Breaking an epic into tickets

**Read when:** You break down an epic or shape an added or split ticket.
**Don't read when:** You only edit an already shaped ticket's checklist.

_Adapted from GitHub Spec Kit 1.4.1.dev0 (`templates/tasks-template.md`, `templates/commands/tasks.md`), MIT licence, copyright GitHub, Inc.; see `third-party-notices.md`. Changed for Docket: tickets instead of a task file._

The producer's epic run holds the planning pipeline; a planner child run writes approved design in spec.md and plan.md, then the ticket map and waves in unpinned workplan.md. Create implementation tickets only after the design plan. There is no `tasks.md`; a ticket's steps are its checklist. Create tickets in Planning, shaped, in this order.

1. **Gates.** During planning, research and verification use epic child runs, with findings on the epic. Owner judgment becomes a Design ticket with human review only for work after Ready; later tickets link with `satisfied_when: "verified"`. Agent-decidable choices go in the plan. No "approve the plan" or "reassess the checklist" tickets.
2. **Shared changes,** only when the work plan's file-ownership map has a row with two owners: one early **Implementation** ticket that lands only those seams, switched off and additive, for this epic only. Declare its parts with `new_parts` and paths. Slices link to it `satisfied_when: "merged"`. If it would exceed the size limit, split it by seam into first-wave tickets with disjoint files. Skip it when nothing overlaps.
3. **Vertical slices:** one user-visible outcome each, through every layer, owning its files.
   - About 1-2 hours of work and a PR of at most about 1,500 changed lines. Split a big story by sub-outcome, never by layer.
   - Set `estimate { build, review, land }` in hours on each Implementation or Bug ticket you create.
   - 2-6 acceptance lines, each finishable here, each ending with the IDs it covers, for example "(FR-011)". A scenario that needs several slices goes to the Release.
   - `set_checks` names the closing evidence. Human review only for what the owner does personally.
   - Same file as another slice? Declare different members of the part, or link the later slice `merged`, with the reason in the work plan.
   - `set_plan`: 3-8 coarse steps, tests first, no epic-wide numbers. Steps on different files may say so; the implementer may hand those to subagents. That never drives dispatch across tickets.
   - A shared-environment deploy others wait for is its own ticket with `rollout: true`. No polish ticket.
4. **Epic release:** put coverage first, then integrated journeys, whole-epic criteria, deploy and smoke on the epic. An active legacy Release ticket retains its own checklist. Declare owner review only for a reason in the producer's release reference. For a reviewed release, stage in the project's review environment named in its Workflow notes and submit the packet by moving to Review; mark checks that follow review `after_review`, and settle them and all work steps before Done.

**Calls.** For a large breakdown, script one `apply_batch` for `create_item { type, epic, status: "planning", title, outcome_md, acceptance, shared }`, then links with `satisfied_when` and plans, using `"$n"` for IDs created earlier in the batch. Make single calls for `declare_shared_changes`, `set_checks`, `declare_human_review` and `update_item { known_gaps }`; the batch cannot run those declarations, and `create_item.blocked_by` cannot set `satisfied_when`. Keep each known gap brief (at most 200 characters); put details in the ticket description. A later split uses `create_item { split_from: { id, expected_version, move, relation } }`.

**Check the graph:** `dependency_subgraph { id: <epic>, depth: 3 }` should show short, wide waves: shared changes and slices. The epic release follows them without manual links. Remove any link that isn't a real "can't start until".

**Hand back.** Update `workplan.md` with ticket IDs, task contracts, ownership and waves; add one note on the epic for open questions. Tell the producer it is ready for the readiness check. Do not edit approved spec.md or plan.md to repair a breakdown; for a real design change, use `reopen_approval: true` with a reason. Don't move tickets to Ready yourself.
