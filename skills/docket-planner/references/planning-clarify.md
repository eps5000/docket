# Clarifying the spec with the owner

**Read when:** You start an epic's Clarify step or a material planning gap appears.
**Don't read when:** You only shape a ticket from an already approved epic set.

_Adapted from GitHub Spec Kit 1.4.1.dev0 (`templates/commands/clarify.md`), MIT licence, copyright GitHub, Inc.; see `third-party-notices.md`. Changed for Docket._

**Scan** the spec and mark each area clear, partial or missing: scope and roles; data, identity and lifecycle; journeys and empty, error and loading states; performance, reliability, observability, security, privacy and compliance; external services and formats; edge cases and conflicts; constraints and trade-offs; terms; testable completion; vague words ("fast", "robust") and placeholders.

**Clarify always asks the owner** at least one question about outcomes, scope, red lines or risks, even when the first brief seems clear. Pick at most 5 questions per round, ranked by impact times uncertainty. Re-scan after answers and ask more while a gap could change the work. Record lower-impact matters as assumptions or known gaps. Skip answered matters, style and Build choices.

**Ask each decision in its own `ask_owner` call** on the epic. Several questions may stay open together, but ask related ones in order when a later question depends on an earlier answer.

- `question`: a full question ending in `?`, understandable on its own. Never a label or a requirement ID; an ID may follow the `?` in brackets.
- `why_it_matters`: one plain sentence on the stake for acceptance or shipping.
- `context`: what the spec says now.
- `options`: 2-4, each with `description` and `consequences`; mark your choice `recommended: true` and give `recommendation_reason`.
- `reach`: `epic` for this epic, `project` or `all` for a standing rule. A wider reach also needs `rule: { text, replaces? }`. Name how far the answer reaches before the owner sees it.
- `can_wait`: `later` only when a decision can wait until ticket breakdown; tie it to the named ticket on a later call. Leave it out when planning needs the answer now.

While it is open, keep planning everything it doesn't affect.

**After each answer:**

1. Add `- Q: <question> → A: <answer>` under Clarifications, then change the section it affects (requirement, story, entity, criterion, edge case or term). Replace the old text; leave nothing that contradicts the answer. `put_document spec.md` again.
2. **Is it lasting?** It is lasting when it binds work beyond this spec's text: a convention every worker of the epic follows, a rule later epics inherit (data ownership, privacy, a shared contract), or a red line. If so, `publish_decision { scope: { kind: "epic" | "project", id }, title, decision, rationale: "Owner answer to <question id> on <date>" }`. Otherwise the spec is the record.

**Stop a round** after at most 5 answers, then re-scan. Ask the owner to confirm the outcomes before shaping the spec, plan and prototype set. End clarification when high-impact gaps are closed; list deferred matters in the spec with why.
