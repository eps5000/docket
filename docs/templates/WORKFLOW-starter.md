# Workflow (Docket default 1.2)

Rules. See the constitution (`<path, set at onboarding>`) and `docket-*` skills; owner decisions resolve conflicts.

## Switches

Docket reads these lines. Values: owner, producer or planners; off or on; 1 to 20.

- Ready authority: producer
- Solo mode: off
- Epic run cap: 4

## Lifecycle and gates

- **Inbox:** an idea or report anyone may file. The owner starts epic planning; new tickets in a running epic await producer triage.
- **Planning:** on the epic producer run, Clarify always asks the owner; the owner confirms outcomes. Shape spec, plan and prototype for one approval, then break down and verify tickets. Docket computes the next_action.
- **Ready:** shaped, checked and claimable. Docket moves the epic and Build tickets together after verification. No ticket starts before the epic is Ready; the first claim starts Build.
- **In progress:** one named owner holds a live claim. A parked run is still In progress.
- **Review:** a review packet is with the owner; checks marked `after_review` and work steps may remain open until Done.
- **Done:** every acceptance criterion has agent-check evidence on the review environment or a disposable instance; human review and partial exits are settled. For code, the PR is merged and its journey checked. Production never holds Done. The epic postmortem follows after Done.
- **Canceled:** requires a reason; a Release can't be canceled alone.

## What planning produces

- **Epic:** outcome, boundary, owner red lines, agent discretion, spec, plan and prototype set, decisions, breakdown, readiness and release checks. Put shared changes in one early ticket; thin slices own their files.
- **Exploration:** question, time box and decision fed. Closes with findings and a recommendation linked to tickets using them.
- **Design:** decision or document to produce. Owner approval, when needed, is human review sent as a packet naming the document versions to review.
- **Implementation:** outcome, 2-6 criteria, closing evidence at Ready, shared changes (or none), links. A shared-environment deploy others await is its own rollout ticket.
- **Bug:** steps, expected and actual result, evidence, severity; a reproducible fix carries a regression check.
- **Legacy Release ticket:** integrated journeys and review-environment checks; review if needed. New epics release on themselves.
- **Existing planning tickets:** preserve history; an open one waits for epic Ready (`epic_not_ready`).

## Acceptance, agent checks and human review

- **Acceptance criteria** finish on a review environment or disposable instance. No ticket or epic depends on a production version, even under approved plans.
- **Agent checks** (`set_checks`) hold verifiable steps and evidence.
- **Human review** holds owner-only judgment: substantial UI, complex feature or personal risk, in that order. No reason means no review, including for an epic release. A moved step becomes an agent check. Declared items stay protected.
- **No silent gaps.** Record unfixed, deferred or accepted issues on their ticket with why or when settled; explain false findings.
- **Agents never remove** owner-set criteria or human review to close a ticket. Move them to a ticket that can do them or report a partial exit. A proposed review move names its replacement agent check for owner decision.

## Scope and Ready

- **Scope is the owner's.** During Build, a verifier checks a non-bug ticket against the approved design's letter, spirit, clarity, pain and future options. A reversible addition within its letter and spirit proceeds; a failure reaches the owner (add, defer or drop). Bugs skip the scope test: the producer writes them up and dispatches an implementer, never fixes them.
- **Ready authority** (Switches): for standalone tickets, `producer` lets its producer ready a checked ticket; `owner` reserves Ready; `planners` also allows planners. Docket owns epic-member transitions.
- **Readiness check:** a read-only verifier who didn't write the ticket checks outcome, criteria, evidence, review, shared changes, links, outputs, size, questions and gaps. Record pass or gaps. For Exploration check question, time box and decision fed. The creator does not ready alone.

## Roles and limits

- **Owner:** sets outcomes and scope, makes irreversible and product calls, performs declared human review.
- **Producer:** owns one epic. Shapes through planners, dispatches and runs its release. Does not implement or investigate tickets, add scope or act on another epic. *Solo mode* needs `Solo mode: on`.
- **Planner:** shapes tickets in Planning. Doesn't implement; readies only if Ready authority allows.
- **Implementer:** owns one ticket and worktree through merge, deploy and Done. Fixes review findings, stays in declared files and asks for a split past a day. Within the approved plan, decide reversible Build choices without asking.
- **Verifier:** read-only. Reviews exact head, deployed build or ticket readiness. Reports to implementer or producer; may file an Inbox bug. Changes no code, claim, status, check or label.
- **Investigator:** reproduces a bug for the producer, collects red evidence and recommends triage. Does not fix, ready, reprioritise or close it.
- **Coordinator:** dispatch, recovery, shared resources and relays across epics. Does not produce epics, implement or answer for the owner.

## Size and work in progress

- A ticket is about 1-2 hours of work and one PR of at most about 1,500 changed lines, generated files aside. Never split one journey by layer; split the outcome in Docket.
- **Start every Startable ticket** without a file collision, limited by resources: Docket's admission limit, else the Epic run cap (parked runs don't count).
- Steps inside a ticket are its checklist, not new tickets.

## Parking and waits

- **Parked means work stopped** for a real dependency or decision. `park_run` names what is owed and who owes it.
- CI or tests running is still In progress: stay live. Producer loop: `docket-wait`, then `get_context` with `known`.
- **Keeping tickets moving is critical.** Never idle-wait on another claim or stale lease: verify its holder and last signal, then follow Docket's recovery action.
- A question holds only the work that depends on it. Verify a blocker (link, Docket's gate or a read-only verifier) and give why and evidence before escalating. A `relates` link never blocks. Keep everything else moving.

## Epic boundaries and shared changes

- Act only on your epic or ticket; route other work to its producer or coordinator. Plan on the epic while Planning; Docket readies the epic and tickets after approval and verification.
- Declare shared parts before Ready. On `seam_conflict`, pick other work.
- **A shared change belongs to the epic that needs it now,** not epics still in design.
- **Add, don't change:** feature work only adds tables, fields and endpoints. Renames, removals and meaning changes get a later ticket.
- Tickets that edit the same hot file run in order.

## Evidence

- Proportionate: focused checks for routine work, a verifier for privacy, security, data loss, migrations, payments and infrastructure.
- Evidence lives in Docket or GitHub (PR, CI, deploy), never in a local or temporary path.
- Record each fact once. No repeated receipts or re-approvals. Notes are short; planning documents update in place. Agents do not move engine-owned statuses: on `engine_owned`, read `workflow_state.next_action`.
- Agent-run evidence is never human review; an unperformed review stays pending.

## Decisions

- Record conventions an epic's workers must share with `publish_decision`, scoped narrowly.
- A relayed owner instruction stays unverified until the owner confirms it.

## Release and epic close

- An epic with a legacy Release closes through it; a new epic releases on itself. Record integrated journeys on the Workflow review environment or a disposable instance. For owner review, submit a packet; after-review checks remain open until Done. No agent asks for production testing or a release decision. The owner updates production; report failure and file later defects as new Bugs.
- Every ticket added after Build starts gets a mid-flight reason. Owner questions during Build are tagged `planning_gap` or `execution_miss`.
- After Done, the producer writes the epic postmortem: deferrals, mid-flight summary and up to 5 lessons. Each planning miss gets a lesson or reason. Rule lessons become proposals.

## Project specifics (fill in)

- **Planning documents:** small fixes none; features a short spec; data or contract changes a technical design. Stored with `put_document` (kind planning).
- **Branches:** one per ticket, named with the ticket key; PRs against `main`.
- **Checks to run:** `<commands>`.
- **Merge and deploy:** `<merge queue or none; batching; CI on draft PRs; environments; who deploys>`. Open PRs for review; without a queue, merge main, rerun checks and merge green.
- **Labels:** ask before creating one.
