# GF-538 postmortem (final, for coordinator and owner review)

The first Gameflow epic run under the DKT-288 handoff. Producer: gf-538-producer-build. The coordinator chose GF-538 because GF-25 couldn't start: GF-407 has owner-set hard blocks on 5 unreleased epics.

## Outcome
- Build tickets Done: GF-350, GF-240, GF-229, GF-243 (planned, 4); GF-583, GF-586, GF-588, GF-592, GF-594, GF-596 (mid-flight defects); GF-304, GF-587 (mid-flight infra, adopted from GF-302); GF-590 (mid-flight defect, adopted from Deck). 13 tickets, 9 mid-flight (69%).
- Shared Dev runs the merged work with VisualRedesign on (default stays off; GF-340 in GF-228 owns default-on and flag removal). Release verification passed (all 4 GF-538 release checks pass; one release defect, GF-596, was fixed). The epic waits at release_checks for the Production smoke check, which only an accepted production deploy can satisfy (Workflow: 'Production waits for owner acceptance').
- Browser CI now serves built assets (production React) for every spec except one: unsaved-work-rulebook-queue.spec.ts, which stays on [legacy-vite] under GF-589 (Unsaved Work). GF-587, GF-588 and GF-590 moved the rest to [built].

## Measures against the DKT-288 targets
| Measure | Target | GF-538 | Notes |
| --- | --- | --- | --- |
| Build hours (first build claim to last Build Done) | ≤18 h (ideal 12) | **2026-12-09 03:48Z (GF-240 claim) to 2026-12-10 03:03Z (GF-596 Done) = 23.25 h elapsed; 14.5 h excluding the Orca outage (09:30-18:16Z, 8.77 h, an external wait). Met the 18 h target only with the outage excluded; missed the 12 h ideal.** | GF-350's original build (12-03/04, earlier producer) is outside the window. Other waits not excluded: the Dev schema-gate grant (until 07:16Z) and queue and CI time. Scope grew from 4 to 13 tickets (9 mid-flight), so this isn't same-scope comparable to DKT-247. |
| Quality | not worse than DKT-247 | 12 exact-head reviews (+1 delta): **2 High, 10 Medium, 35 Low**, all fixed or recorded in one round (GF-243 got a delta review because its High was an authorization finding). Main went red 5 times after merges: 640d959e (the GF-586 product race), 8a78ba7b (the GF-582 legacy-vite class), 1af7335e (a GF-243 test teardown, GF-592), 9d0bd615 (the GF-590 two-tab layer) and 1ac7f056 (the GF-516 Rulebook Q2 flake on an agent-file PR). Each got at most one stopgap re-run and a tracked fix or Bug. Every Dev journey passed. | Two product defects were found by CI rather than review: GF-586 (a stale project name after a 404) and GF-590 (a tab chosen during load overwritten). Release verification found a third, GF-596 (focus lost after retry). |
| Throughput and scope creep | (DKT-290 signal) | **13 build tickets, 9 of them mid-flight (69%)**; about 0.9 tickets per hour excluding the outage (13 / 14.5 h). | The planned 4 tickets took the first ~5 h of work; the rest was reliability and release defects found by queue, main CI and release verification. |
| Weekly usage share | ≤15% | **unknown**: Docket has no same-week available-usage denominator. | Attributable usage (/api/usage/items, read 2026-12-10 03:2xZ): the GF-538 epic record $353.81 (8,581 turns), and the 13 tickets' records about $267. Whether the epic figure includes its children isn't verified, so the total is between $354 and $621. GF-304, GF-587 and GF-592 work by the GF-584 worker is partly under GF-584. The 7-day total across all projects was $2,643 at 12-09 21:40Z. |

## Mid-flight additions (with reasons)
GF-583, GF-586, GF-588, GF-592, GF-594 (defects found by queue or main CI); GF-596 (accessibility defect found by release verification); GF-304, GF-587 (infra defect: dev-server module serving flaked main); GF-590 (a product race, adopted from Deck because it reddens main in both modes). Two of these are real user-facing product bugs that review missed and CI found: GF-586 (an unavailable project's name restored after a 404) and GF-590 (a tab chosen during load overwritten). One more, GF-596 (focus lost after retry), was found by release verification. Filed outside the epic: GF-582, GF-584, GF-585, GF-589, GF-591, GF-593, GF-595 (UI review: GF-538, for the owner), DKT-355, DKT-356.

## Deferrals and known gaps
- No web lint rule exists in Gameflow, so freeze proofs can't include lint.
- GF-304 shipped without a DKT-288 freeze proof (reused worker, RAM limits).
- The return after sign-in isn't exercised on Dev (no free session account); it's covered by Namespace runs.
- The GF-589 spec runs on [legacy-vite] until Unsaved Work fixes it.
- GF-539's release waits for a production deploy.
- The GF-586 verifier used a public temp inbox and a temp password file (fixed; briefs now forbid both).

## Up to 5 lessons for Docket's process
1. **Pick epics by computed start gates.** GF-25 was assigned although GF-407 had owner hard blocks on 5 unreleased epics, and GF-538's Done needed a Dev migration grant nobody had requested (stuck 4 days). Before a producer is assigned, Docket's epic readiness should show blocked chains and every owner step the epic will hit (pending grants, flags, migrations). *Docket:* DKT-206 (live), DKT-351 owner-step batch (live), DKT-352 pre-approval (building).
2. **The freeze proof must include behaviour, not just placeholders.** Placeholder rule checks passed, yet GF-229 needed 3 path amendments and GF-304 exposed 4 built-mode races. Add a dependent-test sweep (selectors, copy, fixtures, flag state) and one full-suite run of a spike for UI or infra changes before dispatch. GF-243's sweep did this and caught a flag-off regression before any code.
3. **Engine gates must say exactly what fact is missing.** Hours went to hidden or misleading gates. A next_action should name the unmet fact and the call that satisfies it.
   - *All fixed in Docket and live in production:* release pins after owner-route releases (DKT-341); the RED/GREEN evidence-format hint (DKT-342); a stale GitHub sync outranking reported PR artifacts (DKT-346); session-bound claims blocking takeover (DKT-226); the hidden production-smoke release gate (DKT-350); a queue-failure signal (DKT-164); a planning document resetting scope_check (DKT-355); the epic move plus mid-flight reason in one call (DKT-356).
4. **Review protocol: "one review + one fix round" needs a delta check for High or authorization findings.** A check worded "review approves the exact head" can't honestly pass after an unreviewed fix round. A short delta review of the fix commits (GF-243) was cheap and honest. Also: a stale-base review inventory missed a spec (GF-304), and review should count specs on the rebased tree.
5. **Delivery reliability dominates elapsed time.** Main went red 5 times; the dev-server serving flake class (GF-582) ejected unrelated PRs repeatedly; Branch CI lacks a repeat input (every flake proof needed a throwaway branch, now GF-591); the Orca outage cost 8.8 h. Release-before-stop: the coordinator told the producer to stop GF-229's idle implementer to save RAM without first releasing its Docket claim, and the producer did. That left a held lead, which needed an owner-route release, which pinned status (DKT-341), which caused takeover churn on GF-229, GF-240, GF-583 and GF-350. Proposals: make main-CI reliability a standing P1 lane with an owner, add the repeat input, and release (or hand off) any worker's lead before stopping it.

## Process proposals for the owner (not applied)
**Gameflow Workflow notes:** filed as ONE proposal, afp_01M9EZRZ01YJN597G4G6Z0PXW3 (pending owner approval). To fit the 10,000-character Workflow limit it also trims three existing lines without changing their rules: the historical 'Existing planning tickets' line is shortened; the duplicate 'Plan on the epic... no child ticket starts until the owner makes the epic Ready' sentence is removed (Lifecycle already says it); and '*Solo mode* requires Solo mode: on' is removed (the Switches section states it).
- Freeze step: "Before dispatch, sweep dependent tests (selectors, copy, fixtures, flag state) and run one full-suite spike for UI or infra changes." Rationale: placeholder checks passed while GF-229 needed 3 path amendments and GF-304 hit 4 built-mode races.
- Review step: "After a fix round for a High or an authorization finding, a short independent delta review of the fix commits." Rationale: a check can't honestly say 'review approves the exact head' after an unreviewed fix.
- Accounts: "Dev journeys use the GAMEFLOW-105 synthetic aliases and Orca's browser; no public temp mail and no credential files." Rationale: one verifier used mail.tm and left a password file.
- Workers: "Release or hand off a lead before stopping a worker." Rationale: the GF-229 stop caused pin and takeover churn.

**Docket tickets:**
- DKT-355 and DKT-356: filed from this epic, now live.
- GF-591 (Gameflow, filed): a Branch CI repeat input. Rationale: every flake proof needed a throwaway branch.
- A standing main-CI reliability lane (owner decision). Rationale: 5 red mains and repeated ejections cost more than any ticket.
