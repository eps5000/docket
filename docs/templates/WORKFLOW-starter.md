# Workflow (Docket default 1.0)

These are this project's rules for agents. Docket ships them as the default and the owner edits them; agents propose changes, the owner approves. Detail lives in the constitution (`<path, set at onboarding>`) and the `docket-*` skills. Where a skill says "if the project allows", these notes decide. The owner's current instructions and recorded owner decisions govern any conflict.

## Switches

Docket reads these lines; the rules below point here. Values: owner, producer or planners; off or on; 1 to 20.

- Ready authority: producer
- Solo mode: off
- Epic run cap: 4

## Lifecycle and gates

- **Inbox:** an idea or report. Anyone may file one. New tickets in a running epic land here and wait for the producer's triage.
- **Planning:** being shaped. It leaves only when its planning outputs exist and the readiness check has passed.
- **Ready:** shaped, checked and claimable. An epic starts only when every ticket in it, including its Release, is at least Ready.
- **In progress:** one named owner holds a live claim. A parked run is still In progress.
- **Review:** a packet for declared human review is with the owner. Agents do nothing else on it until the decision.
- **Done:** every acceptance criterion is met, with evidence on agent checks, and no human review is undecided. For code, the PR is merged and, where the project deploys, deployed and its journey checked. Partial exits are settled.
- **Canceled:** always with a reason. A Release can't be canceled on its own.

## What planning produces

- **Epic:** an outcome, a boundary (what's in, what's out), the owner's red lines, what agents may decide and do without asking, recorded decisions, a breakdown and a shaped Release. Put shared changes several tickets need in one early ticket of their own, then cut thin vertical slices that each own their files from start to finish.
- **Exploration:** the question, a time box and the decision it feeds. Closes with findings and a recommendation linked to the tickets that use them.
- **Design:** the decision or document to produce. If the owner must approve it, that's its human review, sent as a packet naming the document versions to review.
- **Implementation:** an outcome, 2-6 acceptance criteria, closing evidence named at Ready, shared changes declared (or none), real links only. A shared-environment deploy or cutover others wait on is its own ticket marked rollout.
- **Bug:** steps, expected and actual result, evidence and severity. The fix carries a regression check when the failure reproduces.
- **Release:** integrated journeys, deploy and smoke checks, and the owner's accept-or-defer item.

## Acceptance, agent checks and human review

- **Acceptance criteria** live on the ticket, and each must be finishable by that ticket. A criterion that needs another ticket's deploy or switch belongs on that ticket, or is named as a known gap.
- **Agent checks** (`set_checks`) hold everything an agent can verify, with evidence.
- **Human review** holds only what the owner must do personally: a product judgment, a walkthrough, a Release accept-or-defer choice. A step moved out of human review stays as an agent check. Each Release keeps its accept-or-defer item.
- **No silent gaps.** Anything a ticket, check or review leaves unfixed, deferred or knowingly accepted, at any severity, is recorded as a known gap on the ticket it affects. Each gap says why it's acceptable or when it will be settled. A finding judged not to be a real gap is still recorded, with the reason.
- **Agents never remove** owner-set acceptance criteria or human review items to close a ticket. Move the item to the ticket that can do it, or report a partial exit. To propose moving a human review item, name the agent check that replaces it and let the owner decide.

## Scope and Ready

- **Scope is the owner's.** The owner sets each epic's outcome and boundary. A ticket that adds an outcome outside that boundary needs the owner (`ask_owner`: add, defer or drop). Splits, the shared-changes ticket, rollouts and bugs within the outcome are not new scope.
- **Ready authority** (Switches): with `producer`, the epic's producer moves a ticket to Ready after the readiness check passes. Planners and other agents draft in Planning and add a note when a ticket is ready to check. With `owner`, only the owner moves work to Ready; with `planners`, planners may too. The owner may always move work.
- **Readiness check:** before Ready, a short read-only verifier that didn't write the ticket checks it: outcome, criteria each finishable here, closing evidence named, checks and human review in the right place, shared changes declared, real links, planning outputs for its type, size, no open owner question, known gaps listed. It returns pass or the list of gaps, recorded as one note. For an Exploration it checks only the question, time box and the decision it feeds. The ticket's creator never readies it alone.

## Roles and limits

- **Owner:** sets outcomes and scope, makes irreversible and product calls, performs human review, accepts or defers each Release.
- **Producer:** owns one epic. Shapes through planners, readies, dispatches, triages, integrates and runs the Release. Does not implement or investigate tickets in its epic, add scope, or act on another epic's tickets, deploys or Release. *Solo mode*, where the producer may work tickets itself because nothing can start agents, is on only when Switches says `Solo mode: on`.
- **Planner:** shapes tickets in Planning. Does not implement, and readies only if the Ready authority line says so.
- **Implementer:** one ticket, one claim, one worktree, through merge, deploy and Done. Fixes review findings on the same PR. Stays inside its declared files. If the ticket grows past about a day, asks the producer to split it in Docket rather than expanding it.
- **Verifier:** read-only. Reviews the exact head, the deployed build or a ticket's readiness. Reports to the implementer (to the producer for readiness and integrated checks) and may file a distinct defect as an Inbox bug. Changes no code, claim, status, check or label.
- **Investigator:** reproduces a bug for the producer, collects red evidence and recommends triage. Does not fix, ready, reprioritise or close it.
- **Coordinator:** dispatch, recovery, scarce shared resources and relays across epics. Does not produce epics, implement or answer for the owner.

## Size and work in progress

- A ticket is about 1-2 hours of hands-on work and one PR of at most about 1,500 changed lines, not counting generated files. Don't split one journey by layer to look parallel; split the outcome in Docket.
- **Start every Startable ticket** whose files don't collide with active work. The only limit is resources: Docket's run admission limit when it reports one, otherwise at most 4 active runs per epic (parked ones don't count), set by Switches' Epic run cap.
- Steps inside a ticket are its checklist, not new tickets.

## Parking and waits

- **Parked means the work itself has stopped** for a real dependency, prerequisite or decision. `park_run` names what is owed and who owes it.
- CI or tests running, and reviewing their results, is still In progress: stay live and leave a short note.
- A question holds only the work that depends on it. Keep everything else moving.

## Epic boundaries and shared changes

- Act only on your own epic. Work, deploys or host operations for another epic go to its producer or the coordinator.
- Declare shared parts before Ready. On `seam_conflict`, pick other work.
- **A shared change belongs to the epic that needs it now,** sized to what it needs now. Don't prebuild for epics still in design.
- **Add, don't change:** feature work only adds tables, fields and endpoints. Renames, removals and meaning changes get their own later ticket.
- Tickets that edit the same hot file run in order.

## Evidence

- Proportionate to the stakes: focused checks for routine work, a verifier for privacy, security, data loss, migrations, payments and infrastructure.
- Evidence lives in Docket (checks, notes, documents) or GitHub (PR, CI, deploy), never in a local or temporary path.
- Record each fact once. No repeated receipts, read-backs or re-approvals of what Docket or CI already shows. Notes are a sentence or two; a planning document is updated in place.
- Agent-run evidence is never human review. An unperformed review stays pending until the owner decides.

## Decisions

- Record conventions an epic's workers must share with `publish_decision`, scoped narrowly.
- An owner instruction relayed through an agent is recorded as a decision, saying it was relayed, before anyone acts on it; the owner confirms it.

## Release and epic close

- Every epic has one Release. It does no new feature work. It owns integrated checks, deploy and evidence, and its accept-or-defer item stays with the owner.
- Every ticket added after an epic starts gets a mid-flight reason at triage: known gap, new scope, external, planning miss or defect.
- At close, the producer writes the epic postmortem: what was deferred, the mid-flight summary, and up to 5 lessons. Each planning miss gets a lesson or a reason why not. A lesson that should change how work runs becomes a proposed change to these notes, the agent files or the constitution, for the owner.

## Project specifics (fill in)

- **Planning documents:** small fixes none; user-facing features a short spec; data or contract changes a technical design. Stored with `put_document` (kind planning).
- **Branches:** one per ticket, named with the ticket key; PRs against `main`.
- **Checks to run:** `<commands>`.
- **Merge and deploy:** `<merge queue or none; batching; CI on draft PRs; environments; who deploys>`. Default: open the PR when it's ready for review; with no queue, merge main in, rerun the required checks, merge while green.
- **Labels:** ask before creating one.
