# Workflow (Docket default 1.0)

Project rules for agents. The owner edits them and approves agent proposals. Detail: the constitution (`<path, set at onboarding>`) and `docket-*` skills. Current owner instructions and recorded decisions resolve conflicts.

## Switches

Docket reads these lines. Values: owner, producer or planners; off or on; 1 to 20.

- Ready authority: producer
- Solo mode: off
- Epic run cap: 4

## Lifecycle and gates

- **Inbox:** an idea or report anyone may file. New tickets in a running epic wait here for producer triage.
- **Planning:** shaping; leaves when planning outputs exist and the readiness check passes.
- **Ready:** shaped, checked and claimable. An epic starts when all tickets, including its Release, are at least Ready.
- **In progress:** one named owner holds a live claim. A parked run is still In progress.
- **Review:** a declared human-review packet is with the owner; agents wait for the decision.
- **Done:** every acceptance criterion is met, with evidence on agent checks, and no human review is undecided. For code, the PR is merged and, where the project deploys, deployed and its journey checked. Partial exits are settled.
- **Canceled:** requires a reason; a Release can't be canceled alone.

## What planning produces

- **Epic:** outcome, in/out boundary, owner red lines, agent discretion, decisions, breakdown and shaped Release. Put shared changes in one early ticket; thin slices own their files end to end.
- **Exploration:** question, time box and decision fed. Closes with findings and a recommendation linked to tickets using them.
- **Design:** decision or document to produce. Owner approval, when needed, is human review sent as a packet naming the document versions to review.
- **Implementation:** outcome, 2-6 criteria, closing evidence at Ready, declared shared changes (or none), real links. A shared-environment deploy or cutover others await is its own rollout ticket.
- **Bug:** steps, expected and actual result, evidence, severity; a reproducible fix carries a regression check.
- **Release:** journeys, deploy, smoke; review if reason below.

## Acceptance, agent checks and human review

- **Acceptance criteria** must be finishable by their ticket. One needing another ticket's deploy or switch belongs there or is a known gap.
- **Agent checks** (`set_checks`) hold verifiable steps and evidence.
- **Human review** holds owner-only judgment. Use it for substantial UI (owner needs to feel the journey; not a small copy/style fix), a relatively complex feature (owner must judge the whole behavior; not many straightforward tickets), or personal risk (owner must decide the consequence; not agent-verifiable risk). If several fit, record the first in that order. No reason means no review, including for a Release. A moved step becomes an agent check. Declared items stay protected.
- **No silent gaps.** Record every unfixed, deferred or accepted issue, at any severity, on its ticket with why or when settled. Record false findings with the reason.
- **Agents never remove** owner-set criteria or human review to close a ticket. Move them to a ticket that can do them or report a partial exit. A proposed review move names its replacement agent check for owner decision.

## Scope and Ready

- **Scope is the owner's.** The owner sets outcome and boundary; an added outcome needs `ask_owner` (add, defer or drop). Splits, rollouts and bugs within it aren't new scope.
- **Ready authority** (Switches): `producer` lets the producer ready a checked ticket; others draft in Planning. `owner` reserves Ready; `planners` also allows planners. The owner may always move work.
- **Readiness check:** before Ready, a read-only verifier who didn't write the ticket checks outcome, criteria, evidence, review, shared changes, links, outputs, size, questions and gaps. One note records pass or gaps. For Exploration check the question, time box and decision fed. The creator never readies alone.

## Roles and limits

- **Owner:** sets outcomes and scope, makes irreversible and product calls, performs declared human review.
- **Producer:** owns one epic. Shapes through planners, readies, dispatches, triages, integrates and runs the Release. Does not implement or investigate its epic's tickets, add scope, or act on another epic. *Solo mode*, where it works tickets because no agent can start, requires `Solo mode: on`.
- **Planner:** shapes tickets in Planning. Doesn't implement; readies only if Ready authority allows.
- **Implementer:** one ticket, one claim, one worktree, through merge, deploy and Done. Fixes review findings on the same PR. Stays in declared files; asks for a split if work grows past a day.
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
- A question holds only the work that depends on it. Before escalating a blocker, verify the link and reason, Docket's actual gate, or a read-only verifier; state why it blocks with evidence. A `relates` link never blocks. Keep everything else moving.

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

- Every epic has one Release. It does no new feature work. It owns integrated checks, deploy and evidence. When review is declared, stage the candidate on docket-dev before the packet; production waits for owner acceptance.
- Every ticket added after an epic starts gets a mid-flight reason at triage: known gap, new scope, external, planning miss or defect.
- At close, the producer writes the epic postmortem: what was deferred, the mid-flight summary, and up to 5 lessons. Each planning miss gets a lesson or a reason why not. A lesson that should change how work runs becomes a proposed change to these notes, the agent files or the constitution, for the owner.

## Project specifics (fill in)

- **Planning documents:** small fixes none; user-facing features a short spec; data or contract changes a technical design. Stored with `put_document` (kind planning).
- **Branches:** one per ticket, named with the ticket key; PRs against `main`.
- **Checks to run:** `<commands>`.
- **Merge and deploy:** `<merge queue or none; batching; CI on draft PRs; environments; who deploys>`. Default: open the PR when it's ready for review; with no queue, merge main in, rerun the required checks, merge while green.
- **Labels:** ask before creating one.
