# Decision records

Add each new BUILD_SPEC decision as `DKT-<ticket>.md` in this directory. If a ticket records more than one decision, use `DKT-<ticket>-<short-slug>.md` for each. The ticket key is the stable identifier; do not allocate a T number or edit the historical table. Two tickets can add different files without changing a shared index.

Each file starts with a heading containing its filename stem, then `## Decision` and `## Applies to`. Put the choice and its rationale under Decision, and link the governing sections or code under Applies to. A cap increase records its old and new measured limits here. Update the governing section in the same PR when its rule changes. A later change to a decision edits its own file or adds a new ticket-keyed file that names what it supersedes.

Decisions through DKT-357's adoption remain in [history.md](history.md). Existing references to `BUILD_SPEC §14 Txx` resolve through that archive. The Docket decision record remains the authority for owner decisions; these files document the repository rule.
