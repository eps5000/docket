# DKT-16 — Needs You: critique of the current UI

Read-only observations of the live Overview at `http://127.0.0.1:7420/` (All projects), taken 2026-11-27
05:08–05:11 UTC in headless Chromium at 1440×900 and 390×844, plus two `GET /api/needs-you` reads and the
DKT-9 bounded grouping (packet pkt-710c, round 1). Nothing was clicked except Tab key presses; no warning was
acknowledged, released or deleted. Private identifiers (paths, dispatch and run references, audit timestamps)
are described here, not quoted.

## What the count was while I watched

| Read (UTC) | Total | Made of |
| --- | ---: | --- |
| API ≈05:07 | 85 | 1 packet + 1 question + 1 onboarding review + 82 problems |
| Page 05:08 | 84 | "1 review · 1 question · 82 problems" |
| API 05:11 | 83 | 1 question + 1 onboarding review + 81 problems |

The 83 at 05:11 is exactly DKT-9's breakdown: 62 historical dispatch warnings, 14 agent-file drift alerts,
2 missing wake routes, 2 unknown parked-dispatch custody, 1 retained resource, plus the question and the
onboarding review. Of the 83, **17 are owed by Eric** (question, onboarding, 14 drift, 1 retained resource)
and **66 are owed by coordinators** (62 + 2 + 2). The page never says that split.

The count moved three times in about ten minutes and the page gave no sign of what changed.

## Overall impression

The page is honest — every counted row is reachable and each row says who acts — but the order follows
problem kind rather than who owes the next step. The one owner question is findable, while the 14
owner decisions about agent files are buried under 62 near-identical coordinator warnings.

## Comprehension

| # | Finding | Severity | Recommendation |
| --- | --- | --- | --- |
| C1 | **"Needs you · 84" counts 66 rows whose own "Who acts" says "Coordinator".** The badge, tab title, metric card ("84 to act on") and the Health line "82 problems need you" all present coordinator holds as the owner's. | 🔴 Critical | Keep one exact total, but split it visibly by who owes the next step: *Yours to decide* vs *Coordinators hold*. |
| C2 | **The five visible problem rows are all historical dispatch warnings** (Agent chip, same Fix text). All 14 agent-file drift rows (owner decisions), the retained-resource row and the missing-wake rows are behind "77 more". | 🔴 Critical | Order by who owes, then by kind; never let a coordinator group sit above an owner decision. |
| C3 | **The "Fix:" line is written to Orca, not to Eric** ("Stop only proven descendants, then close idle terminals…"). Repeated 62 times, it reads like a cleanup instruction to the owner. | 🟡 Moderate | In the owner view, say what the coordinator owes and that nothing is asked of Eric; keep the coordinator's instructions in the item's Activity. |
| C4 | **Custody facts are spread through a sentence**, and at narrow widths the sentence is cut after the dispatch reference, so "unknown" and "protected" — the facts that matter — are the part that gets hidden. | 🟡 Moderate | Show custody as labelled chips (Unknown: worktree, processes, artifacts · Protected: worktree changes · Retained: agent) ahead of prose. |
| C5 | **No change explanation.** 85 → 84 → 83 in ten minutes with no "updated", "new" or "resolved" cue. | 🟡 Moderate | A one-line change strip ("Since 05:08: 1 packet decided, 1 problem resolved") and a polite live announcement. |
| C6 | **Seven agent files each appear twice** (same project, same wording). Without grouping, Eric can't tell whether 14 means 14 decisions or 7. | 🟡 Moderate | Group drift by file, show "2 alerts" per file, and keep the two records separate until identity is confirmed (DKT-9). |
| C7 | **"Acknowledge" sits on every custody warning**, next to "Remind the agent", with no statement of what it does to the resource. Faced with 62 repeats, it invites bulk dismissal. | 🟡 Moderate | Move per-record actions into the record's detail, name them with the item ("Acknowledge GF-347 warning"), and say "It doesn't stop, release or delete anything." |
| C8 | Onboarding review is first (good), but its summary is a 6-line paragraph before its two actions; the question card comes second. | 🟢 Minor | Keep both at the top in one *Decide now* group with one-line summaries and the full text in the item. |

## Responsive (390×844)

- R1 🔴 The four metric cards stay in four columns at 390 px: words break mid-word ("Queu ed 56", "previ ous", "parke d/wai ting"), "Completed" is clipped, and the Needs you heading starts at y≈668, below the fold.
- R2 🟡 Each problem row stacks four action buttons and a "?" **above** its text, so the reason starts ~130 px into each row; three rows fill a screen.
- R3 🟡 Row titles are cut to a few characters ("Projects page: Ne…", "Account emails d…"), leaving only the item ID to identify the row.
- R4 🟢 The header search box wraps to four lines. (UI_SPEC targets ≥1024 px, so narrow is outside the current contract; DKT-16 asks for it.)

## Accessibility (WCAG 2.1 AA)

- A1 axe-core reported **no violations** on the live page at 1440 and 390 widths — automated checks pass.
- A2 🟡 **Ambiguous control names (2.4.6, 2.4.9):** five "Inspect", five "Remind the agent", five "Open the item" and five "Acknowledge" buttons/links with identical names. The question's button is named well ("Answer codex on GF-472"); problem rows are not.
- A3 🟡 **Keyboard cost (2.4.1/2.4.3):** from page load it took 40 Tab presses to reach the onboarding *Mark reviewed* and 43 to reach *Answer*; "77 more" was not reached within 90. There is no skip link to Needs you.
- A4 🟡 **No count announcement (4.1.3):** no `aria-live` region in the Needs you route; the total changes silently.
- A5 🟢 **Structure (1.3.1):** problem rows are not a list — a screen reader hears a flat run of link, chip text, buttons and a `dl`, with no "row 3 of 81". The region and headings are correct.
- A6 🟢 **Targets (2.5.8):** at 390 px, 12 of the 42 links and buttons inside Needs you measure under 24 px in one dimension; the metric links above it ("Queued 56", "Blocked 49") are squeezed to 30 px wide and wrap.

## What works

- Every row already states who acts (decision 37) — the data for a who-owes split exists.
- The Health line for worktrees ("1 needs your choice, agents own 12, you kept 3, Docket can't tell who owns 3") is the right model: it reconciles a total by owner and names the unknown. The new design reuses it.
- "77 more" keeps every counted row reachable, and the question card's form (context, recommendation, *Answer*) is clear.
- Both themes and the axe gate are in place.

## Priority recommendations

1. **Split the total by who owes the next step** and show the reconciliation (C1, C5, A4).
2. **Put owner decisions first and collapse coordinator holds** into named groups with custody subcounts and per-record drilldown (C2, C6).
3. **Make custody labels structural**, not prose that truncates; keep unknown and protected in every summary (C4).
4. **Keep grouping read-only**; move per-record actions into the record and name them with the item (C3, C7, A2).
5. **Fix the narrow layout** (metric cards to 2×2, actions after text) and add a skip link (R1–R3, A3).
