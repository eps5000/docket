# Workflow map

How work moves through Docket, from idea to released, and every known way it can get stuck. It covers Docket's default workflow as the code stood at `ea65f99c` on 2026-12-13.

| File | Use it to |
| --- | --- |
| [docket-workflow.drawio](docket-workflow.drawio) | See and edit the map. Open it in Draw.io |
| [docket-workflow.pdf](docket-workflow.pdf) | Read or print the map |
| [register.md](register.md) | Look up what one step needs, clears and leaves behind |
| [gaps.md](gaps.md) | See the ranked gaps, their tickets and past lock-ups |

## Read it

Start on page 1. Click a box to open its detailed page. Thick arrows are the normal path and dashed arrows go back or show a failure.

- **Box color** is who acts: owner, producer, planner, verifier, implementer, coordinator or Docket.
- **Handled:** Docket enforces the way out.
- **Instructions only:** it works if an agent follows its skill.
- **Gap:** nothing covers it. The ticket number on the box opens the ticket.

Pages 2 to 8 follow the work. Page 9 lists every failure that is not fully handled. Page 10 shows what each handoff leaves behind.

## When something is locked

1. Find the step on the map. The small grey text is the state name Docket shows.
2. Check the failure boxes below that step.
3. If an agent was just replaced, read its row on page 10.
4. Look the step up in the register to see who can unlock it.
5. If nothing matches, the map is missing a case. Add it, then file the gap.

## Change it

The Draw.io file is the master. Edit it by hand; nothing regenerates it. When a workflow change merges, update its step, its register entry and the PDF in the same PR.

To export the PDF again:

```bash
draw.io -x -f pdf -a --crop -o docs/workflow-map/docket-workflow.pdf docs/workflow-map/docket-workflow.drawio
```
