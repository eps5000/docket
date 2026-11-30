# Working a reconciliation ticket

**Read when:** You hold a reconciliation ticket ("Reconcile <Project>'s existing workflow with Docket's default").
**Don't read when:** You're shaping or planning any other ticket.

Docket created the ticket when an existing project came onto its default workflow, at onboarding or on upgrade. Its acceptance, agent checks and human review are fixed; don't remove or reword them. Your output is the planning document `reconciliation.md` (Docket attached its skeleton) and, after the owner decides, the follow-ups.

## Inventory

Start from the description's inventory, then re-check the repo. List each input with its path and version (commit or file version):

- the constitution (version, principles);
- `AGENTS.md` / `CLAUDE.md` text outside the Docket markers;
- workflow and process documents, section by section;
- project role skills, one item each;
- work templates, one item each;
- Spec Kit: `.specify/`, `speckit-*` skills, `specs/` folders, any live task list;
- current Workflow notes, section by section, and project copies of Docket agent files;
- published project decisions about process;
- conventions in Jira, if imported (statuses, sub-task use, reconciliation files);
- "lessons" or "learnings" sections anywhere.

## The four proposals

- **Keep:** stays where it is, separate from Docket's structure; the notes or paragraph point to it. For product standards, architecture records and long project operations that don't fit in the notes.
- **Move:** goes into Docket's structure as it stands (Workflow notes "Project specifics", a published decision, or a planning document). The source is retired or cut down to a pointer.
- **Merge:** combined with its default counterpart; the project's edit of the default replaces both.
- **Drop:** retired, because the default or the item model already covers it, or it's obsolete. Frozen history (old specs) is a Drop with "keep as history".

## Format

The document opens with a summary table (item, proposal, target), so the owner reads it in a minute. Items that change behaviour, not just where text lives, are marked **behaviour change** and listed first. Then one block per item:

```
### R-07 Story sizing (docs/WORKFLOW.md#unit-of-delivery @ 0051e43d)
- Says: 1-2 h slice, one PR of at most about 1,500 lines; split in Docket past a day.
- Default counterpart: Workflow notes › Size and work in progress (same rule).
- Proposal: drop. The default says the same.
- Target: none. The WORKFLOW.md section shrinks to a pointer.
- Owner protection conflict: none.
- Follow-up: part of the notes proposal / ticket "<title>" / none.
- Owner decision: accept | change to ___
```

Coverage runs both ways: every section of the default notes and every starter principle is matched to an item or marked "default applies as is". A rule that conflicts with an owner protection (agents removing human-review items, a creator readying its own ticket alone) is marked as one that can't be kept.

## Deciding and closing

1. A read-only verifier who didn't write the proposals checks coverage; record it on the agent check.
2. Submit one packet for the human-review item (pin `reconciliation.md` with `built_from_documents`); "How to verify": read the summary table, then the behaviour changes. The owner approves as proposed, or with changes naming items.
3. Record the outcome as one project decision, "Reconciliation outcome for <Project>", listing what moved, merged, stayed and was dropped.
4. File the follow-ups: one Workflow notes proposal that adopts the default with the project's edits and removes the Transition section, and a ticket in Planning for each constitution, skill or template change. Then close the ticket. A Transition section left after it's Done raises a Problem for the owner.
