# Workflow map, version 2: the ideal workflow

How the owner wants work to move through Docket, agreed in the [walkthrough](../ideal-workflow-notes.md). It describes the target. Each state also shows whether Docket has it today: yes, partly or no. Version 1, one folder up, maps the workflow as it was on 2026-12-13.

| File                                     | Use it to                                                             |
| ---------------------------------------- | --------------------------------------------------------------------- |
| [workflow-v2.pdf](workflow-v2.pdf)       | Read the map: one overview, then one page per kind of thing           |
| [workflow-v2.drawio](workflow-v2.drawio) | Open the map in Draw.io and click through it                          |
| [contracts.md](contracts.md)             | Look up what must be true in a state, its time limit and its ways out |
| [comparison.md](comparison.md)           | See what Docket has today and what is missing, state by state         |
| [today.mjs](today.mjs)                   | Update that comparison                                                |
| [proposed-epics.md](proposed-epics.md) | See the epics that would close the gaps, in order |
| [model.mjs](model.mjs)                   | Change the workflow. Everything else is generated from it             |

## The rule

Nobody sets a state. People and agents record facts, and Docket's code makes the move only when everything the next state relies on is true.

## What the checker proves

- Every route into a state provides everything that state relies on.
- Every state has one actor, a way out and, unless the owner acts, a time limit.
- Every state that asks the owner has a packet.
- One event never leads two ways.
- Every loop has a limit or needs the owner's choice, and a limit says what happens when it is reached.
- Every state can be reached and can finish.
- Every message between two things has a sender and a listener, and says what happens if it arrives at another time.

It proves the design is consistent. It does not prove that Docket's code follows it.

## Change it

Edit `model.mjs`, then run from the repo root:

```bash
node docs/workflow-map/v2/check.mjs
node --test docs/workflow-map/v2/check.test.mjs
node docs/workflow-map/v2/render.mjs   # needs Graphviz
draw.io -x -f pdf -a --crop -o docs/workflow-map/v2/workflow-v2.pdf docs/workflow-map/v2/workflow-v2.drawio
```
