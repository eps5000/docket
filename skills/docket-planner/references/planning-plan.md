# Writing the epic plan

**Read when:** The spec is clarified and you write or revise the epic plan.
**Don't read when:** You only shape an added or split ticket; update the plan's map.

_Adapted from GitHub Spec Kit 1.4.1.dev0 (`templates/plan-template.md`, `templates/commands/plan.md`), MIT licence, copyright GitHub, Inc.; see `third-party-notices.md`. Changed for Docket._

Read the spec, the constitution, the Workflow notes, `list_decisions { in_scope_of: <epic> }`, `list_shared_parts` and the code you will change. Write `put_document { item_id: <epic>, kind: "planning", name: "plan.md" }`:

1. **Summary:** the main requirement and the approach, in 2-3 sentences.
2. **Technical context:** stack, storage, testing, platform, constraints and scale. Measure current tool and skill budgets from the repo tests and skill files; don't copy an old estimate. Mark each unknown `NEEDS RESEARCH`.
3. **Constitution check,** a gate: for each principle that applies, pass or the exception. Re-check after section 5.
4. **Complexity:** for each exception, what is needed, why, and the simpler option rejected. Leave it empty if there is none.
5. **Research:** for each unknown, decision, rationale and alternatives. Research needed before Ready runs as a child of the producer's epic run; put findings on the epic. An Exploration ticket (question, time box, decision fed) or Design ticket for later work waits for the epic's Ready.
6. **Seams:** the tables, fields, endpoints, types and modules this epic adds. Only what its tickets need now; add, don't change. A durable cross-epic contract goes to repo docs through the shared-changes ticket. For a multi-slice epic, put each slice's shared contracts in its contract ticket before behaviour; its governing documents change in that same PR.
7. **File-ownership map:** one row per file or registered part to be touched, and the one ticket that owns it. Key a file part by its path (`file:<path>`); check other declarations for a path overlap under a different key. A row with two owners is a seam. Move it to the shared-changes ticket, or link the two tickets in order and give a one-line reason.
8. **Gates:** owner approval of the spec, plan and prototype as one versioned set after outcome confirmation; unknowns use child runs during planning. Re-approval is needed if that set changes during breakdown or verify.
9. **Integrated journeys:** the end-to-end walkthroughs the epic release will check.
10. **Knock-on changes:** what this epic makes stale outside its own code: agent files (skills, references, the AGENTS.md block, templates, onboarding guide), Workflow notes, the constitution, repo specs and docs, MCP tool descriptions and budgets, existing data and migrations, test fixtures and snapshots, CI and deploy, and projects that pull Docket updates. Name each one, or write `none` with the reason. The breakdown gives each one an owning ticket.
11. **Breakdown table:** ticket, type, outcome, files owned, real blockers (with `satisfied_when`), size estimate and the requirement IDs it covers.

Conventions every worker must share (units, API shapes, naming) go in `publish_decision`, scoped to the epic. Then read the breakdown reference.
