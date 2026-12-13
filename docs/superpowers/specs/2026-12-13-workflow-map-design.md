# Workflow map: design

**Status:** approved by the owner in chat on 2026-12-13. The handoff checklist, incident replay and walkthrough order were added from the owner's follow-up in the same chat.

## Why

Docket sometimes locks up: a step is taken, a state changes or a producer is swapped, and something that should have been cleared or recorded was not. The owner then clears it by hand. The owner wants to see the whole workflow, step through it methodically, and close those gaps so work moves without manual unlocks.

## What gets delivered

1. **One multi-page Draw.io file** with linked pages: overview; planning; ticket build; mid-build work; release; agent runs; owner decisions; delivery; failure map.
2. **A PDF copy.**
3. **A transition register.** One row per transition, numbered to match the diagram:
   - who acts, and what triggers it;
   - what must be true before it, and what must be cleared or recorded by it;
   - what happens if that is forgotten;
   - who can unlock it: Docket on its own, an agent, or only the owner;
   - the source in code, spec or skill.
4. **A ranked gap list:** evidence, impact, suggested fix and any existing ticket.

Steps are colored by who acts. Failure paths are marked **Handled** (Docket enforces the recovery), **Instructions only** (an agent must follow its skill) or **Gap** (nothing covers it). Marks never rely on color alone.

## How gaps are found

- **Failure questions, for every state:** what if the actor disappears, the answer is no, the step fails, or something changes underneath it?
- **Handoff question, for every change of actor, claim or state:** what is left behind (lead claims, child runs, leases, parks, open questions, packets, approvals, status pins), and what clears each one?
- **Incident replay:** past manual unlocks and lock-up bugs are traced on the map. An incident with no matching path means the map is incomplete.
- **Verification:** each suspected gap is checked against the code, tests and existing tickets before it is listed. Unproven ones are labelled as suspected.

## Goals and limits

- Goal: the owner can follow any lock-up to a numbered step and see what should have cleared it.
- Covers Docket's default workflow. Project-specific variations are out.
- Reports gaps; changes no workflow behavior. The owner picks which gaps become tickets.
- Failure if: it describes the intended workflow where the code does something else, or its pages are too dense to follow.

## Approaches considered

- **Several linked pages, hand-editable (chosen).** The first version is scripted; after that the Draw.io file is the master, so the owner's edits are never overwritten. It can drift from the code.
- **One large page.** Everything in one view, but unreadable with failure paths included.
- **Regenerated from code on every change.** Cannot drift, but overwrites manual edits, and much of the workflow is not in one code definition.

## Order

Pages 1 and 2 go to the owner first to settle the style. The remaining pages follow, then the gap list, then a guided walkthrough. Rendering uses the Draw.io command line, never computer use.
