# DKT-277 paired pilot scorecard

Use one copy per frozen slice. This sheet is a recording contract for DKT-287's pilot, not a claim that either arm has run. Record links to Docket checks and GitHub evidence; keep model, time and usage out of the blind packets. The same independent judge scores both arms at the same risk depth. `scoreBlindPilot` and `revealPilot` in `delivery-metrics.ts` implement the order and the quality gate; `comparePilotCohorts` checks the 18-hour and 15% targets only with complete evidence.

## Freeze before dispatch

| Input | Value / evidence link |
|---|---|
| Slice and contract version | |
| Exact starting commit SHA for both arms | |
| Acceptance fingerprint and required journey | |
| Fixture fingerprint and test command | |
| Risk rubric and independent reviewer | |
| Anonymous packet IDs X and Y; custody of identity key | |

Differences in any frozen input make the comparison inconclusive. Record every task boundary, interface version and handoff in the arm packet. A missing observation is `unknown`, not a pass or a zero.

## Blind packet: complete and score before reveal

| Quality evidence | Packet X | Packet Y |
|---|---|---|
| Frozen inputs match table above | | |
| Required checks: pass / fail / unknown, exact head and link | | |
| Pre-merge journey: pass / fail / unknown, exact head and link | | |
| Integration defects: high / medium / low, including corrected ones | | |
| Review findings: high / medium / low, including corrected ones | | |
| For each issue: task boundary / interface / handoff / other / unknown attribution, evidence | | |
| Uncorrected high-severity issue? | | |
| Correctness 1–5 and maintainability 1–5, with reason | | |
| Blind quality: pass / fail / unknown and score | | |

Record the blind result and timestamp before opening the identity key or cost packet. A failed required check or journey, or an uncorrected high-severity issue, fails that arm. Unknown checks, journey, or judgment leave the decision inconclusive. Among passing arms, count all integration and review issues with high/medium/low weights 8/3/1 and score `correctness × 2 + maintainability − issue weight`. A difference of at most one point is a material quality tie. Document the independent judge's reason; the numeric score does not replace that judgment. Create a fresh fix task for a finding, then record its focused proof. Do not silently remove a corrected finding from the count.

Blind result: **[winner packet / quality tie / inconclusive]**. Reason and evidence link: **[ ]**. Timestamp: **[ ]**.

## Reveal only after the blind result

| Revealed evidence | Packet X | Packet Y |
|---|---|---|
| Arm and model(s), exact session/task IDs | | |
| First claim → ready → merge (UTC); active, wait, coordinator and release time separately | | |
| Usage UTC window, collector state/as-of, source gaps and complete inventory | | |
| Fresh input / cached input / cache write / output / turns / estimated USD | | |
| Model mix, linked / overhead / unlinked records and coverage of each | | |
| Task stops / re-slices / joins / prompt sizes | | |
| PR and CI: passed / failed / canceled / skipped / pending / superseded; queue batches | | |
| Post-merge journey | Winner observation only | Loser = **not observed** |

Use `GET /api/reports/delivery?project=DKT&start=<UTC>&end=<UTC>` for fixed half-open windows of at most 31 days. The report gives source freshness, exact PR/CI attempts and usage categories. Use the existing `GET /api/usage` summary for full-window model mix; the delivery report's 100-row preview is not a complete model or usage denominator. Use the source's total count and coverage state. The pilot arm's attribution and the whole-week denominator must be measured on the **same UTC week**, with start/end and missing overhead stated. Sum fresh, cached, cache write and output for the share; also show each category separately. The weekly share is unverifiable when collection is off, stale, incomplete, before the coverage start, or the denominator is absent or zero. A recorded zero with complete coverage is a measured zero.

Selection: a blind quality winner remains the winner even if slower or more expensive. On a quality tie, use shorter first-claim-to-merge elapsed time; on a time tie, compare complete-coverage usage. Missing time or usage leaves the tie unresolved. Merge only the winner after exact combined-tree CI proof. The loser's post-merge result is **not observed**, never zero. A winner's post-merge failure pauses rollout and requires a fix task; it does not retroactively prove a loser win.

## Cohort comparison and target gate

Use the same first-claim-to-last-Done definition for the pilot epic and DKT-247. Report planning, release resource wait and coordinator overhead separately. Include the complete-coverage weekly numerator and denominator, source freshness, fresh/cached input, cache write, output, turns, model mix, USD estimate, CI outcomes, queue batches, boundary defects, findings and post-merge journey outcomes. Show quality and time before cost. The 18-hour target and 15% weekly share can pass only when required journeys pass and all required source gaps are closed. Incomplete evidence is **unverifiable**, not a fail or pass.

| Measure | DKT-247 baseline (event 109929) | Pilot actual / source link |
|---|---:|---|
| First claim → last Done | 47.7 h | |
| Additional release resource wait | ~2.5 h | |
| Estimated epic spend | $591 | |
| Turns | 15,525 | |
| Fresh input / cached input / output | 14.9M / 2,369M / 4.0M | |
| CI total; PR success / canceled / failed / skipped | 171; 60 / 37 / 14 / 24 of 135 PR runs | |
| CI runner-hours; successful PR CI median | 16.2 h; 10.4 min | |
| Single-PR queue batches | 18 | |
| In-flight bugs and ticket spend | 5; $119 | |
| UTC week, epic usage / all available usage, coverage | Baseline denominator not in event 109929: retrieve complete window or mark unavailable | |
| Journeys and source gaps | Reconstruct from linked evidence; do not infer completeness from totals | |

### Synthetic gate example (not pilot evidence)

Suppose the same-week inventory has 100,000 tokens and the pilot epic has 10,000, with complete coverage, all required journeys passing and no source gaps. Its 12-hour first-claim-to-last-Done and 10% weekly share pass both targets; DKT-247's 47.7-hour baseline shows the comparable time reduction, while its weekly share remains unknown until measured. If the pilot's weekly inventory is unavailable, its observed 10,000 tokens are only a sample and the share target is **unverifiable**. If both sources are complete and the epic has zero turns, that is a known zero. If the winner has no post-merge observation yet, its journey remains **unknown**; the loser is **not observed** by design.
