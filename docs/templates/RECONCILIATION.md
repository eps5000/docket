<!--
Docket reconciliation ticket 1.0 (agent file template:reconciliation; DKT-56 onboarding modes §3.3, §3.4).
In existing mode, finish_onboarding makes Docket create this Design ticket: standalone (no epic),
priority 1, in Planning, readied by the owner's kit approval. The title is the first heading; each
second-level section below is one field of the ticket, and the fenced block under "reconciliation.md"
is the planning document's skeleton. Docket fills `<Project>` (the project's name), `<inventory>`
(one line per workflow input: path · kind · version), `<notes default>`, `<constitution default>`
and `<session id>`.
-->

# Reconcile <Project>'s existing workflow with Docket's default

## Outcome

The owner has decided, item by item, which of <Project>'s existing workflow material moves into Docket's structure, merges with Docket's default, stays separate, or is retired, and the decided changes are proposed.

## Description

<Project> came to Docket with workflow material of its own. Until this ticket is decided, two rule sets coexist: the Transition section of its Workflow notes says which one applies.

**Inventory from onboarding** (path · kind · version):

<inventory>

**Compared against:** Workflow notes <notes default>, constitution <constitution default>.

Write one proposal per item in the planning document `reconciliation.md`. A designer writes the proposals, a separate read-only verifier checks coverage, and the owner decides.

Source: onboarding <session id>

## Acceptance

1. Every workflow input found at onboarding, plus any found while working, is listed with its path and version.
2. Each input, or each section of a long one, has one proposal (keep, move, merge or drop), with its target and a reason.
3. Coverage runs both ways. Every section of the default notes and every starter principle is either matched to an input or marked "default applies as is".
4. Anything that conflicts with an owner protection is marked as one that can't be kept. Examples: a rule that lets agents remove human-review items, or one that lets a creator ready its own ticket alone.
5. After the owner's decision, the follow-ups exist. The notes proposal is filed (Transition section removed). The constitution, skill and template changes are tickets in Planning.

## Agent checks

- Inventory complete: every input from onboarding and any found since is listed with its path and version
- Coverage pass by a read-only verifier who didn't write the proposals
- Follow-ups filed: the notes proposal, and a ticket in Planning for each constitution, skill or template change

## Human review

- Decide each proposal in `reconciliation.md`.

## reconciliation.md

````markdown
# Reconciliation: <Project>

Compares <Project>'s existing workflow material with Docket's default (Workflow notes <notes default>, constitution <constitution default>). Items that change behaviour, not just where text lives, are marked **behaviour change** and listed first.

## Summary

| Item | Proposal | Target |
|---|---|---|
| R-01 `<title>` | keep / move / merge / drop | `<where it goes, or none>` |

## Inventory

<inventory>

## Proposals

### R-01 `<title>` (`<path>#<section>` @ `<version>`)
- Says: `<the rule, in a line or two>`
- Default counterpart: `<Workflow notes › section, or starter principle, or none>`
- Proposal: keep | move | merge | drop. `<reason>`
- Target: `<where it goes, or none>`
- Owner protection conflict: none | `<which protection; it can't be kept>`
- Follow-up: part of the notes proposal / ticket "`<title>`" / none
- Owner decision: accept | change to ___

## Coverage

Every section of the default notes and every starter principle, matched to an item or marked "default applies as is".

| Default section or principle | Matched by |
|---|---|
| `<Workflow notes › Lifecycle and gates>` | R-01 / default applies as is |
````
