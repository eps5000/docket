# Writing the epic spec

**Read when:** You start an epic or required ticket spec, or the owner changes its outcome.
**Don't read when:** You only add, split or reshape tickets in an epic with a spec.

_Adapted from GitHub Spec Kit 1.4.1.dev0 (`templates/spec-template.md`, `templates/commands/specify.md`), MIT licence, copyright GitHub, Inc.; see `third-party-notices.md`. Changed for Docket._

The outcome and boundary are the owner's: read them from the epic. If either is missing, your first clarify question asks for it. Don't invent one.

After the owner's Start planning request, the producer claims the epic and starts a planner child run. Put design in `spec.md` and `plan.md` on the epic; the ticket map later goes in unpinned `workplan.md`. Docket computes its four planning steps. Read existing planning documents with `get_item { id: <epic>, view: "summary", document_name: <name> }` (then `document_offset: <next_offset>` until done). Keep the epic checklist for delivery work. No ticket starts before the owner makes the epic Ready.

Write `put_document { item_id: <epic>, kind: "planning", name: "spec.md" }` with these sections, in order:

1. **Outcome and boundary.** Quote the epic's outcome; what is in, what is out.
2. **Owner expectations.** Must be true; must stay within; agents may choose; owner must settle (see the owner-expectations reference).
3. **Stories,** P1 first. For each: a plain-language journey, why it has that priority, an **independent test** (how it shows value on its own), and 1-4 Given/When/Then scenarios.
4. **Edge cases:** empty, denied, signed-out, failure, conflict, limits.
5. **Requirements** `FR-001`…: each one testable, saying what users or the system must do, never how.
6. **Success criteria** `SC-001`…: measurable and technology-free. Mark each **build** (a ticket must deliver it) or **after launch** (a metric no ticket can finish).
7. **Entities,** when data is involved: what each represents and how they relate, with no schema.
8. **Assumptions:** the defaults you chose where the goal was silent.
9. **Clarifications:** empty until the clarify step. If the owner is unavailable, add **Decision gaps**: each unresolved choice, its impact, options and your recommendation; keep affected work in Planning.

**Unclear points.** Choose an informed default and list it under Assumptions. Mark `[NEEDS CLARIFICATION: <question>]` only when the choice changes scope, security or UX, people could reasonably read it in different ways, and no default is reasonable. Use at most 3 markers, ranked scope, then security and privacy, then UX, then technical.

**Self-check before you hand on.** No languages, frameworks or APIs. Every requirement is testable. Every build criterion is measurable. Scenarios cover the main flows. Scope is bounded. Assumptions are listed. Fix what fails, up to 3 passes. Don't write a checklist file.

Then go to clarify if markers remain or the coverage scan finds a gap; otherwise go to plan.
