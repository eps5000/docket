# Writing the epic plan

**Read when:** The spec is clarified and you write or revise the epic plan.
**Don't read when:** You only shape an added or split ticket; update the work plan's map.

_Adapted from GitHub Spec Kit 1.4.1.dev0 (`templates/plan-template.md`, `templates/commands/plan.md`), MIT licence, copyright GitHub, Inc.; see `third-party-notices.md`. Changed for Docket._

Read the spec, the constitution, the Workflow notes, `list_decisions { in_scope_of: <epic> }`, `list_shared_parts` and the code you will change. Large shared-part lists give every key and live claim; use `full: true` when the plan needs paths or flags of idle parts. Write `put_document { item_id: <epic>, kind: "planning", name: "plan.md" }`:

1. **Summary:** the main requirement and the approach, in 2-3 sentences.
2. **Technical context:** stack, storage, testing, platform, constraints and scale. Measure current tool and skill budgets from the repo tests and skill files; don't copy an old estimate. Mark each unknown `NEEDS RESEARCH`.
3. **Constitution check,** a gate: for each principle that applies, pass or the exception. Re-check after section 5.
4. **Complexity:** for each exception, what is needed, why, and the simpler option rejected. Leave it empty if there is none.
5. **Research:** for each unknown, decision, rationale and alternatives. Research needed before Ready runs as a child of the producer's epic run; put findings on the epic. An Exploration ticket (question, time box, decision fed) or Design ticket for later work waits for the epic's Ready.
6. **Seams:** the tables, fields, endpoints, types and modules the approved outcome needs. Add, don't change. Keep durable cross-epic contracts in repo docs; the work plan assigns the ticket that lands them before behavior, with governing documents in the same PR.
7. **Design constraints:** name the shared interfaces, migrations and governing sections that implementation must preserve. Assign files and tickets in `workplan.md`, not in this approved document.
8. **Gates:** owner approval of the spec, plan and prototype as one versioned set after outcome confirmation; unknowns use child runs during planning. Re-approval is needed only for a design change: `put_document` on a pinned design version requires `reopen_approval: true` and a reason.
9. **Integrated journeys:** the end-to-end walkthroughs the epic release will check. Plan measured release checks as evidence, not pre-approved waivers; only later explicit owner Confirm on exact failed-check snapshots in a reviewed packet can settle those failures for engine Done.
10. **Work plan:** write a separate `put_document { item_id: <epic>, kind: "planning", name: "workplan.md" }` for the ticket map, waves, task contracts, file ownership and sequencing. It is never approval-pinned. Give each touched file or registered part one owning ticket; declare typed shared parts and paths, including agent files, tools, budgets and governing sections. Move a two-owner seam to a shared-changes ticket or link its tickets in order. Update this map after breakdown and verifier corrections without reopening approval.

Conventions every worker must share (units, API shapes, naming) go in `publish_decision`, scoped to the epic. Then read the breakdown reference.
