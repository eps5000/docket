# Readiness check and coverage check

**Read when:** You independently verify readiness or pre-Release coverage.
**Don't read when:** You wrote the tickets being checked, or are implementing.

_Adapted from GitHub Spec Kit 1.4.1.dev0 (`templates/commands/analyze.md`, `templates/commands/converge.md`), MIT licence, copyright GitHub, Inc.; see `third-party-notices.md`. Changed for Docket._

You are read-only. Change no ticket, document, check, link or status. Report to the producer in one note.

**Read:** `get_context` on the epic; approved `spec.md`, `plan.md` and prototypes, plus unpinned `workplan.md`; `search_items { epic }` and `get_item` for each ticket; `list_decisions`; the constitution; `dependency_subgraph { id: <epic>, depth: 3 }`; `list_shared_parts { project, full: true }` when checking paths or flags.

Use the approved design as the source of truth for every requirement, constraint and outcome. Check that tickets and the work plan cover it without adding an outcome outside it; report any extra outcome as new scope, not a breakdown correction. Work-plan edits and verifier-driven ticket corrections do not reopen design approval. During Build, apply the existing scope test.

For deterministic knock-ons, read the computed result on each ticket when available. Until then, read project rules in `get_context` and registered parts in `list_shared_parts`; confirm each changed file and agent-facing contract has a declaration (or explicitly none). A missing declaration is a breakdown fix and blocks Ready without new owner approval. Verify judgment the catalog cannot make: outcome, scope, evidence, size, human-review placement and ownership. Do not copy the rule table into the readiness note.

**Each ticket.**

- Outcome stated.
- 2-6 criteria, each finishable by this ticket.
- Closing evidence named in agent checks.
- A Bug has a `Regression test: <test path or name>` acceptance line and a matching agent check, or an owner-approved `no automated test: <reason>; process fix: <fix>` known gap.
- Human review only for what the owner does personally.
- Shared changes declared.
- Links real, with the right `satisfied_when`.
- No `blocks` link to a ticket in another epic. Link the epics instead, or move the tickets into the same epic; report an existing link as a blocking gap for each affected ticket.
- Planning outputs present for its type.
- Within about 1-2 hours or a 1,500-line PR.
- No open owner question.
- Known gaps listed.

An Exploration needs only its question, time box and the decision it feeds. The epic release needs journeys, deploy and smoke checks on the epic or active legacy Release ticket. Apply the producer's fixed review reasons: if one fits, require a declared owner item and staging in the project's review environment named in its Workflow notes before Review; checks that follow review are marked `after_review` and settle before Done. If none fits, require no owner item. Confirm owner outcome confirmation, one approved planning set and a current verifier pass before Docket moves the epic and Build tickets to Ready together.

**The epic,** in up to 20 findings, then an overflow count:

- A. **Duplication:** the same requirement in two places.
- B. **Ambiguity:** vague words or placeholders left.
- C. **Underspecification:** a story or acceptance line with nothing to check.
- D. **Constitution:** a conflict with a MUST, unless justified in the plan's complexity table.
- E. **Coverage:** every build `FR`/`SC` appears in some acceptance line, and every ticket traces to a story, requirement or seam.
- F. **Inconsistency:** terms or entities differ between approved design, work plan and tickets; ticket order in the work plan disagrees with dependency links.
- G. **File ownership:** no file is owned by two unordered tickets; seams sit in the shared-changes ticket, which holds nothing beyond this epic's needs.
- H. **Slicing:** no slice cut by layer, no gate hidden in a checklist, no approve-the-plan or polish ticket.
- I. **Graph:** no needless link, no long chain that a seam would break.
- J. **Scope:** every ticket and work-plan outcome is inside the approved design's boundary; an added outcome is new scope.
- K. **Epic release:** it covers the integrated journeys, on the epic or active legacy Release ticket.

**Severity and ownership.** The verifier reports; the planner who shaped the epic fixes planning gaps (missing evidence, ownership collision, coverage or unclear wording) using existing records. The producer takes unresolved decisions, contradictions between owner decisions and out-of-boundary scope to the owner; affected tickets stay in Planning while other work continues.

- **CRITICAL** blocks every Ready in the epic: a MUST violated; spec or plan missing where required; a build requirement with no ticket; a file owned by two unordered tickets; a ticket outside the boundary; review reason present with no declared item.
- **HIGH** blocks the tickets it names until fixed, or until it becomes an owner-approved known gap: an acceptance line not finishable here; an untestable criterion; missing closing evidence; an undeclared shared change. A computed missing knock-on is corrected as a breakdown fix.
- **MEDIUM** and **LOW** don't block Ready, but none is dropped: the planner fixes each, or records it as a known gap on the ticket with why it's acceptable or when it will be settled. A finding judged not real is recorded with the reason. The re-check confirms each was fixed or recorded.

**Report:** one `add_note { id: <epic>, readiness: "pass" | "gaps", tickets: [...] }` covering the ticket versions checked. First line: `Readiness check: pass` or `Readiness check: N blocking`, with the approved design, work-plan and ticket versions you read. Then one line per finding: ID, severity, ticket, problem, suggested fix. No files, no repeated receipts.

**Rule changes.** For each ticket that changes workflow rules or agent instructions, Docket's reply to your note lists what it changes and the owner rules that could cover it. A `pass` needs one line per listed ticket, or Docket refuses it: `Rule for <ticket>: <rule ID>` when an owner rule in force really covers the change, else `Rule for <ticket>: none needed, <why>`. If a rule is needed and none covers it, record `gaps`; the producer takes it to the owner.

After fixes, re-check only what changed. If the same finding fails a second re-check, the producer escalates the verifier's finding and planner's view to the owner instead of looping again. The producer readies only tickets with a pass on their current version, according to the Workflow notes' Ready authority switch.

**Coverage check before epic release** (all other tickets Done). For each requirement, story scenario and plan seam, check merged code and Done tickets' evidence. A claim is not evidence. Bound yourself to the files the plan names. File each unintended gap as a Bug in the epic labelled `coverage-gap`, naming the missed requirement, the ticket that should have covered it and why the readiness check missed it if that's clear (its mid-flight reason defaults to `planning_miss`). List deliberately deferred requirements as deferred, citing the owner-approved record. Note on the epic: `Coverage check: pass` or `Coverage check: N gaps (<IDs>)`. The producer triages them.
