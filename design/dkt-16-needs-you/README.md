# DKT-16 — Owner-first Needs You (design for review)

Design only. Nothing here changes the production UI, and nothing in the prototype sends a request.

| File | What it is |
| --- | --- |
| [critique.md](critique.md) | Critique of the live Needs You (2026-11-27, read-only), with the counts observed |
| [needs-you-prototype.html](needs-you-prototype.html) | Self-contained static prototype. Open it in a browser; use the bar at the top to switch scenario, width and theme |

The prototype's data is the `GET /api/needs-you` snapshot from 2026-11-27 05:11 UTC (83 = 17 yours + 66
coordinators' holds), with paths, dispatch references, run IDs and audit timestamps removed. One scenario
adds a clearly marked example question (GF-488) to show a count change.

## Structure

```
Needs you · 83                                  Updated 05:11  [Refresh]
[▮▮▮▮ yours ▮▮▮▮|▨▨▨▨▨▨▨▨▨▨▨ coordinators ▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨]
17 Yours to decide                 66 Coordinators hold
   2 Decide now · You decide          62 Completed dispatches · each dispatch's coordinator
  14 Agent files · You                 2 Parked, custody unknown · named coordinator
   1 Resources held · You/coord        2 Parked, no wake route · named coordinator
2 + 14 + 1 + 62 + 2 + 2 = 83

Yours to decide · 17
  ┃ Decide now · 2 (always open)       question rows, packet rows, onboarding
  ┃ ▾ Agent files changed outside Docket · 14   by file → alerts (kept separate)
  ┃ ▾ Resources held for your decision · 1      record → detail + its existing action
Coordinators hold · 66   "Nothing here is asked of you."
  ┆ ▸ Completed dispatches with resources to reconcile · 62  [60 with something unknown] [5 protected] [3 retained]
  ┆     ▸ Custody unknown · 57 / ▸ Custody unknown, changes protected · 2 / ▸ Dispatch still retained, changes protected · 3
  ┆         ▸ record → detail (Known / Unknown / Protected / Retained / Who owes / Asked of you) + scoped actions
  ┆ ▸ Parked work with unknown dispatch custody · 2
  ┆ ▸ Parked work with no wake route · 2
```

Owner groups have a solid amber edge (the existing *for you* edge); coordinator groups a dashed violet edge
(the existing *agent work* colour). Every state is also a word.

## Count model

- `total = needsYouCount(view)` — unchanged, so badge, tab title, the Overview metric and the h2 stay one number.
- `total = yours + coordinators`, and each side is the sum of its listed categories. The equation line shows the sum.
- Category assignment comes from each row's existing `explanation.who`:
  - `owner` rows → *Yours to decide*. `agent_files_drift` gets its own group, and `orphaned_resources` goes under *Resources held*. Any other owner kind (backup, cycle, idle ticket…) goes in an *Other problems for you* group, shown only when it isn't empty.
  - `agent` rows that reached the owner → *Coordinators hold*: `dispatch_resources`, `dispatch_custody`, `wait_missing_wake`. Other agent kinds go in *Other coordinator holds*.
  - `for_you_now`, `onboarding_reviews`, `resolutions`, `project_decisions`, `overlaps`, `undeclared_holds` and `design_reviews` → *Decide now*.
- Dispatch sub-groups come from the reason's custody facts: retained (dispatch active or agent retained) → *still retained*; protected without retained → *unknown, protected*; otherwise → *unknown*. They add up to the group count, and the group summary says that its labels overlap.
- Counts change in one place: a `role=note` line says what changed since the last refresh, and one polite live region announces the new total and the yours/coordinators split. A new owner row lands in *Decide now* or an open owner group with a "New" chip, never inside a closed group.

## Read-only rules

- Group and sub-group headers are disclosure buttons (`aria-expanded`, `aria-controls`) and nothing else.
- Per-record actions (*Open … activity*, *Remind … about GF-n*, *Acknowledge GF-n warning…*, and *Mark GF-n resources released…* only on the retained-resource record, as today) sit inside the record's detail. Each one names its item and says what it doesn't do. There is no *Acknowledge all*, *Release all* or *Clear group*.
- Every coordinator record says "Asked of you: Nothing" and "Ended in Docket isn't proof that its resources are idle, released or safe to stop or delete."

## States

| State | Behaviour |
| --- | --- |
| Loading | `aria-busy`, skeleton lines, the count shows "–" until every category has loaded (never a partial total) |
| Error | `role=alert` names what failed and when; shows the last known total, labelled as such, and *Try again* |
| Nothing for you | *Decide now* says so; coordinator holds remain with their counts |
| Empty | "Nothing needs you", with no ledger |
| Count change | Change line + one polite announcement |

## Responsive and accessibility

- ≤700 px container: metric cards 2×2, the ledger's two sums stack. ≤520 px: actions go below text, details become single-column.
- Skip link → Needs you. In the prototype: 9 Tab presses from the skip link to *Answer* (43 from page load on the live page).
- One region named by the h2; the ledger sums and every record set are lists named with their counts; heading levels h2 → h6 follow nesting.
- axe-core: 0 violations in light and dark at 1440 and 390 px across five states, with drilldowns open.

## Decisions for Eric (not taken here)

1. **Badge meaning.** This design keeps the badge at the full total (83), split on the page. The alternative is to badge only *Yours to decide* (17) and show coordinator holds as a separate, unbadged count. Either can reconcile on screen; it changes `needsYouCount` and the tab title, so it needs your call.
2. **Approve the design boundary** before a linked Implementation child is shaped: owner-first order, the separate drift group, collapsed coordinator groups, and per-record-only actions.
