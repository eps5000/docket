# Read-only verification

**Read when:** You prepare Ready, check mid-Build scope, decide a soft dependency, review high-risk code, or prepare Release.
**Don't read when:** No readiness, scope, dependency, high-risk or integrated verification is due.

Start a separate verifier who did not write the ticket or plan the epic. Give it the ticket, exact document versions or code SHA, the acceptance criteria and the question to check. It reads Docket, the repo and evidence; it does not implement or investigate for the producer.

## Readiness

Before the planning breakdown reaches Ready, have the verifier check each ticket's outcome, finishable acceptance, closing evidence, agent checks, owner-only human review, known gaps, shared changes, links, planning outputs, size and questions. For an Exploration, check its question, time box and decision fed. The verifier records one `add_note { readiness: "pass" | "gaps" }`, naming gaps briefly. The creator never supplies its own pass. Docket moves the epic and Build tickets to Ready together after the current pass.

When runtime wiring puts the computed knock-on result in context and readiness, require the verifier to read its missing keys and correction, then judge only what the catalog cannot know. A missing declaration blocks the pass and Ready; the planner corrects the breakdown without another owner approval. Until then, read project rules in `get_context` and registered parts in `list_shared_parts { project, full: true }` when checking paths or flags; confirm each changed file and agent-facing contract has a declaration (or explicitly none). Do not reproduce the table in the verifier's note.

Before epic release, run a separate read-only coverage and integrated-readiness check against the current epic and its release path. Report gaps to the producer; this check does not perform owner review.

If the owner explicitly accepted measured failed release checks, verify the current packet's frozen proposal or legacy addendum digest, its exact check IDs/versions/evidence/gaps, full human review approval and owner Confirm events. Each check must still read `fail` with unchanged evidence. A gap marker or human review approval alone grants no waiver; an incidental ID, stale snapshot or unapproved check remains a release hold. Report exact IDs, owner decisions and packet round to the producer.

## Epic start and soft dependencies

No ticket starts while its epic is Inbox or Planning. The owner selects Start planning; a producer claims the epic and hosts planner and verifier child runs. After the owner confirms outcomes and approves the spec, plan and prototype set, a current verifier pass lets Docket move the epic and Build tickets to Ready in one write.

Before the first ticket starts, `search_items { project, epic }`: every ticket must be at least Ready; canceled tickets do not count. A ticket claim under a Planning epic gets `epic_not_ready`. Research before Ready uses an epic child run. Resolve an unshaped ticket as follows:

| Choice                | Use when                                                                                                                 | Don't use when                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Shape and Ready       | It belongs here; a planner makes acceptance finishable and a separate verifier passes it.                                | Its outcome is outside this epic or a question blocks Ready. |
| Name a known gap      | An approved, specific gap remains; record `update_item { known_gaps: [{ gap }] }` and let Docket ask the owner on Ready. | The gap can be fixed here or lacks owner approval.           |
| Move to another epic  | Its outcome belongs to a named other epic; use `update_item { epic }`.                                                   | This epic's acceptance needs it.                             |
| Remove from this epic | It is outside this epic's outcome; use `update_item { epic: null }` with a reason.                                       | It is unfinished work the Release needs.                     |

A running epic with unshaped tickets needs them resolved. Every open bug holds release. For a real bug in this epic, the producer writes it up and dispatches an implementer; bugs skip the scope test. Move a bug elsewhere only when current acceptance can still pass. Cancel only with evidence and authority, never because reproduction is unfinished. `release_gates` names remaining holds.

## Scope test during Build

For a non-bug ticket added during Build, the verifier who did not shape it tests the approved deliverable in this order:

| Test              | Use when it passes                                                    | Don't use when it fails                     |
| ----------------- | --------------------------------------------------------------------- | ------------------------------------------- |
| 1. Letter         | It does not contradict an approved requirement.                       | It reverses an approved requirement.        |
| 2. Spirit         | It serves the approved outcome.                                       | It introduces a different outcome.          |
| 3. Clarity        | It keeps the feature clear and maintainable.                          | It makes it confusing or brittle.           |
| 4. Pain           | It resolves a real pain point, preferably one that grows if deferred. | It is speculative or creates a new problem. |
| 5. Future options | It preserves future options.                                          | It constrains the design unnecessarily.     |

**Ordered tie-break:** first test letter and spirit. A failure of either goes to the owner as one add, defer or drop decision; Build continues elsewhere. If both pass and the remaining tests are unclear, a reversible addition proceeds with the verifier's reasoning recorded as a decision. For an owner add, update spec.md or plan.md with `reopen_approval: true` and a reason citing the Add decision. Include its decision ID in the changed document so the approval pin advances without a new planning round.

Bugs skip the scope test. The producer writes them up and dispatches an implementer or fixer, never fixes them. For a mid-Build Design or Exploration ticket, ask why planning did not settle it. Tag an owner question `planning_gap` when Clarify missed it or `execution_miss` when execution missed the approved plan; carry it to the postmortem after Done.

For a soft dependency, read the related item's current state and record one outcome in an `add_note`:

| Outcome         | Use when                                                                                    | Don't use when                                       |
| --------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Proceed         | Related work changes neither acceptance nor implementation.                                 | It changes approach, scope or ability to finish.     |
| Adjust          | This ticket still owns its criteria, but its approach must account for the relation.        | A criterion needs another owner.                     |
| Split           | Only some criteria need separate ownership or a later dependency; move them with the split. | The whole ticket is blocked or nothing needs moving. |
| Upgrade to hard | Current acceptance cannot pass until the other work lands; add a `blocks` link.             | It only affects an implementation choice.            |

## High-risk code

For privacy, security, data loss, migrations or infrastructure, ask a verifier to review the exact pushed head and relevant checks. It reports findings to the implementer, who owns fixes and evidence. For integrated Release checks or readiness, it reports to the producer. A later commit needs a fresh check of the changed surface; a prior SHA does not prove the new head.

## Boundaries

The verifier changes no code, claim, status, check or label, and does not approve human review. It may file a distinct Inbox Bug with evidence, rather than silently folding a separate defect into the ticket under review. The implementer or producer decides and records the resulting work; the verifier's report is evidence, not a release gate bypass.
