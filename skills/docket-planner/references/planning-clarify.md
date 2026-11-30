# Clarifying the spec with the owner

**Read when:** Spec markers remain, or a material gap would change the plan.
**Don't read when:** Owner expectations settle the gaps, or it is a build choice.

_Adapted from GitHub Spec Kit 1.4.1.dev0 (`templates/commands/clarify.md`), MIT licence, copyright GitHub, Inc.; see `third-party-notices.md`. Changed for Docket._

**Scan** the spec and mark each area clear, partial or missing: scope and roles; data, identity and lifecycle; journeys and empty, error and loading states; performance, reliability, observability, security, privacy and compliance; external services and formats; edge cases and conflicts; constraints and trade-offs; terms; testable completion; vague words ("fast", "robust") and placeholders.

**Pick at most 5 questions** for this round, ranked by impact times uncertainty. After the round, re-scan the updated spec and run another round while anything left would still change the work. There is no total question cap. Record lower-impact matters as assumptions or known gaps. Ask only where the answer changes architecture, data, the breakdown, tests, UX, operations or compliance. Skip what is already answered, matters of style, and choices of how to build it.

**Ask one at a time** with `ask_owner` on the epic. Docket holds one open question per ticket.

- `question`: a full question ending in `?`, understandable on its own. Never a label or a requirement ID; an ID may follow the `?` in brackets.
- `why_it_matters`: one plain sentence on the stake for acceptance or shipping.
- `context`: what the spec says now.
- `options`: 2-4, each with `description` and `consequences`; mark your choice `recommended: true` and give `recommendation_reason`.
- `gap: { kind: "non_action", category: "product_behavior" | "work_scope" | "priority", choice, boundary }`.

While it is open, keep planning everything it doesn't affect.

**After each answer:**

1. Add `- Q: <question> → A: <answer>` under Clarifications, then change the section it affects (requirement, story, entity, criterion, edge case or term). Replace the old text; leave nothing that contradicts the answer. `put_document spec.md` again.
2. **Is it lasting?** It is lasting when it binds work beyond this spec's text: a convention every worker of the epic follows, a rule later epics inherit (data ownership, privacy, a shared contract), or a red line. If so, `publish_decision { scope: { kind: "epic" | "project", id }, title, decision, rationale: "Owner answer to <question id> on <date>" }`. Otherwise the spec is the record.

**Stop a round** after at most 5 answers, then re-scan. End clarification when the high-impact gaps are closed or the owner says done. List anything still open under "Deferred" in the spec, with why, and ask it in a later round if the plan needs it.
