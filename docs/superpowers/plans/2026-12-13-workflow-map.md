# Workflow Map Implementation Plan

**Goal:** Draw Docket's default workflow, find every place it can lock up, and give the owner a numbered walkthrough.

**Architecture:** Research produces register rows (JSON). A throwaway script turns rows plus page layouts into the first `.drawio`; from then on the Draw.io file is the master. A check script compares the file with the workflow definition.

**Spec:** `docs/superpowers/specs/2026-12-13-workflow-map-design.md`

**Execution:** native in one session, with three read-only research subagents. The owner approved the approach and this order in chat.

## Files

- `docs/workflow-map/docket-workflow.drawio`: the diagram, one `<diagram>` per page
- `docs/workflow-map/docket-workflow.pdf`: exported copy
- `docs/workflow-map/register.md`: transition register and handoff checklist
- `docs/workflow-map/gaps.md`: ranked gap list, with incident replay
- `docs/workflow-map/README.md`: how to read, walk through, edit and export
- Scratchpad only: the generator, raw research and preview images

## Constraints

- Step numbers are `<page>.<n>` (for example `2.4`) and match between the diagram and the register.
- Handling marks, in words as well as color: `Handled`, `Instructions only`, `Gap`.
- Every register row cites `file:line`. Behavior comes from code; spec or skill differences are recorded as mismatches.
- Plain words on the diagram; code names go in the small line under a step.
- No workflow behavior changes.

## Review focus

- A state in the code is missing from the map: the check lists it by name.
- An arrow or page link points at nothing: the check fails.
- A gap is claimed where a sweeper or reconcile job already recovers: each gap names the recovery paths that were checked.
- A handoff clears the lead but leaves child runs, leases or packets: the handoff table has one column per leftover.
- Text is clipped or arrows cross steps: every page is viewed as an image.

## Tasks

- [ ] **1. Trace the workflow.** Three read-only subagents return register rows: planning and release; ticket build, mid-build work and delivery; runs, handoffs and owner decisions. Collect past lock-up incidents from Docket and the decision files.
- [ ] **2. Draw pages 1 and 2.** Export to PNG, inspect, fix. **Stop for the owner's style review.**
- [ ] **3. Draw pages 3 to 8.** Same inspection for each.
- [ ] **4. Verify gaps.** Check each suspected gap against code, tests and tickets; replay each incident on the map; then draw page 9 and write `gaps.md`.
- [ ] **5. Check coverage.** All 17 epic and 16 ticket states appear, every arrow and link resolves, every step number has a register row. Export the PDF and write the README.
- [ ] **6. Open the PR,** then walk the owner through the numbered steps.
