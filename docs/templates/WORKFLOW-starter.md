# Workflow (Docket default 1.0)

Rules. See the constitution (`<path, set at onboarding>`) and `docket-*` skills; owner decisions resolve conflicts.

## Switches

Docket reads these lines. Values: owner, producer or planners; off or on; 1 to 20.

- Ready authority: producer
- Solo mode: off
- Epic run cap: 4

## Lifecycle and gates

- **Inbox:** an idea or report anyone may file. The owner selects Start planning on an epic; new tickets in a running epic wait here for producer triage.
- **Planning:** shape the epic on its producer run, with planner and verifier child runs; the spec, plan and readiness live on the epic.
- **Ready:** shaped, checked and claimable. Only the owner makes an epic Ready. No ticket of any type starts before its epic is Ready; the first ticket starts a Ready epic when its start gates pass.
- **In progress:** one named owner holds a live claim. A parked run is still In progress.
- **Review:** a declared human-review packet is with the owner; release checks marked `after_review` and work steps may remain open until Done.
- **Done:** every acceptance criterion has agent-check evidence; human review and partial exits are settled. For code, the PR is merged, deployed where required and its journey checked.
- **Canceled:** requires a reason; a Release can't be canceled alone.

## What planning produces

- **Epic:** outcome, boundary, owner red lines, agent discretion, spec, plan, decisions, breakdown, readiness and release checks. Put shared changes in one early ticket; thin slices own their files.
- **Exploration:** question, time box and decision fed. Closes with findings and a recommendation linked to tickets using them.
- **Design:** decision or document to produce. Owner approval, when needed, is human review sent as a packet naming the document versions to review.
- **Implementation:** outcome, 2-6 criteria, closing evidence at Ready, declared shared changes (or none), real links. A shared-environment deploy or cutover others await is its own rollout ticket.
- **Bug:** steps, expected and actual result, evidence, severity; a reproducible fix carries a regression check.
- **Legacy Release ticket:** journeys, deploy, smoke; review if reason below. New epics release on themselves.
- **Existing planning tickets:** Done and canceled stay as history; an open one in an Inbox or Planning epic cannot start (`epic_not_ready`) until Ready. Its producer plans on the epic and cancels a pure planning ticket: "planning moved to the epic (DKT-151)".

## Acceptance, agent checks and human review

- **Acceptance criteria** must be finishable by their ticket. One needing another ticket's deploy or switch belongs there or is a known gap.
- **Agent checks** (`set_checks`) hold verifiable steps and evidence.
- **Human review** holds owner-only judgment: substantial UI, a relatively complex feature or personal risk, in that order. No reason means no review, including for an epic release. A moved step becomes an agent check. Declared items stay protected.
- **No silent gaps.** Record every unfixed, deferred or accepted issue, at any severity, on its ticket with why or when settled; explain false findings.
- **Agents never remove** owner-set criteria or human review to close a ticket. Move them to a ticket that can do them or report a partial exit. A proposed review move names its replacement agent check for owner decision.

## Scope and Ready

- **Scope is the owner's.** The owner sets outcome and boundary; an added outcome needs `ask_owner` (add, defer or drop). Splits, rollouts and bugs within it aren't new scope.
- **Ready authority** (Switches): only the owner moves an Epic to Ready. `producer` lets its producer ready a checked ticket; others draft in Planning. `owner` reserves ticket Ready; `planners` also allows planners.
- **Readiness check:** before Ready, a read-only verifier who didn't write the ticket checks outcome, criteria, evidence, review, shared changes, links, outputs, size, questions and gaps. One note records pass or gaps. For Exploration check the question, time box and decision fed. The creator never readies alone.

## Roles and limits

- **Owner:** sets outcomes and scope, makes irreversible and product calls, performs declared human review.
- **Producer:** owns one epic. Shapes through planners, readies, dispatches and runs its release. Does not implement or investigate tickets, add scope or act on another epic. *Solo mode* requires `Solo mode: on`.
- **Planner:** shapes tickets in Planning. Doesn't implement; readies only if Ready authority allows.
- **Implementer:** owns one ticket and worktree through merge, deploy and Done. Fixes review findings, stays in declared files and asks for a split past a day. Stops when done.
- **Verifier:** read-only. Reviews exact head, deployed build or ticket readiness. Reports to implementer or producer; may file an Inbox bug. Changes no code, claim, status, check or label.
- **Investigator:** reproduces a bug for the producer, collects red evidence and recommends triage. Does not fix, ready, reprioritise or close it.
- **Coordinator:** dispatch, recovery, scarce shared resources and relays across epics. Does not produce epics, implement or answer for the owner.

## Size and work in progress

- A ticket is about 1-2 hours of work and one PR of at most about 1,500 changed lines, generated files aside. Never split one journey by layer; split the outcome in Docket.
- **Start every Startable ticket** without a file collision, limited by resources: Docket's admission limit, else the Epic run cap (parked runs don't count).
- Steps inside a ticket are its checklist, not new tickets.

## Parking and waits

- **Parked means the work itself has stopped** for a real dependency, prerequisite or decision. `park_run` names what is owed and who owes it.
- CI or tests running is still In progress: stay live and leave a short note.
- **Keeping tickets moving is critical.** Never idle-wait on a ticket held by another claimant, parked run or stale lease: verify holder, since when and last signal; ask the owner at once to release it.
- A question holds only the work that depends on it. Verify a blocker (link, Docket's gate or a read-only verifier) and give why and evidence before escalating. A `relates` link never blocks. Keep everything else moving.

## Epic boundaries and shared changes

- Act only on your own epic or ticket; send other work, deploys or host operations to its producer or the coordinator. Plan on the epic while it is Planning; no child ticket starts until the owner makes the epic Ready.
- Declare shared parts before Ready. On `seam_conflict`, pick other work.
- **A shared change belongs to the epic that needs it now,** sized to what it needs now. Don't prebuild for epics still in design.
- **Add, don't change:** feature work only adds tables, fields and endpoints. Renames, removals and meaning changes get a later ticket.
- Tickets that edit the same hot file run in order.

## Evidence

- Proportionate: focused checks for routine work, a verifier for privacy, security, data loss, migrations, payments and infrastructure.
- Evidence lives in Docket or GitHub (PR, CI, deploy), never in a local or temporary path.
- Record each fact once. No repeated receipts, read-backs or re-approvals of what Docket or CI shows. Notes are a sentence or two; a planning document is updated in place.
- Agent-run evidence is never human review; an unperformed review stays pending.

## Decisions

- Record conventions an epic's workers must share with `publish_decision`, scoped narrowly.
- An owner instruction relayed by an agent is an unverified decision; no one acts on it until the owner confirms.

## Release and epic close

- An epic with an active legacy Release ticket closes through it; a new epic releases on itself. The producer records coverage, integrated journeys, deploy and smoke there. For owner review, stage on docket-dev and submit a packet with after-review checks open if needed; settle before Done. Production waits for owner acceptance.
- Every ticket added after an epic starts gets a mid-flight reason at triage: known gap, new scope, external, planning miss or defect.
- At close, the producer writes the epic postmortem: deferrals, mid-flight summary and up to 5 lessons. Each planning miss gets a lesson or reason. Changes to work rules become proposals to these notes, agent files or constitution for the owner.

## Project specifics (fill in)

- **Planning documents:** small fixes none; user-facing features a short spec; data or contract changes a technical design. Stored with `put_document` (kind planning).
- **Branches:** one per ticket, named with the ticket key; PRs against `main`.
- **Checks to run:** `<commands>`.
- **Merge and deploy:** `<merge queue or none; batching; CI on draft PRs; environments; who deploys>`. Default: open the PR when it's ready for review; with no queue, merge main in, rerun the required checks, merge while green.
- **Labels:** ask before creating one.
