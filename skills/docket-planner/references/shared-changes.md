# Declaring shared changes

**Read when:** You declare an item's shared changes, register a part, set design impact, or a problem needs a new plan.
**Don't read when:** The item is declared and nothing about its parts has changed.

## Declare

- **`list_shared_parts { project }` first,** and use its registered keys (`model:Token`, `table:decks`, `endpoint:POST /decks/{id}/export`, `file:src/…/Snapshot.cs`). Large lists show every key and active claim, but only a key for an idle part. Use the short result to choose a key or check a claim; pass `full: true` only when you need paths, flags or notes. Keys can also name `agent_file:global/<key>` or `agent_file:project/<PROJECT>/<key>`, `workflow:<PROJECT>`, `tool:<name>`, `budget:tool-list` or a skill budget, and `doc:<scope>/<path>#<section>`; old keys stay valid.
- **`declare_shared_changes { id, changes: [{ part, change, note }] }`,** with `change` one of `add`, `change` or `remove` and a one-line note. Each call replaces the declaration.
- **Name the member when you can** (`model:Token.expiresAt`, `table:decks.title`): adding different members runs in parallel, while a bare part means "could touch anything in it" and is sequenced.
- **Register a missing part** in the same call with `new_parts: [{ key, paths }]`, giving the repo paths that belong to it.
- **An item that changes no shared part** declares `none: true`.
- **When the item already has branches** (work in progress, or a backfill), pass them as `branches` (or one as `branch`), so the conflict radar checks each.
- **Creating a ticket?** `shared` on `create_item` declares part keys (or `"none"`) in the same call. A key that isn't registered is registered with it; members, notes and `add` or `remove` go through `declare_shared_changes` afterwards.
- **Check required knock-ons:** once runtime wiring puts the computed result in context and Ready, follow its `next_action` and add each missing key. Until then, read project rules in `get_context` and registered parts in `list_shared_parts`; confirm each changed file and agent-facing contract is covered by a registered shared-part declaration (or explicitly none). A missing declaration is a breakdown fix, with no new owner approval. The rule table stays in the spec and code.

## Upcoming owner steps

While shaping, name future owner work with `update_item owner_steps` so the owner sees it before sign-off. For a change under `tools/docket-sync`, `tools/docket-relay` or `tools/docket-promote`, declare one `host_install` step per touched root with `target` set to that exact root and plain `text` saying what the owner must install after merge. Readiness refuses a missing install step. Docket derives the other current kinds from their source records: release accept-or-defer from declared human review, owner-only decisions from open `ask_owner` questions, and Epic Ready from a Planning Epic. Inspect `get_item owner_steps` and `get_context` before handoff; don't create a Needs You ask merely to advertise a future step. After Planning, keep existing declarations and use `owner_steps_reason` when appending a newly discovered step.

## An approved design

If a change alters an approved design, set `design_impact: "changes_approved_design"` with a `design_note` naming it. That always reaches the owner, and the item can't start or close until they approve it; other items carry on.

## Two items on the same part

Docket decides. Safe overlaps run in parallel, the rest run in order (first claimed goes first), and the owner hears only about cycles and disputes. If you know which should go first, link them now (`link_items { type: "blocks" }`). "Add-only" doesn't prevent a merge conflict: two branches inserting at the same line still conflict, and the radar gives them a merge order.

## A problem that needs a new plan

An epic branch far behind main, or two items that keep colliding: propose it with `propose_resolution { problem, kind: "split" | "rescope" | "reorder" | "other", plan_md, reason }`, using the problem's ID from `get_context`, and wait for the owner's choice in `resolutions:`. Routine fixes (a rebase, dropping an old branch from the item's branches) need no proposal.
