# Transition register

Every move on the [workflow map](docket-workflow.drawio), numbered to match it. Step 3.4 here is box 3.4 on page 3. Traced from main at `ea65f99c` on 2026-12-13.

Each move says who acts, what must be true first, what it clears or records, what happens if that is forgotten, and who can unlock it. Page 1 is a summary of pages 2 to 8, so it has no rows of its own.

## Page 2 Planning

### 2.1 Idea

**Inbox / idea → Planning / requested**

- **Who and what starts it:** Owner. Owner clicks Start planning (POST /api/items/:id/planning-request)
- **Must be true first:** Epic is in Inbox or Planning and not archived; No active lead; No request already waiting; Owner browser, not a script or agent
- **Clears or records:** Stores the request with the owner note; Records epic.planning\_requested; Moves the epic to Planning in the same write; Queues a turn for the project chat agent, if one is chosen
- **If forgotten:** The epic stays an idea in Inbox and no agent may start it. After the click, if no producer is running, it sits at "requested" waiting for a producer.
- **Who can unlock it:** Only the owner. Only the owner can start planning; agents are refused (engine\_owned). The owner can withdraw the request until a producer picks it up.
- **Source:** `server/src/domain/epic-planning.ts:639-706`, `server/src/domain/epic-planning.ts:708-731`, `server/src/domain/workflow/transitions.ts:34-42`, `shared/src/workflow/definition.ts:300`

### 2.2 Planning requested

**Planning / requested → Planning / idea (status stays Planning)**

- **Who and what starts it:** Owner. Owner withdraws the request from the epic page
- **Must be true first:** No producer has picked the request up
- **Clears or records:** Marks the request withdrawn; Cancels the queued chat turn
- **If forgotten:** The epic keeps status Planning while the workflow says "idea", because Docket never moves Planning back to Inbox by itself.
- **Who can unlock it:** Only the owner. Owner clicks Start planning again, or cancels the epic. Undo of the original request also restores Inbox.
- **Source:** `server/src/domain/epic-planning.ts:708-731`, `server/src/domain/workflow/transitions.ts:246`

**Planning / requested → Planning / clarify**

- **Who and what starts it:** Producer. Producer claims the epic (claim\_lead)
- **Must be true first:** Epic has no parent and is in Planning, Ready or In progress; No other open lead; Project not paused
- **Clears or records:** Opens the lead run; Marks the request picked up; Sets the recorded producer when the claim names one
- **If forgotten:** Nobody plans the epic; the owner sees "waiting for a producer".
- **Who can unlock it:** An agent. Any producer may claim. If the holder disappears, its lease ends (lease sweep every 15 seconds once the lease has run out) and the epic can be claimed again.
- **Source:** `server/src/domain/runs.ts:1238-1494`, `server/src/domain/runs.ts:1419`, `server/src/domain/epic-planning.ts:127-142`, `shared/src/workflow/definition.ts:292-299`, `server/src/domain/workflow/facts.ts:923-925`, `server/src/jobs/sweeper.ts:84-141`

### 2.3 Clarify outcomes

**Planning / clarify (planner next) → Planning / clarify (owner next)**

- **Who and what starts it:** Planner. Planner asks the owner to confirm outcomes (ask\_owner with form confirm\_outcomes)
- **Must be true first:** No other open question on the epic; Previous answer has been read; Asked from the session or run that holds the work
- **Clears or records:** Opens the question; Adds an outcome row to the planning approval record; Run shows "needs input"
- **If forgotten:** The planning set cannot be submitted (clarify\_incomplete); the epic stays in clarify.
- **Who can unlock it:** Only the owner. Owner answers in Needs You.
- **Source:** `server/src/domain/messages.ts:616-868`, `server/src/domain/workflow/planning-approval.ts:390-423`, `server/src/domain/workflow/planning-approval.ts:479-504`, `shared/src/workflow/definition.ts:292-298`

### 2.4 Outcomes right?

**Planning / clarify → Planning / shaping**

- **Who and what starts it:** Owner. Owner answers "Confirm outcomes"
- **Must be true first:** The question is still open
- **Clears or records:** Records an owner decision on the epic; Marks the outcome row approved
- **If forgotten:** The epic waits on the owner in Needs You.
- **Who can unlock it:** Only the owner. Owner answers. "Request changes" keeps it in clarify for the planner to ask again.
- **Source:** `server/src/domain/workflow/planning-approval.ts:534-591`, `shared/src/workflow/definition.ts:281-290`

### 2.5 Write spec, plan and prototype

**Planning / shaping → Planning / awaiting approval**

- **Who and what starts it:** Planner. Planner asks the owner to approve the set (ask\_owner with form approve\_planning\_set)
- **Must be true first:** Outcomes confirmed; spec.md and plan.md exist; The versions named are the current ones; No other open question on the epic
- **Clears or records:** Pins the exact document versions; Adds a set row to the planning approval record; Opens the owner question
- **If forgotten:** The planner finished writing but the owner is never asked; the epic stays in shaping.
- **Who can unlock it:** An agent. Any planner or producer with the epic can submit. Nothing submits automatically.
- **Source:** `server/src/domain/workflow/planning-approval.ts:390-423`, `server/src/domain/workflow/planning-approval.ts:479-504`, `shared/src/workflow/definition.ts:273-279`

### 2.6 Approve the set?

**Planning / awaiting approval → Planning / breakdown (or verify, or Ready if tickets already passed)**

- **Who and what starts it:** Owner. Owner answers "Approve planning set"
- **Must be true first:** The pinned versions are still the latest
- **Clears or records:** Records the owner decision that pins the documents; Marks the set approved; Protects spec, plan and prototypes from ordinary agent edits
- **If forgotten:** Planning stops and the epic shows "Approve the current spec, plan and prototype".
- **Who can unlock it:** Only the owner. Owner answers. Docket does not move the status in the answer itself; the catch-up job does it on its next pass (every 5 minutes) if the tickets had already passed verification.
- **Source:** `server/src/domain/workflow/planning-approval.ts:534-591`, `server/src/domain/workflow/planning-approval.ts:360-387`, `server/src/domain/messages.ts:870-980`, `server/src/jobs/workflow-reconcile.ts:65-98`, `shared/src/workflow/definition.ts:264-271`, `server/tests/contract/dkt247-planning-approval.test.ts:444`

**Planning / awaiting approval → Planning / shaping**

- **Who and what starts it:** Owner. Owner answers "Request changes"
- **Must be true first:** The question is open
- **Clears or records:** Marks the set "changes requested"; Keeps the owner note on the answer
- **If forgotten:** The planner never learns of the answer and nothing moves.
- **Who can unlock it:** An agent. Planner reads the answer with get\_context or check\_inbox, revises and submits again.
- **Source:** `server/src/domain/workflow/planning-approval.ts:561-567`, `server/src/domain/workflow/planning-approval.ts:144`, `shared/src/workflow/definition.ts:281-290`, `server/tests/contract/dkt247-planning-approval.test.ts:1419`

**Planning / breakdown or verify → Planning / awaiting approval**

- **Who and what starts it:** Planner. A planner saves a new version of an approved document (put\_document with reopen\_approval and a reason)
- **Must be true first:** reopen\_approval: true and a reason; otherwise the write is refused
- **Clears or records:** Marks the approval invalid; Records the reason and changed lines for the next request
- **If forgotten:** The owner is shown as next but has no question to answer until the planner asks again.
- **Who can unlock it:** An agent. Planner submits the new versions with ask\_owner; then the owner approves.
- **Source:** `server/src/domain/workflow/planning-approval.ts:360-387`, `server/src/domain/workflow/planning-approval.ts:426-476`, `server/src/domain/documents.ts:235-329`, `server/tests/contract/dkt247-planning-approval.test.ts:596`, `server/tests/contract/dkt247-planning-approval.test.ts:273`

**In progress / building → In progress / building (owner wait shown)**

- **Who and what starts it:** Docket. An approved document changes after Build started
- **Must be true first:** reopen\_approval and reason
- **Clears or records:** Marks the approval invalid; Adds an owner-wait flag; Build carries on
- **If forgotten:** Build continues against a design the owner has not approved, with a flag on the epic.
- **Who can unlock it:** An agent. Producer asks the owner to approve the new versions; the answer clears the flag. Release does not check it.
- **Source:** `server/src/domain/workflow/planning-approval.ts:64-74`, `server/src/domain/workflow/planning-approval.ts:426-476`, `shared/src/workflow/definition.ts:80-84`, `server/tests/contract/dkt247-planning-approval.test.ts:1291`, `server/tests/contract/dkt247-planning-approval.test.ts:1315`

### 2.7 Split into tickets

**Planning / breakdown → Planning / verify**

- **Who and what starts it:** Planner. Planner creates and shapes the Build tickets (create\_item, update\_item)
- **Must be true first:** Planning set approval is current; At least one Build ticket, and every ticket has its outcome, acceptance and declarations
- **Clears or records:** Tickets are stored on the epic; workplan.md can change freely; it is not part of the approval
- **If forgotten:** The epic stays in breakdown until every ticket is fully shaped.
- **Who can unlock it:** An agent. Planner finishes shaping; the state is recomputed on every read.
- **Source:** `shared/src/workflow/definition.ts:256-271`, `server/src/domain/epic-planning.ts:193-444`, `server/src/domain/workflow/planning-approval.ts:360-387`

### 2.8 Independent check

**Planning / verify → Ready / approved**

- **Who and what starts it:** Verifier. Independent verifier records a readiness pass covering every ticket (set\_checks / readiness evidence)
- **Must be true first:** Verifier is a child run on the epic with a different session from the producer; Every ticket is covered by the pass; No open owner question; No planning or ticket change since the pass; Every ticket has an estimate and its shared-change declarations
- **Clears or records:** Moves the epic and its Build tickets to Ready together; Stores the Ready baseline; Clears any request to shape
- **If forgotten:** The epic stays in verify and no ticket can be claimed.
- **Who can unlock it:** An agent. Run a new independent verifier. If the pass exists but the move was missed, the catch-up job retries every 5 minutes.
- **Source:** `server/src/domain/epic-planning.ts:299-319`, `server/src/domain/epic-readiness.ts:614-649`, `server/src/domain/workflow/transitions.ts:263-269`, `shared/src/workflow/definition.ts:240-247`, `server/src/jobs/workflow-reconcile.ts:16-63`, `server/tests/contract/dkt247-planning-approval.test.ts:376`

### 2.9 Every ticket ready?

**Planning / verify → Planning / verify (unchanged)**

- **Who and what starts it:** Verifier. Verifier records gaps instead of a pass
- **Must be true first:** Same independence rule as a pass
- **Clears or records:** Stores the gaps on the epic
- **If forgotten:** State still says the verifier is next although the planner must first fix the gaps.
- **Who can unlock it:** An agent. Producer reads the result and sends the planner back, then verifies again. No automatic hand-back to the planner.
- **Source:** `server/src/domain/epic-planning.ts:320-361`, `shared/src/workflow/definition.ts:256-263`

**Planning / verify with gaps → Ready / approved**

- **Who and what starts it:** Owner. Owner moves the epic to Ready with the known gaps (approve\_gaps on the item page or a ready-with-gaps answer)
- **Must be true first:** Gaps are recorded; Owner confirms them
- **Clears or records:** Records the owner approval of the gaps; Runs the normal Ready checks
- **If forgotten:** The epic waits until the gaps are shaped instead.
- **Who can unlock it:** Only the owner. Owner moves it, or agents shape the gaps and verify again.
- **Source:** `server/src/domain/epic-readiness.ts:406-479`, `server/src/domain/items.ts:1015-1023`

Also here: Planning / verify → Ready / approved (under 2.8).

### 2.10 Move epic and tickets together

Also here: Planning / verify → Ready / approved (under 2.8); Planning / verify with gaps → Ready / approved (under 2.9); shaped (Planning) → claimable or waiting\_on\_dependency (Ready) (under 3.1).

### 2.11 Ready to build

**Ready / approved → Planning / awaiting approval or verify**

- **Who and what starts it:** Docket. Approval or verification stops being current while nobody has started a ticket
- **Must be true first:** Approved document changed, or a ticket or planning question changed after the pass; No Build ticket has been claimed
- **Clears or records:** Epic goes back to Planning; children keep their own statuses; Workflow event records why
- **If forgotten:** Tickets look Ready but claims are refused with epic\_not\_ready.
- **Who can unlock it:** Docket, on its own. Catch-up job moves the status within about 5 minutes. Getting back to Ready then needs the planner, the owner (if documents changed) and a new verifier.
- **Source:** `shared/src/workflow/definition.ts:240-279`, `server/src/domain/workflow/facts.ts:955-973`, `server/src/domain/readiness.ts:380-410`, `server/src/jobs/workflow-reconcile.ts:65-98`, `server/src/domain/epic-readiness.ts:614-649`

**Ready / approved → In progress / building**

- **Who and what starts it:** Implementer. First Build ticket is claimed (claim\_lead on the ticket)
- **Must be true first:** Epic has a held lead claim (open, needs input or parked); Epic is Ready or building; Ticket is Ready and not blocked
- **Clears or records:** Moves epic and ticket to In progress in the claim write
- **If forgotten:** Tickets are refused until a producer holds the epic, even though the epic is Ready.
- **Who can unlock it:** An agent. A producer claims the epic first, then the ticket can be claimed.
- **Source:** `server/src/domain/runs.ts:1345-1359`, `server/src/domain/parent-claims.ts:6-18`, `server/src/domain/runs.ts:1453-1461`, `shared/src/workflow/definition.ts:228-239`

### 2.12 Epic sent back to Planning

**Ready, In progress or Review → Planning (owner-held)**

- **Who and what starts it:** Owner. Owner sends the epic back to Planning from the item page (PATCH status planning)
- **Must be true first:** Owner only once In progress or Review (agents may move Ready to Planning)
- **Clears or records:** Ends the epic lead and its child runs; Withdraws an open packet and returns its review items; Clears known-gap approval; Sets an owner hold (status pin) at Planning when Docket would compute another status; Does NOT invalidate the planning approval, end ticket runs, change the producer label or remove the promotion record
- **If forgotten:** Without the lead and packet cleanup the old producer would still hold it. The hold that is set is never removed automatically (see failure owner-hold-after-send-back).
- **Who can unlock it:** Only the owner. Owner later moves the epic to Ready, or clears the hold (DELETE /api/items/:id/status-pin).
- **Source:** `server/src/domain/items.ts:1024-1066`, `server/src/domain/items.ts:1207-1232`, `server/src/domain/workflow/transitions.ts:51-81`, `server/src/domain/runs.ts:145-190`, `server/src/domain/runs.ts:228-261`, `server/tests/contract/dkt233-back-to-planning.test.ts:105`

**Any status with an owner hold → The status Docket computes**

- **Who and what starts it:** Owner. Owner clears the status hold (DELETE /api/items/:id/status-pin)
- **Must be true first:** Epic has a hold
- **Clears or records:** Removes the hold and any historical disagreement marker; Recomputes the status at once
- **If forgotten:** Docket never moves the epic, however much work finishes.
- **Who can unlock it:** Only the owner. Only the owner. The catch-up job skips held items.
- **Source:** `server/src/domain/items.ts:1207-1232`, `server/src/domain/workflow/transitions.ts:233`, `server/src/jobs/workflow-reconcile.ts:16-63`, `server/tests/contract/dkt247-transitions-release.test.ts:1079`

### 2.13 Approval decision withdrawn or replaced

An owner or planner replaces or withdraws the recorded approval decision. Nothing is cleared or announced; see F2.12.

### 2.14 Project paused

**Any open epic → Same status, no new claims**

- **Who and what starts it:** Owner. Owner pauses the project (a project-wide decision)
- **Must be true first:** There is no pause for one epic, only for the project
- **Clears or records:** New claims and resumes are refused with project\_paused; Parked runs are held by the pause; Reads, notes, commits, releasing and finishing still work
- **If forgotten:** Agents keep claiming work.
- **Who can unlock it:** Only the owner. Owner resumes the project (withdraws the pause decision).
- **Source:** `server/src/domain/project-pause.ts:1-14`, `server/src/domain/runs.ts:1242`

### 2.15 Epic canceled

**Any open epic → Canceled**

- **Who and what starts it:** Owner. Owner cancels, or an agent cancels with a reason (set\_status canceled)
- **Must be true first:** All Build tickets are Done or canceled; A reason when an agent does it
- **Clears or records:** Ends the lead and child runs; Withdraws the open packet; Withdraws open questions and ends shared-change leases; Cancels a legacy Release ticket with it; Leaves the planning approval, producer label and promotion record as history
- **If forgotten:** With open tickets the cancel is refused and lists them.
- **Who can unlock it:** Docket, on its own. Cleanup is in the same write. Remaining resources show as a producer task until they are cleared. Canceled cannot be reopened; undo works for an owner cancel but does not restore runs.
- **Source:** `server/src/domain/items.ts:1418-1428`, `server/src/domain/items.ts:1440-1502`, `server/src/domain/items.ts:1558-1566`, `server/src/domain/workflow/facts.ts:1111-1128`, `server/src/domain/closed-questions.ts:11-41`, `shared/src/workflow/definition.ts:85-105`

### 2.16 Epic from before approvals existed

**Planning (epic created before planning approval existed) → Ready / approved**

- **Who and what starts it:** Owner. Old-style planning: verifier passes first, then the owner moves the epic to Ready
- **Must be true first:** Epic is in the recorded legacy group and has no planning approval rows; A current verifier pass
- **Clears or records:** Owner move is recorded as usual
- **If forgotten:** The epic waits at "Review the existing planning verification"; an engine pass alone never readies it.
- **Who can unlock it:** Only the owner. Owner moves it to Ready, or the planner submits a planning set, which puts it on the normal path.
- **Source:** `shared/src/workflow/definition.ts:248-263`, `server/src/domain/workflow/facts.ts:919-922`, `server/tests/contract/dkt247-planning-approval.test.ts:619`, `server/tests/contract/dkt247-planning-approval.test.ts:780`

**Epic already past Planning at the cut-over → Same stage, kept as a minimum**

- **Who and what starts it:** Docket. Docket keeps old epics at their stage instead of demanding planning records
- **Must be true first:** Epic is on the grandfathered list
- **Clears or records:** Treats planning as done; Catch-up job skips these epics; they move only when something happens to them
- **If forgotten:** A missed move is not corrected by the 5-minute job.
- **Who can unlock it:** Only the owner. Any event on the epic recomputes it; or the owner clears a hold.
- **Source:** `server/src/domain/workflow/engine.ts:99-122`, `server/src/jobs/workflow-reconcile.ts:33`, `server/src/domain/workflow/cutover.ts:46-62`

## Page 3 Ticket build

### 3.1 Shaped, waits for its epic

**shaped (Planning) → claimable or waiting\_on\_dependency (Ready)**

- **Who and what starts it:** Docket. The epic readiness pass moves the epic and its tickets to Ready
- **Must be true first:** Epic is Ready or In progress; Open known gaps are approved by the owner; Implementation and Bug tickets have a build, review and land estimate; Required shared parts are declared; A Bug names its regression test, or has an approved no-test gap
- **Clears or records:** Status Ready; The change is recorded
- **If forgotten:** The ticket stays in Planning. A missing estimate is named as the next step. Missing shared parts refuse the whole move.
- **Who can unlock it:** An agent. The planner fills in what is missing. The workflow reconciler re-checks 25 items every 15 seconds and starts a new pass 5 minutes after the last one ends. It skips pinned, Done and Canceled items.
- **Source:** `shared/src/workflow/definition.ts:447-488`, `server/src/domain/workflow/transitions.ts:258-269`, `server/src/domain/evidence.ts:334-364`

**estimate\_missing (Planning) → claimable (Ready)**

- **Who and what starts it:** Planner. update\_item with an estimate
- **Must be true first:** Build, review and land hours
- **Clears or records:** Estimate
- **If forgotten:** The ticket waits in Planning with the next step to set the estimate.
- **Who can unlock it:** Docket, on its own. The workflow reconciler re-checks 25 items every 15 seconds and starts a new pass 5 minutes after the last one ends. It skips pinned, Done and Canceled items.
- **Source:** `shared/src/workflow/definition.ts:447-461`, `server/src/domain/estimate.ts:69-113`, `server/src/jobs/workflow-reconcile.ts:16-63`

**drafting or triage → claimable (Ready)**

- **Who and what starts it:** Owner. Move to Ready, or set\_status ready where the project allows agents
- **Must be true first:** Shared changes declared; Known gaps approved; Estimate for Implementation and Bug
- **Clears or records:** Status Ready
- **If forgotten:** The ticket stays in Planning.
- **Who can unlock it:** Only the owner. The owner moves it.
- **Source:** `shared/src/workflow/definition.ts:634-657`, `server/src/domain/readiness.ts:416-506`, `server/src/domain/items.ts:1298-1310`

### 3.2 Waiting on another ticket?

**waiting\_on\_dependency → claimable**

- **Who and what starts it:** Docket. The blocking item meets the link rule
- **Must be true first:** done: the blocker is Done; merged: the blocker is Done and has a merged PR on record; verified: the blocker is Done and all its human review is approved
- **Clears or records:** Nothing to clear; Docket works out blocking on each read
- **If forgotten:** The ticket still says it waits. With the merged rule, a Done blocker with no merged PR linked keeps blocking.
- **Who can unlock it:** An agent. Finish the blocker, link its merged PR with link\_artifact, or remove the link.
- **Source:** `shared/src/workflow/definition.ts:462-475`, `server/src/domain/workflow/facts.ts:501-515`

**waiting\_on\_dependency → waiting\_on\_dependency (still)**

- **Who and what starts it:** Docket. The blocking ticket is canceled
- **Must be true first:** None
- **Clears or records:** Links Docket added for shared parts are handled; Links a person or agent added are kept
- **If forgotten:** The waiting ticket can never start. Problems shows a canceled blocker.
- **Who can unlock it:** An agent. Remove the link or reopen the blocker. The problem has a 24-hour limit before it escalates.
- **Source:** `server/src/domain/problems.ts:266-268`, `server/src/domain/needs-you-routing.ts:133`

### 3.3 Ready to claim

**claimable (Ready) → working (In progress)**

- **Who and what starts it:** Implementer. claim\_lead
- **Must be true first:** No other live lead; No hold by a different producer; No unapproved change to an approved design; No open blocker; No shared-part clash that must run in order; The parent epic has a lead; A free slot under the active-run limits
- **Clears or records:** New lead run and lease (60 minutes by default); Clears the producer hold; Status In progress
- **If forgotten:** The claim is refused with the reason and nothing is half done. A claim does not clear an owner status pin.
- **Who can unlock it:** An agent. Fix the named reason and claim again. If the epic has no lead, a producer claims the epic first.
- **Source:** `server/src/domain/runs.ts:1271-1465`, `server/src/config.ts:141`, `server/src/domain/parent-claims.ts:6-18`

**claimable → claimable (queued)**

- **Who and what starts it:** Docket. claim\_lead while the run limit is reached
- **Must be true first:** Active runs at the limit
- **Clears or records:** Nothing
- **If forgotten:** Work queues. A lead left open on a Done ticket still uses a slot until its lease ends.
- **Who can unlock it:** An agent. A slot opens when a run finishes, parks or loses its lease. The refused agent must claim again.
- **Source:** `server/src/domain/runs.ts:1361-1380`, `server/src/domain/run-admission.ts:15-54`

**claimable → claimable, or waiting behind the other ticket**

- **Who and what starts it:** Implementer. claim\_lead on a ticket that shares a part with work in flight
- **Must be true first:** Both tickets declare the shared part
- **Clears or records:** The decision to run together or in order
- **If forgotten:** The claim is refused with a shared-part conflict, or the ticket waits for the other one.
- **Who can unlock it:** An agent. Decide the overlap, or wait. It ends when the other ticket closes.
- **Source:** `server/src/domain/shared-changes.ts:1277-1350`, `server/src/domain/shared-changes.ts:1213-1269`, `server/src/domain/shared-changes.ts:1588-1646`

**claimable → delivered**

- **Who and what starts it:** Implementer. claim\_lead, then the same PR, checks and review steps
- **Must be true first:** The ticket build rules, without an epic lead
- **Clears or records:** The same records as a ticket in an epic
- **If forgotten:** The same as a ticket in an epic.
- **Who can unlock it:** An agent. The matching ticket route above. Engine-owned status rules differ for standalone work, so an agent can set some statuses by hand.
- **Source:** `shared/src/workflow/definition.ts:544-633`, `server/src/domain/workflow/transitions.ts:83-150`

### 3.4 Build and test

**working → working**

- **Who and what starts it:** Implementer. take\_lease before changing a part only one worker may change
- **Must be true first:** Nobody else holds the part
- **Clears or records:** A lease, 120 minutes by default; Closing the ticket ends it
- **If forgotten:** Other workers are refused until it ends.
- **Who can unlock it:** Docket, on its own. Expires in the 15-second sweep. One bad Bug can stop that sweep; see sweep-poisoned-by-bug.
- **Source:** `server/src/domain/shared-changes.ts:1517-1585`, `server/src/config.ts:143`, `server/src/jobs/sweeper.ts:120-141`

**working → in\_merge**

- **Who and what starts it:** Implementer. Open a PR; GitHub sync finds it or link\_artifact reports it
- **Must be true first:** The branch name names exactly one ticket, or the PR is linked on purpose
- **Clears or records:** PR record and link
- **If forgotten:** Docket still says to build and verify. Nobody sees that the work is in review.
- **Who can unlock it:** An agent. link\_artifact from a run on this ticket.
- **Source:** `shared/src/workflow/definition.ts:420-428`, `server/src/domain/workflow/facts.ts:117-211`, `server/src/domain/sync.ts:770-782`

**working → delivered, checkpoint or working**

- **Who and what starts it:** Implementer. finish\_run
- **Must be true first:** An open lead run
- **Clears or records:** Run finished; Exit report; The ticket is re-checked
- **If forgotten:** With no producer, an unfinished ticket stays In progress with nobody on it.
- **Who can unlock it:** An agent. Another implementer claims it from resumable work. An idle problem appears after 3 days.
- **Source:** `server/src/domain/runs.ts:1935-1994`, `server/src/domain/model.ts:732-735`, `server/src/domain/idle.ts:1-110`

**working → claimable, or held for the producer**

- **Who and what starts it:** Docket. The worker makes no call for a full lease
- **Must be true first:** Lead run open and lease past
- **Clears or records:** Run interrupted; Producer hold, or status Ready
- **If forgotten:** The ticket would stay claimed by a dead worker.
- **Who can unlock it:** Docket, on its own. 15-second sweep, after a 60-minute lease by default.
- **Source:** `server/src/domain/runs.ts:332-374`, `server/src/domain/runs.ts:2343-2352`, `server/src/jobs/sweeper.ts:120-141`

### 3.5 PR review and merge

**in\_merge → reaching\_review\_env, regression\_evidence, checkpoint or delivered**

- **Who and what starts it:** Docket. GitHub sync or link\_artifact reports the merge
- **Must be true first:** At least one linked PR merged; No linked PR still open
- **Clears or records:** PR state merged; The ticket is re-checked in the same write
- **If forgotten:** The ticket stays in merge, and tickets that wait on the merge stay blocked.
- **Who can unlock it:** An agent. Normally the next sync. If sync is down, report the merge from a run on this ticket.
- **Source:** `shared/src/workflow/definition.ts:403-428`, `server/src/domain/workflow/facts.ts:117-211`, `server/src/domain/sync.ts:1107-1120`

### 3.6 Bug: prove the regression test

**regression\_evidence → delivered or checkpoint**

- **Who and what starts it:** Implementer. update\_check on the regression test check
- **Must be true first:** Evidence that the test failed before the fix and passed after, with both commits
- **Clears or records:** The evidence
- **If forgotten:** The merged Bug stays In progress and holds the epic release. The next step says what to record.
- **Who can unlock it:** An agent. Record the evidence.
- **Source:** `shared/src/workflow/definition.ts:403-411`, `server/src/domain/bug-regression.ts:63-101`

### 3.7 Reach the review environment

**reaching\_review\_env → delivered or checkpoint**

- **Who and what starts it:** Docket. The merge itself, or a GitHub deployment to the named review environment
- **Must be true first:** Review environment "merge": a merged PR is enough; Named environment: GitHub reports a successful deployment that contains the merge
- **Clears or records:** A deployment record
- **If forgotten:** The ticket asks the implementer to confirm the environment, although no agent report can satisfy a named one.
- **Who can unlock it:** Docket, on its own. Arrives with a GitHub sync. There is no manual route.
- **Source:** `shared/src/workflow/definition.ts:412-419`, `server/src/domain/workflow/facts.ts:857-866`, `server/src/domain/sync.ts:1055-1106`

**reaching\_review\_env → delivered**

- **Who and what starts it:** Implementer. update\_check or set\_checks
- **Must be true first:** At least one passed check with evidence; Every other check passed or skipped with evidence; No undecided human review
- **Clears or records:** Checks and evidence
- **If forgotten:** The ticket stays put, with a next step about the environment and not the missing check.
- **Who can unlock it:** An agent. Record the evidence. If no check exists, add one with set\_checks.
- **Source:** `shared/src/workflow/definition.ts:375-391`, `server/src/domain/workflow/facts.ts:869-892`

### 3.8 Planned owner check?

**working or in\_merge (In progress) → checkpoint (Review)**

- **Who and what starts it:** Implementer. submit\_packet
- **Must be true first:** Stored status is In progress; At least one declared human review item; No open blocker; No failing check without a named gap
- **Clears or records:** A packet round; Status Review; Undeclared shared changes raise an owner hold
- **If forgotten:** The owner has nothing to review.
- **Who can unlock it:** An agent. Send the packet before the merge reaches the review environment. After that it is refused.
- **Source:** `server/src/domain/packets.ts:494-520`, `server/src/domain/packets.ts:563-574`, `server/src/domain/packets.ts:683-700`

**in\_merge → checkpoint (Review) with no packet**

- **Who and what starts it:** Docket. The PR merges before the packet is sent
- **Must be true first:** Human review declared; No decided packet
- **Clears or records:** Status Review; Next actor: owner
- **If forgotten:** The ticket is stuck: the owner is named but has no packet, and the implementer is refused.
- **Who can unlock it:** none. There is no clean exit. See checkpoint-without-packet for the workarounds.
- **Source:** `shared/src/workflow/definition.ts:392-402`, `server/src/domain/workflow/transitions.ts:230-294`, `server/src/domain/packets.ts:499-505`

**checkpoint → delivered**

- **Who and what starts it:** Owner. Approve every item on the review screen
- **Must be true first:** A verdict on every item; No undeclared-change hold; No open design hold; The PR is merged, if one is linked
- **Clears or records:** Decisions and notes; Ends the lead and child runs; Status Done
- **If forgotten:** If the PR has not merged, the ticket does not close yet.
- **Who can unlock it:** Docket, on its own. The merge report closes it later.
- **Source:** `server/src/domain/review-decisions.ts:435-492`, `server/src/domain/review-decisions.ts:627-661`, `server/src/domain/review-merge.ts:5-29`

**checkpoint → working (In progress)**

- **Who and what starts it:** Owner. Ask for changes on the review screen
- **Must be true first:** A verdict with the change wanted
- **Clears or records:** Each change becomes a checklist step or a Bug; Status In progress; A status pin, if the PR had already merged
- **If forgotten:** The change waits until an implementer claims the ticket and sends a new round.
- **Who can unlock it:** An agent. The ticket is listed as resumable work when no lead is live.
- **Source:** `server/src/domain/review-decisions.ts:349-393`, `server/src/domain/review-decisions.ts:662-663`, `server/src/domain/workflow/transitions.ts:332-344`, `server/src/domain/model.ts:732-735`

**checkpoint (held) → checkpoint or working**

- **Who and what starts it:** Owner. Decide the undeclared shared change
- **Must be true first:** An open hold
- **Clears or records:** The part joins the declaration, or the work goes back
- **If forgotten:** The packet cannot be decided. Docket says to settle the hold first.
- **Who can unlock it:** Only the owner. Answer the hold.
- **Source:** `server/src/domain/review-decisions.ts:247-262`, `server/src/domain/shared-changes.ts:1831-2018`

### 3.9 Ticket Done

**checkpoint or reaching\_review\_env → delivered (Done)**

- **Who and what starts it:** Docket. The last piece of evidence arrives
- **Must be true first:** Reached the review environment; Checks have evidence; No undecided review; No open packet; Review approved, if one was declared
- **Clears or records:** Status Done; Ends part leases and overlaps; Does NOT end the lead run
- **If forgotten:** The lead run stays open until the worker finishes it or its lease ends. A parked lead has no lease, so it stays.
- **Who can unlock it:** An agent. Open lead: the lease sweep ends it. Parked lead: someone must finish or release it.
- **Source:** `server/src/domain/workflow/transitions.ts:270-294`, `server/src/domain/shared-changes.ts:1588-1646`

**delivered → working**

- **Who and what starts it:** Implementer. set\_status progress with a reason
- **Must be true first:** A reason, from an agent
- **Clears or records:** Status In progress
- **If forgotten:** If all the evidence still stands, the next re-check can close it again.
- **Who can unlock it:** An agent. Add an unfinished check that describes the new work.
- **Source:** `server/src/domain/items.ts:159-167`, `server/src/domain/items.ts:1431-1435`

### 3.10 Agent parks on a wait

**working → parked**

- **Who and what starts it:** Implementer. park\_run with what it waits for
- **Must be true first:** An open run
- **Clears or records:** Wait reason; Keeps the lead; a parked run has no lease
- **If forgotten:** The ticket stays reserved for as long as the run is parked.
- **Who can unlock it:** An agent. Resume the run, or release the lead.
- **Source:** `server/src/domain/runs.ts:1996-2061`, `shared/src/workflow/definition.ts:429-437`, `server/src/domain/runs.ts:549-605`

### 3.11 Agent finishes partly

**working → working (held for the producer) or claimable**

- **Who and what starts it:** Implementer. release\_lead, finish\_run or park\_run with a partial exit
- **Must be true first:** Each leftover item is listed
- **Clears or records:** Exit report on the run; The epic release waits for it
- **If forgotten:** The epic release is held, and an agent cannot set the ticket Done by hand.
- **Who can unlock it:** An agent. Finish the leftovers, or move them to other work.
- **Source:** `server/src/domain/exit-reports.ts:102-139`, `server/src/domain/exit-reports.ts:172-241`, `server/src/domain/exit-reports.ts:291-340`

**working → claimable, or held for the producer**

- **Who and what starts it:** Implementer. release\_lead
- **Must be true first:** Own open lead run
- **Clears or records:** Run ended; Without a producer: status recomputed; With a producer: a timed hold for the next worker
- **If forgotten:** The ticket would stay claimed.
- **Who can unlock it:** Docket, on its own. The producer hold expires in the 15-second sweep.
- **Source:** `server/src/domain/runs.ts:1496-1596`, `server/src/domain/runs.ts:2288-2337`

### 3.12 Usage limit reached

**working → working (held for the producer)**

- **Who and what starts it:** Docket. Usage passes the task limit (warning at 0.8x, stop at 1.5x)
- **Must be true first:** A task budget and a usage reading
- **Clears or records:** Ends the run with a partial exit
- **If forgotten:** The work stays unfinished until the producer acts.
- **Who can unlock it:** An agent. The producer splits the work or starts a successor.
- **Source:** `server/src/domain/task-budget-stop.ts:418-551`

### 3.13 You set a status by hand

**any status, pinned → the computed status**

- **Who and what starts it:** Owner. Clear status pin
- **Must be true first:** A pin
- **Clears or records:** Removes the pin; Applies the computed status
- **If forgotten:** A pinned ticket ignores PRs, merges, deployments and checks.
- **Who can unlock it:** Only the owner. Clear it on the ticket. An owner lead release also clears it.
- **Source:** `server/src/domain/items.ts:1207-1232`, `server/src/domain/workflow/transitions.ts:233`, `server/src/jobs/workflow-reconcile.ts:16-63`

### 3.14 Sent back to Planning

**Ready, In progress or Review → Planning**

- **Who and what starts it:** Owner. Move to Planning on the ticket
- **Must be true first:** Owner
- **Clears or records:** Ends the lead; Withdraws an open packet; Usually sets a pin
- **If forgotten:** The pin keeps the ticket in Planning even when it is ready again.
- **Who can unlock it:** Only the owner. Clear the pin, or move it to Ready.
- **Source:** `server/src/domain/items.ts:1024-1066`, `server/src/domain/items.ts:1440-1502`

### 3.15 Canceled

**any open status → canceled**

- **Who and what starts it:** Owner. Cancel, or set\_status canceled by an agent
- **Must be true first:** A reason, from an agent
- **Clears or records:** Ends lead and child runs; Withdraws an open packet; Ends leases and overlaps
- **If forgotten:** Tickets linked to wait for this one stay blocked.
- **Who can unlock it:** An agent. Remove the link. Problems names it.
- **Source:** `server/src/domain/items.ts:1402-1502`, `server/src/domain/shared-changes.ts:1588-1646`

**Any open status → Canceled**

- **Who and what starts it:** Owner. Cancel item
- **Must be true first:** An epic must have no open tickets
- **Clears or records:** Ends lead and child runs; Withdraws packet and unanswered questions; Ends shared-part leases
- **If forgotten:** n/a
- **Who can unlock it:** none. Canceling is final; resources are cleaned up by the host helper.
- **Source:** `server/src/domain/items.ts:1285`, `server/src/domain/items.ts:1440`, `server/src/domain/items.ts:1476`, `server/src/domain/items.ts:1482`, `server/src/domain/items.ts:1562`, `server/src/domain/closed-questions.ts:11`

## Page 4 Mid-build work

### 4.1 Ticket lands in Inbox

**(new) → triage (Inbox)**

- **Who and what starts it:** Implementer. create\_item in an epic that has started
- **Must be true first:** The epic has started
- **Clears or records:** Status Inbox; Counted as added mid-flight
- **If forgotten:** Nobody builds it until the producer sorts it, and it holds the epic release.
- **Who can unlock it:** An agent. The producer triages it.
- **Source:** `shared/src/workflow/definition.ts:519-526`, `server/src/domain/workflow/facts.ts:784-791`, `server/src/domain/midflight.ts:397-520`

### 4.2 Triage: why did it join late?

**triage → scope\_check, readiness\_check or claimable**

- **Who and what starts it:** Producer. update\_item with midflight\_reason and a note
- **Must be true first:** Outcome, acceptance and shared changes written; Why it was not planned
- **Clears or records:** Reason and note; The ticket is re-checked
- **If forgotten:** It stays in Inbox and holds the release.
- **Who can unlock it:** An agent. The producer writes it up.
- **Source:** `server/src/domain/items.ts:920-932`, `skills/docket-producer/references/lessons.md:21`

### 4.3 Fill in what is missing

**Inbox or Planning → shaped**

- **Who and what starts it:** Planner. update\_item to complete the ticket
- **Must be true first:** Outcome, acceptance and shared changes
- **Clears or records:** The Needs shaping flag goes once complete
- **If forgotten:** The ticket stays listed under Needs shaping.
- **Who can unlock it:** An agent. A planner completes it.
- **Source:** `server/src/domain/shaping.ts:98-204`, `shared/src/workflow/definition.ts:527-542`

Also here: estimate\_missing (Planning) → claimable (Ready) (under 3.1).

### 4.4 Inside the approved scope?

**scope\_check → readiness\_check or claimable**

- **Who and what starts it:** Verifier. add\_note with scope: pass
- **Must be true first:** A verifier
- **Clears or records:** Scope result; Withdraws an older scope question
- **If forgotten:** The ticket waits in Planning for a verifier.
- **Who can unlock it:** An agent. Start a verifier run.
- **Source:** `shared/src/workflow/definition.ts:511-518`, `server/src/domain/evidence.ts:326-346`, `server/src/domain/workflow/scope.ts:175-187`

**scope\_check → owner\_scope\_decision**

- **Who and what starts it:** Verifier. add\_note with scope: fail and reasons
- **Must be true first:** The epic has a lead
- **Clears or records:** Scope result; One owner question on the epic; later failures queue
- **If forgotten:** Without an epic lead the result is refused and not saved.
- **Who can unlock it:** An agent. A producer claims the epic, then the verifier records it again.
- **Source:** `server/src/domain/workflow/scope.ts:16-88`, `server/src/domain/evidence.ts:334-346`

**readiness\_check or claimable → scope\_check**

- **Who and what starts it:** Docket. The outcome, acceptance, type, shared changes, epic or design changes after the check
- **Must be true first:** A scope result older than the change
- **Clears or records:** The old pass stops counting
- **If forgotten:** A Ready ticket can fall back to Planning.
- **Who can unlock it:** An agent. A verifier checks scope again.
- **Source:** `server/src/domain/workflow/scope-currency.ts:4-18`, `server/src/domain/workflow/facts.ts:826-840`

### 4.5 Ready to build?

**readiness\_check → claimable**

- **Who and what starts it:** Verifier. add\_note with readiness: pass
- **Must be true first:** A Design or Exploration ticket, or a review finding that is not a Bug
- **Clears or records:** Readiness result; The ticket moves on
- **If forgotten:** The ticket waits in Planning for a verifier.
- **Who can unlock it:** An agent. Start a verifier run.
- **Source:** `shared/src/workflow/definition.ts:498-510`, `server/src/domain/workflow/facts.ts:804-819`

### 4.6 Ready to claim

Also here: readiness\_check → claimable (under 4.5).

### 4.7 Add, defer or drop?

**owner\_scope\_decision → readiness\_check or claimable**

- **Who and what starts it:** Owner. Answer Add
- **Must be true first:** The epic has a lead if another scope failure is queued
- **Clears or records:** Owner decision; The ticket moves on
- **If forgotten:** The ticket waits for the owner.
- **Who can unlock it:** Only the owner. Answer the question in Needs you.
- **Source:** `server/src/domain/workflow/scope.ts:216-317`, `shared/src/workflow/definition.ts:489-497`

**owner\_scope\_decision → Inbox, outside the epic**

- **Who and what starts it:** Owner. Answer Defer
- **Must be true first:** The epic has a lead if another scope failure is queued
- **Clears or records:** Leaves the epic; Decision
- **If forgotten:** The question stays open.
- **Who can unlock it:** Only the owner. Answer the question in Needs you.
- **Source:** `server/src/domain/workflow/scope.ts:216-317`

**owner\_scope\_decision → canceled**

- **Who and what starts it:** Owner. Answer Drop with a note
- **Must be true first:** A note; The epic has a lead if another scope failure is queued
- **Clears or records:** Status Canceled; Decision
- **If forgotten:** The question stays open.
- **Who can unlock it:** Only the owner. Answer the question in Needs you.
- **Source:** `server/src/domain/workflow/scope.ts:216-317`

### 4.8 Add: back to the ready check

Also here: owner\_scope\_decision → readiness\_check or claimable (under 4.7).

### 4.9 Defer: leaves the epic

Also here: owner\_scope\_decision → Inbox, outside the epic (under 4.7).

### 4.10 Drop: canceled

Also here: owner\_scope\_decision → canceled (under 4.7).

### 4.11 Bug found

**triage → claimable**

- **Who and what starts it:** Producer. Write up the Bug and its regression test
- **Must be true first:** Reason; Named regression test; Estimate
- **Clears or records:** Bugs pass scope without a verifier check
- **If forgotten:** An open Bug holds the epic release.
- **Who can unlock it:** An agent. Write it up and dispatch an implementer, move it, or cancel it with a reason.
- **Source:** `server/src/domain/workflow/facts.ts:826-835`, `server/src/domain/bug-regression.ts:31-61`, `skills/docket-producer/references/lessons.md:12-21`

### 4.12 Write it up and name its test

**(new, from a review) → claimable**

- **Who and what starts it:** Producer. The owner asks for a change that becomes a Bug
- **Must be true first:** Named regression test; Estimate
- **Clears or records:** A Bug linked to the review
- **If forgotten:** The Bug waits in Planning and the epic stays open.
- **Who can unlock it:** An agent. The producer completes it. The workflow reconciler re-checks 25 items every 15 seconds and starts a new pass 5 minutes after the last one ends. It skips pinned, Done and Canceled items.
- **Source:** `server/src/domain/review-decisions.ts:349-393`, `server/src/domain/workflow/facts.ts:804-835`

Also here: triage → claimable (under 4.11).

### 4.13 Ready to claim

Continues at 3.3.

### 4.14 A ticket is split

**any open ticket → a second ticket plus the smaller original**

- **Who and what starts it:** Implementer. create\_item with split\_from, or the owner Split action
- **Must be true first:** The work to move
- **Clears or records:** New ticket linked to the original; Moved acceptance lines leave the original
- **If forgotten:** The original keeps criteria it cannot finish.
- **Who can unlock it:** An agent. Split again or move the lines.
- **Source:** `server/src/domain/split.ts:192-587`

**Inbox (split) → claimable**

- **Who and what starts it:** Docket. The next re-check of the split ticket
- **Must be true first:** Estimate, for Implementation and Bug; Epic is Ready or In progress
- **Clears or records:** Status Ready
- **If forgotten:** The split skips triage; see split-skips-triage.
- **Who can unlock it:** Docket, on its own. The workflow reconciler re-checks 25 items every 15 seconds and starts a new pass 5 minutes after the last one ends. It skips pinned, Done and Canceled items.
- **Source:** `server/src/domain/workflow/facts.ts:784-791`, `server/src/domain/workflow/transitions.ts:230-269`, `server/src/domain/split.ts:303-304`

### 4.15 A known gap is found

**Planning with an open known gap → claimable**

- **Who and what starts it:** Owner. Approve the known gaps
- **Must be true first:** The same gaps the question listed
- **Clears or records:** Owner approval on each gap
- **If forgotten:** The ticket stays in Planning.
- **Who can unlock it:** Only the owner. Answer the question.
- **Source:** `server/src/domain/epic-readiness.ts:391-511`, `server/src/domain/epic-readiness.ts:511-526`

**working → working**

- **Who and what starts it:** Implementer. update\_item with a new known gap
- **Must be true first:** A live lead or its child run; A reason and a plan
- **Clears or records:** The gap
- **If forgotten:** An open gap does not stop this ticket.
- **Who can unlock it:** An agent. Settle it with update\_item.
- **Source:** `server/src/domain/epic-readiness.ts:139-240`, `server/src/domain/workflow/facts.ts:775-777`

### 4.16 Ticket added during release review

Also here: (new) → triage (Inbox) (under 4.1).

## Page 5 Release

### 5.1 Every ticket is done

**In progress / building → In progress / release checks**

- **Who and what starts it:** Docket. Last Build ticket reaches Done
- **Must be true first:** At least one Build ticket and all Done or canceled; No open bug; Every ticket added mid-Build has a reason; No unsettled known gap or partial exit
- **Clears or records:** Nothing is cleared; the next action names the producer
- **If forgotten:** The epic stays in building and names what is missing.
- **Who can unlock it:** Docket, on its own. Recomputed when the last ticket changes, otherwise within 5 minutes by the catch-up job. Missing reasons must be added by the producer.
- **Source:** `shared/src/workflow/definition.ts:202-227`, `server/src/domain/workflow/facts.ts:1040-1047`, `server/src/domain/release.ts:224-292`, `server/src/jobs/workflow-reconcile.ts:65-98`, `server/tests/contract/dkt247-transitions-release.test.ts:524`

Also here: In progress / building → In progress / building (owner wait shown) (under 2.6).

### 5.2 Anything still holding it?

Also here: In progress / building → In progress / release checks (under 5.1); Run ended, ticket closed → Resources proven gone (under 6.5).

### 5.3 Check the whole epic together

**In progress / release checks → Done / postmortem pending**

- **Who and what starts it:** Producer. Producer passes the "Production smoke" check with evidence (set\_checks), for an epic with no owner review item
- **Must be true first:** No review item and no packet was ever created on the epic; Evidence names a merged commit linked to the epic and the deployed version or image; All other release checks finished
- **Clears or records:** Docket closes the epic; Questions and leases are closed
- **If forgotten:** The epic waits at release checks; where production updates are the owner's, it names the owner step "update production".
- **Who can unlock it:** An agent. Producer records the check. Docket closes the epic in the same write.
- **Source:** `server/src/domain/workflow/facts.ts:1059-1100`, `server/src/domain/workflow/engine.ts:216-241`, `shared/src/workflow/definition.ts:137-159`, `server/tests/contract/dkt247-transitions-release.test.ts:577`, `server/tests/contract/dkt247-transitions-release.test.ts:615`

### 5.4 Stage it and send you a packet

**In progress / release checks → Review / owner review**

- **Who and what starts it:** Producer. Producer sends the release packet (submit\_packet)
- **Must be true first:** No packet already open; At least one declared review item (or approved items if a Bug closed since the last packet); Full 40-character commit for code; Release gates clear and no failing check left unexplained; Where the owner can test it
- **Clears or records:** Pins the packet; Review items become ready for the owner; Ends shared-change leases
- **If forgotten:** The owner is never asked; the epic waits at release checks.
- **Who can unlock it:** An agent. Any caller with valid access can submit; the epic lead is not required.
- **Source:** `server/src/domain/packets.ts:466-718`, `shared/src/workflow/definition.ts:194-201`, `server/tests/contract/dkt247-transitions-release.test.ts:733`

### 5.5 You test the release

**Review / owner review → In progress / release checks**

- **Who and what starts it:** Owner. Owner clicks "Ask for a fresh packet"
- **Must be true first:** The packet is open
- **Clears or records:** Withdraws the packet; Returns review items to declared; Leaves a note for the producer
- **If forgotten:** An outdated packet stays open and blocks a new one.
- **Who can unlock it:** Only the owner. Owner only. A design-review send-back does the same for that kind of review.
- **Source:** `server/src/domain/packets.ts:891-956`, `server/src/api/routes/review.ts:25`, `server/src/domain/design-review.ts:316-363`, `server/tests/contract/dkt247-transitions-release.test.ts:1375`

**Review / owner review → Review / promoting**

- **Who and what starts it:** Owner. Owner approves every item in the packet (POST /api/review/:id/decisions)
- **Must be true first:** Every item in the packet gets a decision; The packet commit resolves to one known full commit
- **Clears or records:** Closes the packet as decided; Creates one promotion record; Records epic.release\_accepted for the promotion tool
- **If forgotten:** The epic waits in Needs You for the owner.
- **Who can unlock it:** Only the owner. Owner decides.
- **Source:** `server/src/domain/review-decisions.ts:232-702`, `server/src/domain/review-decisions.ts:587-625`, `shared/src/workflow/definition.ts:169-176`, `server/tests/contract/dkt247-transitions-release.test.ts:733`, `server/tests/contract/dkt247-promote.test.ts:450`

**Review / owner review → Review / fixing findings**

- **Who and what starts it:** Owner. Owner asks for changes and chooses "bug"
- **Must be true first:** A note describing the problem
- **Clears or records:** Closes the packet as sent back; Creates a Bug under the epic in Planning, already marked as a defect; Review item goes back for another round
- **If forgotten:** The finding is recorded but nobody fixes it.
- **Who can unlock it:** An agent. An implementer fixes the Bug (needs the epic lead claim to exist), then the producer sends a new packet.
- **Source:** `server/src/domain/review-decisions.ts:119-210`, `server/src/domain/workflow/facts.ts:1014-1036`, `shared/src/workflow/definition.ts:177-193`, `server/tests/contract/dkt247-transitions-release.test.ts:892`

### 5.6 Update production

**Review / promoting → Review / promoting (deployed)**

- **Who and what starts it:** Promote tool. Host tool docket-promote sees the acceptance and runs the promote command
- **Must be true first:** Tool is installed and running on the host; Promote and smoke commands are set in the approved Workflow notes; Acceptance is still current and the epic has no owner hold
- **Clears or records:** Writes a "started" marker before the command; Reports "promoted" to Docket
- **If forgotten:** The epic says "Promote and run smoke checks" indefinitely with no alert.
- **Who can unlock it:** none. There is no timeout or alarm in Docket for a promotion that never reports.
- **Source:** `tools/docket-promote/docket-promote.mjs:184-223`, `server/src/api/agent-promote.ts:50-134`, `server/src/api/agent-promote.ts:136-179`, `server/src/domain/workflow/promotion-eligibility.ts:27-52`, `shared/src/workflow/definition.ts:169-176`

**Review / promoting or promote failed → In progress / release checks**

- **Who and what starts it:** Docket. A Bug is filed on the epic after acceptance and later closes
- **Must be true first:** Epic has an owner review item
- **Clears or records:** Makes the old acceptance out of date; Allows the approved items to be reviewed again
- **If forgotten:** An untested fix could be promoted under the old acceptance.
- **Who can unlock it:** An agent. Producer sends a new packet with the same items and the owner reviews again.
- **Source:** `server/src/domain/packets.ts:128-143`, `server/src/domain/packets.ts:522-530`, `shared/src/workflow/definition.ts:202-227`, `server/tests/contract/dkt247-transitions-release.test.ts:781`

### 5.7 Smoke test

**Review / promoting (deployed) → Done / postmortem pending**

- **Who and what starts it:** Promote tool. docket-promote runs the smoke command and reports success
- **Must be true first:** Promotion reported success; Release checklist complete and gates still clear
- **Clears or records:** Marks the promotion passed; Docket closes the epic, withdraws its questions and ends its leases; Does not end the epic lead run
- **If forgotten:** The epic stays at promoting.
- **Who can unlock it:** none. Same as promote: no timeout or alarm.
- **Source:** `server/src/api/agent-promote.ts:136-179`, `shared/src/workflow/definition.ts:137-159`, `server/src/domain/workflow/transitions.ts:270-292`, `server/tests/contract/dkt247-promote.test.ts:485`

Also here: new version running → release evidence recorded (under 8.11).

### 5.8 Postmortem and cleanup

**Done / postmortem pending → Done / released**

- **Who and what starts it:** Producer. Producer records the postmortem (update\_item postmortem) and clears leftover resources
- **Must be true first:** Run on this epic, labelled as the recorded producer (or the owner does it); Every planning miss is answered; Resources are cleared and no question is open; Epic has no owner hold and Docket agrees it is Done
- **Clears or records:** Stores lessons and summary
- **If forgotten:** The epic is Done but keeps showing a task for the producer.
- **Who can unlock it:** An agent. The recorded producer while its run lives; otherwise the owner.
- **Source:** `server/src/domain/postmortem.ts:436-536`, `server/src/domain/workflow/postmortem-eligibility.ts:6-15`, `shared/src/workflow/definition.ts:106-159`, `server/tests/contract/dkt247-promote.test.ts:230`

### 5.9 Released

Also here: Done / postmortem pending → Done / released (under 5.8).

### 5.10 Promotion failed

**Review / promoting → Review / promote failed**

- **Who and what starts it:** Promote tool. Promote or smoke command fails or times out and the tool reports it
- **Must be true first:** Acceptance is still current
- **Clears or records:** Marks the promotion failed for good; Raises a promote\_failed problem for the producer, passed to the coordinator after 4 hours
- **If forgotten:** If the report itself is lost the epic stays at promoting.
- **Who can unlock it:** Only the owner. No retry exists. See failure promote-failed-no-retry for the ways round.
- **Source:** `server/src/api/agent-promote.ts:150-165`, `server/src/domain/problems.ts:1259-1302`, `server/src/domain/problems.ts:477-497`, `server/src/domain/needs-you-routing.ts:108`, `shared/src/workflow/definition.ts:160-168`, `server/tests/contract/dkt247-promote.test.ts:565`, `server/tests/contract/dkt247-promote.test.ts:610`

Also here: Review / promoting or promote failed → In progress / release checks (under 5.6).

### 5.11 Fix the Bugs you found

Also here: Review / owner review → Review / fixing findings (under 5.5); (new, from a review) → claimable (under 4.12).

### 5.12 Walk it again, send a new packet

**Review / fixing findings → Review / owner review**

- **Who and what starts it:** Producer. All finding Bugs are Done and the producer sends a new packet
- **Must be true first:** No finding still open; New commit and items for the owner
- **Clears or records:** Starts a new review round
- **If forgotten:** The epic stays at fixing findings with the producer named as next.
- **Who can unlock it:** An agent. Any caller with valid access can submit the packet.
- **Source:** `shared/src/workflow/definition.ts:177-193`, `server/src/domain/packets.ts:494-506`, `server/src/domain/packets.ts:522-530`, `server/tests/contract/dkt247-transitions-release.test.ts:892`

### 5.13 New scope becomes a ticket

**Review / owner review → In progress / building**

- **Who and what starts it:** Owner. Owner asks for changes and chooses the checklist (new scope)
- **Must be true first:** A note describing the change
- **Clears or records:** Closes the packet as sent back; Creates an Implementation ticket in Inbox under the epic, with no mid-Build reason yet
- **If forgotten:** The ticket waits for the producer to classify, shape and check its scope.
- **Who can unlock it:** An agent. Producer records the reason, shapes it, gets a scope check, then it follows the normal ticket path.
- **Source:** `server/src/domain/review-decisions.ts:362-376`, `server/src/domain/workflow/facts.ts:1003-1013`, `shared/src/workflow/definition.ts:228-239`, `server/tests/contract/dkt247-transitions-release.test.ts:1011`

### 5.14 Deferred item

**Review / owner review → In progress / release checks**

- **Who and what starts it:** Owner. Owner defers at least one item and asks for no changes
- **Must be true first:** Every item in the packet gets a decision
- **Clears or records:** Deferred item is marked deferred; Optional test ticket in Inbox; No promotion is created
- **If forgotten:** The release cannot finish; see failure deferred-release.
- **Who can unlock it:** An agent. Producer declares the same review text again, which reopens the deferred item, and sends a new packet. Or the owner closes the epic as Done.
- **Source:** `server/src/domain/packets.ts:172-180`, `server/src/domain/review-decisions.ts:213-229`, `server/src/domain/human-review.ts:175-199`, `server/src/domain/workflow/facts.ts:984-1002`

### 5.15 You mark the epic Done yourself

**In progress or Review → Done (owner-held if checks are missing)**

- **Who and what starts it:** Owner. Owner sets the epic to Done on the item page
- **Must be true first:** No open Build ticket and no undecided review item; Override reason where a release gate is open
- **Clears or records:** Records closing and the override; Withdraws questions and ends leases; Holds the status at Done when Docket disagrees
- **If forgotten:** Used as the way out of a stuck release.
- **Who can unlock it:** Only the owner. Owner only.
- **Source:** `server/src/domain/items.ts:936-1000`, `server/src/domain/items.ts:1242-1258`, `server/src/domain/items.ts:1351-1371`, `server/src/domain/workflow/transitions.ts:51-81`

### 5.16 Done epic is reopened

**Done → In progress**

- **Who and what starts it:** Producer. An agent reopens with a reason (set\_status progress)
- **Must be true first:** A reason
- **Clears or records:** Clears who closed it and when; Does not touch the packet, promotion or postmortem
- **If forgotten:** A Done epic with a live problem has no active owner.
- **Who can unlock it:** Docket, on its own. If nothing new is open, Docket computes Done again and closes it within about 5 minutes; a new open Bug or ticket keeps it open.
- **Source:** `server/src/domain/items.ts:159-173`, `server/src/domain/items.ts:1431-1435`, `server/src/domain/items.ts:1516-1519`, `server/src/domain/workflow/transitions.ts:120-139`, `server/src/jobs/workflow-reconcile.ts:65-98`

### 5.17 Older epic with a Release ticket

**Release ticket Ready or In progress → Release ticket Review or Done, epic Done with it**

- **Who and what starts it:** Producer. Old epics that still have a Release ticket release through it (submit\_packet, set\_status done on that ticket)
- **Must be true first:** All Build tickets closed, no open bugs, gates settled; Its own packet decided if it has review items
- **Clears or records:** Closing the Release closes the epic; Placeholder Release tickets are retired at startup
- **If forgotten:** The epic waits on the Release ticket. New ones cannot be created.
- **Who can unlock it:** An agent. Producer closes the Release ticket. If the epic itself has undecided review items it stays open with only a warning.
- **Source:** `shared/src/workflow/definition.ts:316-365`, `server/src/domain/release.ts:129-132`, `server/src/domain/release.ts:480-539`, `server/src/domain/release.ts:400-411`, `server/src/domain/workflow/transitions.ts:232`, `server/tests/contract/dkt247-transitions-release.test.ts:491`

### 5.18 Epic canceled

Also here: Any open epic → Canceled (under 2.15).

## Page 6 Agent runs

### 6.1 An agent is started

**Ready ticket, no worker → Worker queued**

- **Who and what starts it:** Docket. The dispatcher pass finds a Ready, startable ticket with a free slot
- **Must be true first:** The project is set to let Docket start workers (otherwise Orca starts them); Project and epic aren't paused or held; No open worker record for this ticket and role; A free slot in the project, epic and machine limits; A configured agent that isn't at its usage limit
- **Clears or records:** Records a worker entry as queued; a replacement for a lost worker reuses its branch and stored brief
- **If forgotten:** The ticket stays Ready and unowned. The worker list shows why it is waiting, except when an old worker entry is still open.
- **Who can unlock it:** Docket, on its own. The pass runs shortly after changes and every minute.
- **Source:** `server/src/domain/dispatcher.ts:125`, `server/src/domain/dispatcher.ts:155`, `server/src/domain/dispatcher.ts:168`, `server/src/domain/dispatcher.ts:352`, `server/src/domain/dispatcher.ts:562`, `server/src/domain/dispatcher.ts:585`

**Worker queued → Worker starting, then working**

- **Who and what starts it:** Docket. The host runner picks the entry up, starts an agent, which claims the ticket
- **Must be true first:** A running host runner; The ticket can still be claimed
- **Clears or records:** Ties the worker entry to the runner and to the claim
- **If forgotten:** With no runner the entry waits in the queue; nobody is notified by this code path.
- **Who can unlock it:** Only the owner. Start the runner on the host. It resumes its saved entries when it returns.
- **Source:** `server/src/domain/dispatches.ts:264`, `server/src/domain/dispatches.ts:278`, `tools/docket-chats/lib/workers/dispatch-loop.mjs:411`, `tools/docket-chats/lib/workers/dispatch-loop.mjs:350`, `tools/docket-chats/lib/workers/dispatch-loop.mjs:483`

### 6.2 It claims the ticket or epic

**Ready ticket (or In progress with no lead) → Ticket led, In progress**

- **Who and what starts it:** Implementer. claim\_lead on a ticket
- **Must be true first:** Project not paused; No live lead; Not reserved for another producer's next worker; Not the producer of an open epic (unless solo mode is on); No unapproved design change; Ticket in its Build or Release phase; Not blocked, and no shared-file overlap with a ticket already under way that Docket says must wait; Its epic has a lead claim (a parked one counts); Free run slot in the epic
- **Clears or records:** Starts a lease (60 minutes by default), renewed by every call; Clears the producer's 30-minute reservation; First ticket claim also moves a Ready epic to In progress
- **If forgotten:** The ticket stays Ready. If the claiming agent goes silent, the claim ends when the lease runs out.
- **Who can unlock it:** Docket, on its own. Lease expiry, checked every 15 seconds.
- **Source:** `server/src/domain/runs.ts:1238`, `server/src/domain/runs.ts:1289`, `server/src/domain/runs.ts:1312`, `server/src/domain/runs.ts:1316`, `server/src/domain/runs.ts:1333`, `server/src/domain/runs.ts:1350`, `server/src/domain/runs.ts:1363`, `server/src/domain/runs.ts:1386`, `server/src/domain/runs.ts:1411`, `server/src/domain/runs.ts:1332`, `server/src/domain/shared-changes.ts:1344`, `server/src/config.ts:141`

**Epic in Planning, Ready or In progress with no lead → Epic led**

- **Who and what starts it:** Producer. claim\_lead on the epic
- **Must be true first:** Project not paused; No live lead; The epic isn't in Review or Done
- **Clears or records:** Starts the lease; Picks up the owner's Start planning request
- **If forgotten:** No ticket in the epic can be started, because every ticket claim needs a held epic claim.
- **Who can unlock it:** An agent. Any producer claims the epic while it is not in Review.
- **Source:** `server/src/domain/runs.ts:1333`, `server/src/domain/runs.ts:1350`, `server/src/domain/parent-claims.ts:6`, `server/src/domain/runs.ts:1419`

**Run open or parked, connection lost → Same run on the new connection**

- **Who and what starts it:** Implementer. recover\_run\_session, normally done by the installed bridge
- **Must be true first:** Lease not run out; Old connection closed; Matching private credential or old session ID
- **Clears or records:** Changes only which connection owns the run
- **If forgotten:** Writes are refused for runs with a credential; the lease then ends the run. A parked one stays held.
- **Who can unlock it:** An agent. Retry before the lease ends; otherwise claim again.
- **Source:** `server/src/domain/runs.ts:1149`, `server/src/domain/runs.ts:1162`, `server/src/mcp/tools/runs.ts:144`, `server/src/mcp/register.ts:306`, `skills/docket-worker/references/waiting.md:37`

Also here: claimable (Ready) → working (In progress) (under 3.3).

### 6.3 It works and checks in

**Lead run open → Lead run open, lease renewed**

- **Who and what starts it:** Implementer. Any call naming the run, or Docket's 60-second ping to a connected session
- **Must be true first:** The lease hasn't already run out
- **Clears or records:** New lease from now; Clears the after-restart deadline
- **If forgotten:** The lease runs out and the run ends.
- **Who can unlock it:** Docket, on its own. Nothing needed. An expired lease is never revived; claim again.
- **Source:** `server/src/domain/runs.ts:760`, `server/src/jobs/sweeper.ts:321`, `server/src/mcp/register.ts:315`

**Lead run open, no real work recorded → Quiet (a flag, not a state)**

- **Who and what starts it:** Docket. No recorded write for the stale period while the session may still be connected
- **Must be true first:** No recent work from its children or epic
- **Clears or records:** Raises a stale-run or overdue check-in Problem, sent to the producer, then the coordinator
- **If forgotten:** The claim stays as long as the session answers pings.
- **Who can unlock it:** An agent. The producer or coordinator checks the worker; the owner can release a claim that shows as stale.
- **Source:** `server/src/domain/quiet-lead.ts:42`, `server/src/domain/needs-you-routing.ts:47`, `server/src/domain/check-ins.ts:65`, `server/src/jobs/sweeper.ts:321`

**Lead run open → Child run open**

- **Who and what starts it:** Producer. start\_run under the lead run
- **Must be true first:** The parent is the open lead on the same item; A paused project blocks starts under a parked parent
- **Clears or records:** Child has no lease of its own
- **If forgotten:** Planning checks and verification can't be recorded independently.
- **Who can unlock it:** Docket, on its own. Children end when their lead ends.
- **Source:** `server/src/domain/runs.ts:1711`, `server/src/domain/runs.ts:1745`, `server/src/domain/runs.ts:1765`, `server/src/domain/runs.ts:1782`, `server/src/domain/run-children.ts:20`

### 6.4 It finishes and reports

**Lead run open → Run finished or failed**

- **Who and what starts it:** Implementer. finish\_run
- **Must be true first:** Same agent program as the run; Lease not run out
- **Clears or records:** Ends child runs; Records the exit report; Keeps the story for a named producer for 30 minutes; Doesn't release declared resources
- **If forgotten:** The lease ends it later as interrupted, without an exit report.
- **Who can unlock it:** Docket, on its own. Lease expiry.
- **Source:** `server/src/domain/runs.ts:1935`, `server/src/domain/runs.ts:1942`, `server/src/domain/runs.ts:1973`, `server/src/domain/runs.ts:1980`

**Lead run open → Run ended; item recalculated**

- **Who and what starts it:** Implementer. release\_lead by the lead itself
- **Must be true first:** It is the lead's own run, still within its lease
- **Clears or records:** Ends child runs; Clears a ticket's owner-set status; In a releasing epic, marks current steps Blocked; Under a named producer, keeps the story for 30 minutes
- **If forgotten:** The lease ends it later.
- **Who can unlock it:** Docket, on its own. Lease expiry.
- **Source:** `server/src/domain/runs.ts:1496`, `server/src/domain/runs.ts:1522`, `server/src/domain/runs.ts:1524`, `server/src/domain/runs.ts:1567`, `server/src/domain/runs.ts:1579`

**In progress under a named producer → Ready for anyone**

- **Who and what starts it:** Implementer. release\_lead with release\_story
- **Must be true first:** Own live run
- **Clears or records:** No 30-minute reservation
- **If forgotten:** The reservation runs out after 30 minutes.
- **Who can unlock it:** Docket, on its own. Sweep.
- **Source:** `server/src/domain/runs.ts:1522`, `server/src/domain/runs.ts:2288`

Also here: working → delivered, checkpoint or working (under 3.4).

### 6.5 Leftovers are cleaned up

**Run ended, ticket closed → Resources proven gone**

- **Who and what starts it:** Docket. Host cleanup helper, every 3 minutes
- **Must be true first:** Ticket Done or canceled and run ended; The host can prove identity and safety
- **Clears or records:** Uncertain resources become a hold for producer triage
- **If forgotten:** The epic can't close while ticket resources aren't proven gone.
- **Who can unlock it:** An agent. Producer triages; unresolved ones become an owner choice after a day.
- **Source:** `server/src/domain/resource-cleanup.ts:218`, `server/src/domain/resource-cleanup.ts:243`, `server/src/domain/held-resource-triage.ts:21`, `server/src/domain/held-resource-triage.ts:96`, `server/src/domain/needs-you-routing.ts:812`, `shared/src/workflow/definition.ts:60`

### 6.6 It parks and says why

**Lead run open → Parked on other tickets (or a time)**

- **Who and what starts it:** Implementer. park\_run with waiting\_on items or until
- **Must be true first:** The named items exist and aren't the run's own
- **Clears or records:** Suspends the lease: the claim is kept with no expiry; Frees its run slot
- **If forgotten:** If the agent goes quiet without parking, it loses the claim when the lease ends.
- **Who can unlock it:** An agent. Docket marks it ready to resume within 2 minutes of everything clearing and records one event; the agent's next write resumes it.
- **Source:** `server/src/domain/runs.ts:1996`, `server/src/domain/runs.ts:506`, `server/src/domain/runs.ts:2028`, `server/src/domain/recovery-model.ts:418`, `server/src/domain/wait.ts:869`, `server/src/domain/wait.ts:1007`, `server/src/domain/run-admission.ts:34`

**Lead run open → Parked on the owner**

- **Who and what starts it:** Producer. park\_run with waiting\_on person
- **Must be true first:** Needs You has a current owner action for this ticket or its epic
- **Clears or records:** Suspends the lease
- **If forgotten:** The run is refused the park and told the real next step.
- **Who can unlock it:** An agent. The owner answers; the same agent must be waiting with docket-wait, be told by its coordinator, or make a write. Docket never marks this park ready by itself.
- **Source:** `server/src/domain/runs.ts:2003`, `server/src/domain/person-wait.ts:11`, `server/src/domain/recovery-model.ts:414`, `server/src/domain/conditional-wait.ts:144`, `server/src/domain/wait.ts:801`

**Lead run open → Parked on the coordinator**

- **Who and what starts it:** Implementer. park\_run with waiting\_on orchestrator and a named wake
- **Must be true first:** A wake needs a coordinator wait
- **Clears or records:** Suspends the lease
- **If forgotten:** A missing or overdue wake becomes a Problem for the coordinator.
- **Who can unlock it:** An agent. The coordinator tells the worker to carry on. Docket can't message an Orca session.
- **Source:** `server/src/domain/runs.ts:506`, `server/src/domain/wait.ts:801`, `server/src/domain/needs-you-routing.ts:89`, `skills/docket-coordinator/references/parked-workers.md:24`

**Lead run open → Parked by the coordinator for a limited time**

- **Who and what starts it:** Coordinator. update\_run\_status with park\_minutes
- **Must be true first:** Lease hasn't run out; At most 240 minutes at once and 24 hours since the run's own last sign
- **Clears or records:** Records who parked it and until when
- **If forgotten:** When time runs out the run reopens on a 15-minute lease.
- **Who can unlock it:** Docket, on its own. The sweep ends the park; a live agent continues, a dead one loses the claim.
- **Source:** `server/src/domain/runs.ts:666`, `server/src/domain/runs.ts:619`, `server/src/domain/runs.ts:2230`, `skills/docket-coordinator/references/parked-workers.md:16`

**Run parked, reason cites an owner decision → Held by the owner**

- **Who and what starts it:** Owner. An active owner decision named in the park reason, or a paused project
- **Must be true first:** Nothing
- **Clears or records:** No alerts and never ready to resume while it stands
- **If forgotten:** The run stays held silently.
- **Who can unlock it:** Only the owner. Withdraw or replace the decision.
- **Source:** `server/src/domain/decision-hold.ts:33`, `server/src/domain/recovery-model.ts:427`, `server/src/jobs/sweeper.ts:296`, `skills/docket-coordinator/references/parked-workers.md:40`

Also here: working → parked (under 3.10).

### 6.7 Is the wait over?

Also here: Lead run open → Parked on other tickets (or a time) (under 6.6); Lead run open → Parked on the owner (under 6.6); Lead run open → Parked on the coordinator (under 6.6).

### 6.8 It resumes

**Parked → Lead run open with a fresh lease**

- **Who and what starts it:** Implementer. The run's next write, or the coordinator's resume
- **Must be true first:** Project not paused; No cross-epic ticket link on the ticket
- **Clears or records:** Clears the park reason and what it waited for; Restores needs-input when a question is still open
- **If forgotten:** The claim stays parked forever. After 30 minutes ready, Problems shows it; after 24 hours parked, Problems shows it.
- **Who can unlock it:** An agent. Coordinator resumes the exact run, or the producer takes it over after 2 hours' silence.
- **Source:** `server/src/domain/runs.ts:549`, `server/src/domain/runs.ts:558`, `server/src/mcp/register.ts:184`, `server/src/domain/runs.ts:2063`, `server/src/domain/runs.ts:2135`, `server/src/jobs/sweeper.ts:290`, `server/src/jobs/sweeper.ts:298`

### 6.9 The agent goes silent

**Lead run open, lease passed → Run interrupted; ticket Ready (epic stays In progress)**

- **Who and what starts it:** Docket. Sweep every 15 seconds, or the next claimant
- **Must be true first:** Run is open or waiting for the owner, not parked
- **Clears or records:** Ends child runs; With a named producer: keeps the story for that producer for 30 minutes; Keeps plan, branch, questions and resources
- **If forgotten:** Not possible to forget: the sweep does it.
- **Who can unlock it:** Docket, on its own. Another worker claims the ticket.
- **Source:** `server/src/domain/runs.ts:332`, `server/src/domain/runs.ts:354`, `server/src/domain/runs.ts:2343`, `server/src/jobs/sweeper.ts:120`

**In progress, no lead, reserved for its producer → Ready**

- **Who and what starts it:** Docket. 30 minutes pass with no replacement worker
- **Must be true first:** Still In progress with no lead
- **Clears or records:** Clears the reservation
- **If forgotten:** Not possible to forget: the sweep does it.
- **Who can unlock it:** Docket, on its own. The producer's next worker claims within 30 minutes, or anyone afterwards.
- **Source:** `server/src/domain/runs.ts:2288`, `server/src/domain/runs.ts:2300`, `server/src/config.ts:151`, `server/src/domain/run-activity.ts:78`

**Worker process reported gone → Run ended, ticket Ready, replacement queued**

- **Who and what starts it:** Docket. The runner reports the process gone for 2 minutes
- **Must be true first:** Run isn't parked; No newer sign from the run
- **Clears or records:** Ends the lead and its children with the evidence; At most two replacements, then a producer flag
- **If forgotten:** n/a
- **Who can unlock it:** Docket, on its own. Docket queues a same-branch replacement.
- **Source:** `server/src/domain/worker-supervision.ts:82`, `server/src/domain/worker-supervision.ts:87`, `server/src/domain/worker-supervision.ts:108`, `server/src/domain/worker-supervision.ts:126`, `server/src/domain/dispatcher.ts:437`, `server/src/domain/runs.ts:194`

Also here: working → claimable, or held for the producer (under 3.4).

### 6.10 A new producer is named

**Epic with no or the same producer → Producer recorded**

- **Who and what starts it:** Producer. update\_item producer, or the owner
- **Must be true first:** Item is an epic
- **Clears or records:** Records label and connection
- **If forgotten:** No agent can take over stale claims in the epic.
- **Who can unlock it:** An agent. Any agent can record a producer while none is recorded; the owner can at any time.
- **Source:** `server/src/domain/epic-producer.ts:213`, `server/src/domain/epic-producer.ts:248`, `server/src/domain/claim-takeover.ts:212`

**Epic's producer silent → New producer recorded**

- **Who and what starts it:** Coordinator. update\_item producer by the recorded coordinator
- **Must be true first:** Old producer silent 30 minutes; This connection is recorded as the coordinator on a held run in the epic
- **Clears or records:** Changes the label only: the old lead claim stays
- **If forgotten:** The old name stays and the new producer can't take claims over.
- **Who can unlock it:** Only the owner. The owner sets the producer.
- **Source:** `server/src/domain/epic-producer.ts:256`, `server/src/domain/epic-producer.ts:272`, `server/src/domain/epic-producer.ts:282`

**Epic's producer stale → New producer recorded**

- **Who and what starts it:** Coordinator. docket-producer-replace EPIC NEW-PRODUCER on the host
- **Must be true first:** An existing recorded producer; All its runs parked or expired, and silent 2 hours or reported lost
- **Clears or records:** Changes only the epic's producer; old runs, claims, questions, packets and reservations stay
- **If forgotten:** As above.
- **Who can unlock it:** Only the owner. The owner sets the producer at any time.
- **Source:** `server/src/domain/producer-replace.ts:22`, `server/src/domain/producer-replace.ts:57`, `server/src/domain/producer-replace.ts:85`, `server/src/domain/producer-replace.ts:94`, `skills/docket-producer/references/takeover.md:10`

### 6.11 Is takeover safe?

**Ticket or epic held by a stale run → No lead; In progress becomes Ready**

- **Who and what starts it:** Producer. release\_lead with take\_over
- **Must be true first:** Own live lead run, from this same connection; Label or session matches the epic's recorded producer; Holder parked or lease run out; Holder silent 2 hours, or Orca says it is lost; Not in Review, no open packet; Worktree clean and pushed
- **Clears or records:** Ends the old run and its children; Records who took over, so only that run gets the old run's unread answer; Clears the owner-set status when the item was In progress
- **If forgotten:** A parked claim never ends by itself.
- **Who can unlock it:** An agent. Worktree problems: send a triage agent, then retry. Anything else: the owner.
- **Source:** `server/src/domain/claim-takeover.ts:255`, `server/src/domain/claim-takeover.ts:283`, `server/src/domain/claim-takeover.ts:396`, `server/src/domain/claim-takeover.ts:431`, `server/src/domain/claim-takeover.ts:461`, `server/src/domain/claim-takeover.ts:475`, `server/src/config.ts:153`

### 6.12 The old claim ends

**Ticket held by a stale run → No lead; Ready**

- **Who and what starts it:** Coordinator. Host tool docket-lead-release
- **Must be true first:** Run on the Docket host with its key; Same silence, Review, packet and worktree checks, except that a closed connection counts as not live
- **Clears or records:** Ends the old run and children; Doesn't record a successor run
- **If forgotten:** The claim stays.
- **Who can unlock it:** Only the owner. The owner releases the claim.
- **Source:** `server/src/domain/claim-takeover.ts:345`, `server/src/domain/claim-takeover.ts:360`, `server/src/domain/claim-takeover.ts:480`

Also here: Ticket or epic held by a stale run → No lead; In progress becomes Ready (under 6.11).

### 6.13 The new agent claims it

**Epic held by a parked producer run → Epic led by the recorded producer's new run**

- **Who and what starts it:** Producer. The recorded producer claims the parked epic
- **Must be true first:** Claimant's label or session matches the recorded producer; Old run silent 2 hours (or Orca says it is lost); Epic not in Review and no open packet; Old worktree clean and pushed
- **Clears or records:** Ends the old run and its child runs; Records the checks in a note; Moves In progress to Ready; Doesn't record who took over
- **If forgotten:** The parked claim stays; parked claims never expire.
- **Who can unlock it:** An agent. Retry after the checks pass, or the owner hands the epic off.
- **Source:** `server/src/domain/runs.ts:1249`, `server/src/domain/claim-takeover.ts:326`, `server/src/domain/claim-takeover.ts:396`, `server/src/domain/claim-takeover.ts:461`, `server/src/domain/claim-takeover.ts:481`

### 6.14 Docket restarts

**Runs open, Docket restarts → Runs still open, at least 15 minutes left**

- **Who and what starts it:** Docket. Startup
- **Must be true first:** Nothing
- **Clears or records:** Leads get at least 15 minutes; Children get a 15-minute deadline; Parked runs are untouched
- **If forgotten:** Not possible to forget.
- **Who can unlock it:** Docket, on its own. Startup sweep.
- **Source:** `server/src/domain/runs.ts:2354`, `server/src/domain/runs.ts:2382`, `server/src/jobs/sweeper.ts:106`, `server/src/config.ts:149`

### 6.15 Project paused

**Project active → Project paused**

- **Who and what starts it:** Owner. Pause project
- **Must be true first:** Nothing
- **Clears or records:** New claims and resumes are refused; Parked runs are held with no alerts; Open runs keep working and leases keep running
- **If forgotten:** n/a
- **Who can unlock it:** Only the owner. Only the owner resumes the project.
- **Source:** `server/src/domain/projects.ts:368`, `server/src/domain/project-pause.ts:117`, `server/src/domain/decision-hold.ts:41`, `server/src/domain/runs.ts:2067`, `server/src/domain/runs.ts:2233`

**Project paused → Project active**

- **Who and what starts it:** Owner. Resume project
- **Must be true first:** Nothing
- **Clears or records:** Overdue coordinator parks end at the next sweep; Each run whose tickets cleared gets one ready-to-resume event
- **If forgotten:** Everything parked stays parked with no alert.
- **Who can unlock it:** Only the owner. Resume the project.
- **Source:** `server/src/domain/projects.ts:412`, `server/src/domain/wait.ts:909`, `server/src/domain/runs.ts:2230`, `server/src/domain/project-pause.ts:74`

### 6.16 You release the claim

**working → claimable, or the step the evidence supports**

- **Who and what starts it:** Owner. Release lead claim on the ticket
- **Must be true first:** An active lead
- **Clears or records:** Ends the lead; Recomputes the status, clearing a pin
- **If forgotten:** A dead worker keeps the ticket until its lease ends.
- **Who can unlock it:** Only the owner. The button on the ticket. It skips the Bug check that can stop the automatic path.
- **Source:** `server/src/domain/runs.ts:1598-1633`, `server/src/domain/workflow/transitions.ts:316-327`

**working with no live lead → claimable (Ready)**

- **Who and what starts it:** Owner. Return to Ready on the ticket
- **Must be true first:** In progress with no live lead; A Bug names its regression test
- **Clears or records:** Status Ready; A pin if the evidence says otherwise
- **If forgotten:** The ticket waits for someone to find it in resumable work.
- **Who can unlock it:** Only the owner. The button on the ticket. Clear the pin afterwards if one was set.
- **Source:** `server/src/domain/runs.ts:1663-1709`, `server/src/domain/workflow/transitions.ts:51-81`, `server/src/domain/workflow/transitions.ts:190-191`

**Ticket with a lead → No lead; normally Ready**

- **Who and what starts it:** Owner. Release lead claim on the ticket page
- **Must be true first:** Item is a ticket, not an epic; The button shows for stale or parked runs
- **Clears or records:** Ends the run and its children; Clears the owner-set status; Undo restores the status, never the run
- **If forgotten:** The ticket stays held until the lease runs out; a parked one stays held.
- **Who can unlock it:** Docket, on its own. Lease expiry for open runs only.
- **Source:** `server/src/domain/runs.ts:1598`, `server/src/domain/runs.ts:1607`, `web/src/routes/items/activity/leadActions.tsx:32`, `server/src/domain/runs.ts:145`

**Epic with a lead (Planning, Ready, In progress) → Same status, no lead**

- **Who and what starts it:** Owner. Release lead claim on the epic page
- **Must be true first:** Epic isn't in Review
- **Clears or records:** Ends the run and its children; Keeps status and plan; No undo
- **If forgotten:** The old producer keeps the epic until its lease ends; forever if parked.
- **Who can unlock it:** An agent. The recorded producer takes a stale epic over.
- **Source:** `server/src/domain/runs.ts:1635`, `server/src/domain/runs.ts:1638`, `server/src/domain/runs.ts:1657`

**In progress with no lead → Ready**

- **Who and what starts it:** Owner. Return to Ready
- **Must be true first:** No live lead
- **Clears or records:** Sets an owner-fixed status when Docket's own calculation disagrees
- **If forgotten:** A finished run with no PR leaves the ticket In progress. Agents can still resume it; Docket's dispatcher won't.
- **Who can unlock it:** An agent. Any worker claims it from the resumable list.
- **Source:** `server/src/domain/runs.ts:1663`, `server/src/domain/runs.ts:1696`, `server/src/domain/workflow/transitions.ts:51`, `server/src/domain/dispatcher.ts:354`

## Page 7 Your decisions

### 7.1 An agent asks

**Agent working → Question open in Needs You**

- **Who and what starts it:** Producer. ask\_owner
- **Must be true first:** No other open question on this item; No unread answer on this item; No existing decision already settles it; Asked from the run's own connection
- **Clears or records:** The run shows needs input
- **If forgotten:** The wait is invisible to the owner. Docket flags some of these to the coordinator.
- **Who can unlock it:** An agent. Ask the question on the item itself.
- **Source:** `server/src/domain/messages.ts:732`, `server/src/domain/messages.ts:780`, `server/src/domain/messages.ts:792`, `server/src/domain/messages.ts:797`, `server/src/domain/needs-you-routing.ts:85`, `server/src/domain/wait.ts:700`

**Question open → Withdrawn**

- **Who and what starts it:** Producer. withdraw\_decision
- **Must be true first:** The asking run or its coordinator; the owner only once the asking run has ended
- **Clears or records:** Returns the run from needs input to open
- **If forgotten:** It blocks a newer question on the same item.
- **Who can unlock it:** Docket, on its own. Docket withdraws unanswered questions when the item closes.
- **Source:** `server/src/domain/messages.ts:982`, `server/src/domain/messages.ts:1029`, `server/src/domain/messages.ts:1065`, `server/src/domain/closed-questions.ts:11`, `server/src/jobs/startup.ts:52`

### 7.2 You answer in Needs You

**Question open → Answered, unread**

- **Who and what starts it:** Owner. Answer in Needs You or on the item
- **Must be true first:** A listed option or free text
- **Clears or records:** Records the answer and, when offered, a typed approval; Queues a relay for the recorded coordinator; Approves known gaps when that was the question and nothing changed
- **If forgotten:** The question stays open with no deadline; only dependent work stops.
- **Who can unlock it:** Only the owner. Answer, or let the agent withdraw it.
- **Source:** `server/src/domain/messages.ts:870`, `server/src/domain/messages.ts:905`, `server/src/domain/messages.ts:927`, `server/src/domain/messages.ts:950`, `server/src/domain/messages.ts:976`

### 7.3 The agent is told

Also here: Run parked, reason cites an owner decision → Held by the owner (under 6.6).

### 7.4 It reads your answer

**Answered, unread → Answer delivered once**

- **Who and what starts it:** Producer. get\_item by the run entitled to it
- **Must be true first:** The asking run; after it ends, the item's next lead; after a takeover, only the run that took over
- **Clears or records:** Marks it read; needs-input returns to open
- **If forgotten:** No new question can be asked on the item until the answer is read.
- **Who can unlock it:** An agent. The right run calls get\_item. With no lead, the owner or coordinator marks the answer moot.
- **Source:** `server/src/domain/messages.ts:366`, `server/src/domain/messages.ts:415`, `server/src/domain/messages.ts:426`, `server/src/domain/messages.ts:780`, `server/src/domain/messages.ts:1021`

**Answer waiting for an agent that asked before claiming and is gone → Answer sent to a chosen agent**

- **Who and what starts it:** Owner. Choose and confirm a live successor
- **Must be true first:** A connected, unparked lead on the item or epic
- **Clears or records:** Records the chosen session
- **If forgotten:** The answer sits unread.
- **Who can unlock it:** An agent. The item's next lead can also read it.
- **Source:** `server/src/domain/messages.ts:387`, `server/src/domain/messages.ts:405`, `server/src/domain/needs-you-routing.ts:721`, `server/src/domain/needs-you-routing.ts:744`

### 7.5 Work continues

The agent carries on from its saved plan. Nothing further is recorded.

### 7.6 Planning documents

**Planning set sent for approval → Approved, or sent back**

- **Who and what starts it:** Owner. Answer the planning approval question
- **Must be true first:** Question still open
- **Clears or records:** Records the approval
- **If forgotten:** The epic stays in Planning.
- **Who can unlock it:** Only the owner. Answer on the epic's Planning tab.
- **Source:** `server/src/domain/messages.ts:910`, `server/src/domain/needs-you-routing.ts:683`, `server/src/domain/needs-you-routing.ts:990`

### 7.7 A review packet

**Packet open in Needs You → Decided**

- **Who and what starts it:** Owner. Approve, ask for changes or defer each item
- **Must be true first:** Packet current, with at least one step only the owner can check
- **Clears or records:** Approve on an epic starts the release; Changes create a checklist item or a Bug; A ticket's lead ends when the review closes it
- **If forgotten:** The item waits in Review with no deadline.
- **Who can unlock it:** Only the owner. Decide the packet, or Back to Planning.
- **Source:** `server/src/domain/review-decisions.ts:435`, `server/src/domain/review-decisions.ts:588`, `server/src/domain/review-decisions.ts:627`, `server/src/domain/needs-you-routing.ts:452`, `server/src/domain/needs-you-routing.ts:463`, `shared/src/workflow/definition.ts:194`

Also here: working or in\_merge (In progress) → checkpoint (Review) (under 3.8); checkpoint → delivered (under 3.8); checkpoint → working (In progress) (under 3.8).

### 7.8 Known gaps

**Ready refused for known gaps → Gaps approved**

- **Who and what starts it:** Owner. Docket asks by itself; or approve on the item page
- **Must be true first:** Item still in Planning with the same gaps
- **Clears or records:** Approves every open gap and moves a ticket to Ready
- **If forgotten:** The item stays in Planning.
- **Who can unlock it:** Only the owner. Answer the question, or Approve gaps and move to Ready.
- **Source:** `server/src/domain/epic-readiness.ts:511`, `server/src/domain/epic-readiness.ts:523`, `server/src/domain/items.ts:1013`, `server/src/domain/items.ts:1022`

Also here: Planning / verify with gaps → Ready / approved (under 2.9); Planning with an open known gap → claimable (under 4.15).

### 7.9 New scope

Also here: owner\_scope\_decision → readiness\_check or claimable (under 4.7); owner\_scope\_decision → Inbox, outside the epic (under 4.7); owner\_scope\_decision → canceled (under 4.7).

### 7.10 Workflow and agent file changes

**Change proposed to agent files or Workflow notes → Approved or declined**

- **Who and what starts it:** Owner. Decide on the Agent files page
- **Must be true first:** Nothing
- **Clears or records:** A newer proposal from the same run replaces its older one
- **If forgotten:** The proposal stays pending; current rules keep applying.
- **Who can unlock it:** Only the owner. Decide it, or the proposer withdraws it.
- **Source:** `server/src/domain/agent-proposals.ts:142`, `server/src/domain/agent-proposals.ts:257`, `server/src/domain/agent-proposals.ts:377`, `server/src/domain/agent-proposals.ts:399`, `server/src/domain/needs-you-routing.ts:1020`

### 7.11 A protected action

**Agent needs a protected action → Approval recorded**

- **Who and what starts it:** Owner. Approve the typed grant in an answer, or pre-approve a declared host step
- **Must be true first:** Exact action, target, environment, expiry and number of uses
- **Clears or records:** Records the approval; a pre-approval lasts 7 days and works once
- **If forgotten:** The agent must ask again; the action stays blocked.
- **Who can unlock it:** Only the owner. Approve again.
- **Source:** `server/src/domain/owner-grants.ts:612`, `server/src/domain/owner-grants.ts:616`, `server/src/domain/owner-grants.ts:535`, `server/src/domain/owner-grants.ts:94`

**Approval recorded → Use reserved, then confirmed**

- **Who and what starts it:** Implementer. Reserve, act, then record the receipt
- **Must be true first:** An open run on that item; Approval still valid; for a pre-approved host step, the PR has merged and nothing blocks it
- **Clears or records:** Reserves one use for 5 minutes; the use stays counted
- **If forgotten:** The use stays spent and unresolved; only the same run can settle it.
- **Who can unlock it:** Only the owner. Withdraw the old approval and give a new one.
- **Source:** `server/src/domain/owner-grants.ts:737`, `server/src/domain/owner-grants.ts:798`, `server/src/domain/owner-grants.ts:827`, `server/src/domain/owner-grants.ts:835`, `server/src/domain/owner-grants.ts:939`, `server/src/domain/owner-grants.ts:99`

### 7.12 Change a status by hand

**Status calculated by Docket → Status fixed by the owner**

- **Who and what starts it:** Owner. An owner status move that Docket's calculation disagrees with
- **Must be true first:** Nothing
- **Clears or records:** All automatic status moves stop for that item
- **If forgotten:** The item never moves by itself again.
- **Who can unlock it:** Only the owner. Clear pin on the ticket, or 'Let Docket set the status' on the epic. Releasing a ticket's lead also clears it.
- **Source:** `server/src/domain/workflow/transitions.ts:51`, `server/src/domain/workflow/transitions.ts:233`, `server/src/jobs/workflow-reconcile.ts:23`, `server/src/domain/items.ts:1207`, `web/src/routes/items/ItemHeader.tsx:265`, `web/src/routes/items/EpicMenu.tsx:140`, `server/src/domain/runs.ts:1580`

Also here: Any status with an owner hold → The status Docket computes (under 2.12); any status, pinned → the computed status (under 3.13).

### 7.13 Send an epic back to Planning

**Ready, In progress or Review → Planning, no lead**

- **Who and what starts it:** Owner. Back to Planning
- **Must be true first:** Nothing
- **Clears or records:** Ends lead and child runs; Withdraws the open review packet; Clears known-gap approval; May fix the status by hand when Docket disagrees
- **If forgotten:** n/a
- **Who can unlock it:** An agent. A producer claims the epic again and re-plans.
- **Source:** `server/src/domain/items.ts:1025`, `server/src/domain/items.ts:1028`, `server/src/domain/items.ts:1034`, `server/src/domain/items.ts:1058`

Also here: Ready, In progress or Review → Planning (owner-held) (under 2.12).

### 7.14 Release or hand off a claim

Also here: working → claimable, or the step the evidence supports (under 6.16); Ticket with a lead → No lead; normally Ready (under 6.16); Epic with a lead (Planning, Ready, In progress) → Same status, no lead (under 6.16).

### 7.15 Pause the project

Also here: Project active → Project paused (under 6.15); Project paused → Project active (under 6.15).

### 7.16 Undo

**Owner just made a change → Change reversed**

- **Who and what starts it:** Owner. Undo within 60 seconds
- **Must be true first:** Nothing else touched it since; The agent hasn't read the answer
- **Clears or records:** Restores statuses; never restores an ended run
- **If forgotten:** The change stands.
- **Who can unlock it:** Only the owner. Make the opposite change.
- **Source:** `server/src/domain/undo.ts:27`, `server/src/domain/undo.ts:138`, `server/src/domain/undo.ts:145`

### 7.17 A Problem no agent fixes

**Something needs attention → Listed in Needs You, or under Agents are handling**

- **Who and what starts it:** Docket. Every read of Needs You
- **Must be true first:** A current question with options, packet, proposal, design review or scope choice
- **Clears or records:** Nothing is stored; each row disappears when its cause does
- **If forgotten:** n/a
- **Who can unlock it:** Docket, on its own. Problems that only agents can fix pass from producer to coordinator when overdue, never to the owner.
- **Source:** `server/src/domain/needs-you-routing.ts:46`, `server/src/domain/needs-you-routing.ts:121`, `server/src/domain/needs-you-routing.ts:392`, `server/src/domain/needs-you-routing.ts:430`, `server/src/domain/needs-you-routing.ts:478`

## Page 8 Delivery

### 8.1 PR opened

Also here: working → in\_merge (under 3.4).

### 8.2 Checks pass?

**PR open as a draft → PR checked**

- **Who and what starts it:** Implementer. Mark the PR ready for review
- **Must be true first:** Not a draft; drafts run no CI
- **Clears or records:** Build and browser test results
- **If forgotten:** A draft PR gets no checks, so it never enters the queue.
- **Who can unlock it:** An agent. Mark it ready.
- **Source:** `.github/workflows/ci.yml:5-38`

### 8.3 Independent review if risky

The implementer asks for an independent review when the change is risky (workflow notes). Docket does not enforce this.

### 8.4 Merge queue

**PR checked → merged**

- **Who and what starts it:** Implementer. Queue the PR with Mergify
- **Must be true first:** build and e2e pass on the PR; The full suite also passes on the combined batch of up to 3 PRs
- **Clears or records:** The merge on GitHub
- **If forgotten:** The PR waits.
- **Who can unlock it:** An agent. Read the failure, fix it and queue again. Two failed batches in a row on the same job raise a merge-queue problem.
- **Source:** `.mergify.yml:1-26`, `server/src/domain/sync.ts:129-213`

**reviewed PR head → merged**

- **Who and what starts it:** Implementer. tools/docket-deliver with one reviewed head
- **Must be true first:** The exact reviewed head, not a draft
- **Clears or records:** A report on the host only; Docket does not change
- **If forgotten:** It reports held or waiting and stops.
- **Who can unlock it:** An agent. Settle the hold, then run it again. The implementer links the PR and records checks in Docket.
- **Source:** `tools/docket-deliver/README.md:42-45`

### 8.5 GitHub sync tells Docket

**merged on GitHub → merged in Docket**

- **Who and what starts it:** Docket. Docket Sync on the host sends PR and deployment facts
- **Must be true first:** The host task runs and gh is signed in
- **Clears or records:** PR state, links, CI and deployments; Every ticket the batch touches is re-checked in the same write
- **If forgotten:** Tickets stop moving on merges and deployments. Docket then treats the old facts as stale.
- **Who can unlock it:** Docket, on its own. The host retries after 60 seconds, rising to 30 minutes. Docket shows a sync problem.
- **Source:** `tools/docket-sync/lib/runner.mjs:134-153`, `server/src/domain/sync.ts:995-1122`, `server/src/domain/sync.ts:533-695`

**merged on GitHub → merged in Docket**

- **Who and what starts it:** Implementer. link\_artifact with the merged PR
- **Must be true first:** A run on this ticket
- **Clears or records:** PR record marked as reported
- **If forgotten:** A report from another run never proves the merge.
- **Who can unlock it:** An agent. Report it again from a run on this ticket.
- **Source:** `server/src/domain/workflow/facts.ts:81-104`, `server/src/domain/workflow/facts.ts:152`

### 8.6 Image is published

**merged on main → image available**

- **Who and what starts it:** Docket. The image workflow runs on each main commit and release tag
- **Must be true first:** A main commit or a version tag
- **Clears or records:** An image per commit; release details per tag
- **If forgotten:** Staging and deploying stop because the image is missing.
- **Who can unlock it:** An agent. Re-run the failed workflow.
- **Source:** `.github/workflows/image.yml:27-32`, `tools/docket-deploy/lib/deploy.mjs:109-142`

### 8.7 Staged on docket-dev

**image available → candidate running on docket-dev**

- **Who and what starts it:** Producer. docket-deploy stage
- **Must be true first:** CI green and image published; Host checks pass
- **Clears or records:** A fresh production backup restored into docket-dev; Production is not changed
- **If forgotten:** The owner reviews an old version.
- **Who can unlock it:** An agent. Read the hold reason and run it again.
- **Source:** `tools/docket-deploy/lib/deploy.mjs:109-228`

### 8.8 Version offered to you

**work Done, not in production → owner asked to update**

- **Who and what starts it:** Docket. Docket compares finished work with the running version
- **Must be true first:** Production updates belong to the owner
- **Clears or records:** One grouped action
- **If forgotten:** Finished work waits outside production. If the running version is unknown, Docket shows no action.
- **Who can unlock it:** Only the owner. Update production, or defer it.
- **Source:** `server/src/domain/production-pending.ts:77-224`

**commit on main → version offered in Settings, Updates**

- **Who and what starts it:** Producer. Push a version tag
- **Must be true first:** CI and image green
- **Clears or records:** Release notes and image details
- **If forgotten:** Settings offers nothing new.
- **Who can unlock it:** An agent. Cut the release. The host looks for releases hourly.
- **Source:** `docs/RELEASING.md:26-47`, `tools/docket-deploy/lib/updater.mjs:19-20`

### 8.9 You press Update

**version offered → update requested**

- **Who and what starts it:** Owner. Update in Settings, Updates
- **Must be true first:** The owner, in the browser; Newer than the running version; No other request pending
- **Clears or records:** A request that expires after 10 minutes
- **If forgotten:** If the host updater is off, the request expires and nothing happens.
- **Who can unlock it:** Only the owner. Start the host updater and ask again.
- **Source:** `server/src/domain/updater.ts:302-362`, `shared/src/api/updater.ts:29-33`

### 8.10 The updater swaps versions

**update requested → new version running**

- **Who and what starts it:** Docket. The host updater swaps production and reads it back
- **Must be true first:** Backup, dev copy and readback pass
- **Clears or records:** Outcome and restore point; Open runs are kept through the restart
- **If forgotten:** Waiting work is not released until Docket knows the running version.
- **Who can unlock it:** Docket, on its own. The updater reports the result.
- **Source:** `tools/docket-deploy/lib/deploy.mjs:176-330`, `server/src/domain/updater.ts:403-533`, `server/src/domain/runs.ts:2354-2380`

### 8.11 New version is live

**new version running → release evidence recorded**

- **Who and what starts it:** Promote tool. A smoke check after promotion, or a check named Production smoke
- **Must be true first:** A current owner approval, for a promotion; The commit and deployed version
- **Clears or records:** Pass or fail
- **If forgotten:** The epic does not close. Ticket states do not change.
- **Who can unlock it:** An agent. Record the smoke check. A settled promotion step cannot be retried; it needs a new owner-reviewed round.
- **Source:** `server/src/api/agent-promote.ts:50-181`, `server/src/domain/workflow/facts.ts:1058-1076`

Also here: update requested → new version running (under 8.10).

### 8.12 Held: production unchanged

**update requested → held (production unchanged)**

- **Who and what starts it:** Docket. A check fails before the swap
- **Must be true first:** Too busy, or a failed host check, backup or dev copy
- **Clears or records:** The reason, in the update history
- **If forgotten:** Production stays on the old version.
- **Who can unlock it:** Only the owner. Read the reason and press Update again.
- **Source:** `tools/docket-deploy/lib/updater.mjs:268-289`, `tools/docket-deploy/lib/deploy.mjs:88-106`, `tools/docket-deploy/lib/census.mjs:68-119`

### 8.13 Rolled back with its data

**swap or readback failed → previous version and data restored**

- **Who and what starts it:** Docket. Readback fails, or the updater stopped in the middle of the swap
- **Must be true first:** The backup and the previous image
- **Clears or records:** Restores the image and the earlier database
- **If forgotten:** Writes made after the backup may be gone.
- **Who can unlock it:** An agent. Check what happened in that window and record it again.
- **Source:** `tools/docket-deploy/lib/deploy.mjs:267-323`, `tools/docket-deploy/lib/updater.mjs:161-213`

### 8.14 Rollback fails

**rollback running → recovery needed**

- **Who and what starts it:** Docket. A rollback step fails
- **Must be true first:** None
- **Clears or records:** Exact recovery steps
- **If forgotten:** Docket may be down, so it cannot show the problem. The steps are on the host.
- **Who can unlock it:** Only the owner. Follow the printed steps on the host.
- **Source:** `tools/docket-deploy/lib/deploy.mjs:267-323`, `tools/docket-deploy/lib/rollback.mjs:72-148`

### 8.15 The updater is not running

The host updater is offline. Start it and press Update again; see F8.13 and F8.14.

## Page 10 Handoff checklist

What each handoff leaves behind, and whether it can lock work up.

| Handoff | Lead claim | Child runs | Resources | Park or wait | Open questions | Review packet | Producer name | Status | Status hold | Worker entry |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Agent finishes** | Cleared | Cleared | **Can lock**: Holds the release until proven gone | Harmless: Nothing to clear | **Can lock**: Old question blocks new ones [DKT-565](http://localhost:7420/items/DKT-565) | Harmless | Harmless: Kept; ticket reserved 30 min | **Can lock**: An epic in Review can't be claimed again [DKT-546](http://localhost:7420/items/DKT-546) | **Can lock**: Stays until you clear it | **Can lock**: Stays open if its runner is gone [DKT-557](http://localhost:7420/items/DKT-557) |
| **Agent parks** | **Can lock**: Never runs out; needs takeover [DKT-569](http://localhost:7420/items/DKT-569) | Harmless | Harmless | **Can lock**: Waits on you never clear by themselves [DKT-566](http://localhost:7420/items/DKT-566) | Harmless | Harmless | Harmless | Harmless | Harmless | Harmless: Kept, slot is freed |
| **Claim runs out** | Cleared | Cleared | **Can lock**: Holds the release until proven gone | Harmless: Nothing to clear | **Can lock**: Old question blocks new ones [DKT-565](http://localhost:7420/items/DKT-565) | Harmless | Harmless: Kept; ticket reserved 30 min | **Can lock**: A started epic can drop to Ready [DKT-555](http://localhost:7420/items/DKT-555) | **Can lock**: Stays until you clear it | **Can lock**: Stays open if its runner is gone [DKT-557](http://localhost:7420/items/DKT-557) |
| **Agent releases** | Cleared | Cleared | **Can lock**: Holds the release until proven gone | Cleared | **Can lock**: Old question blocks new ones [DKT-565](http://localhost:7420/items/DKT-565) | Harmless | Harmless: Kept; ticket reserved 30 min | Harmless: Recalculated | Harmless: Cleared on a ticket; kept on an epic | **Can lock**: Stays open if its runner is gone [DKT-557](http://localhost:7420/items/DKT-557) |
| **You release or hand off** | **Can lock**: Refused for an epic in Review [DKT-546](http://localhost:7420/items/DKT-546) | Cleared | **Can lock**: Holds the release until proven gone | Cleared | **Can lock**: Old question blocks new ones [DKT-565](http://localhost:7420/items/DKT-565) | Harmless | **Can lock**: Still the old producer until changed [DKT-572](http://localhost:7420/items/DKT-572) | Harmless: Ticket recalculated; epic unchanged | Harmless: Cleared on a ticket; kept on an epic | **Can lock**: Stays open if its runner is gone [DKT-557](http://localhost:7420/items/DKT-557) |
| **Takeover** | **Can lock**: Refused if the old worktree can't be read [DKT-540](http://localhost:7420/items/DKT-540) | Cleared | **Can lock**: Holds the release until proven gone | Cleared | **Can lock**: Your answer can become unreadable [DKT-550](http://localhost:7420/items/DKT-550) | Harmless: An open packet refuses the takeover | Harmless: Must already be the new one | **Can lock**: A started epic drops to Ready [DKT-555](http://localhost:7420/items/DKT-555) | Harmless: Cleared if In progress | **Can lock**: Stays open if its runner is gone [DKT-557](http://localhost:7420/items/DKT-557) |
| **Producer renamed only** | **Can lock**: The old claim stays [DKT-572](http://localhost:7420/items/DKT-572) | Harmless | Harmless | **Can lock**: Old producer stays parked [DKT-572](http://localhost:7420/items/DKT-572) | Harmless: Still belong to the old run | Harmless | Cleared: Changed | Harmless | Harmless | Harmless |
| **Docket restarts** | Harmless: Kept at least 15 min | Harmless: Kept 15 min | Harmless | Harmless | Harmless | Harmless | Harmless | Harmless: Recalculated | Harmless | Harmless: Runner reconnects |
| **Sent back to Planning** | Cleared | Cleared | **Can lock**: Holds the release until proven gone | Cleared | **Can lock**: Stops planning being verified [DKT-547](http://localhost:7420/items/DKT-547) | Cleared: Withdrawn | Harmless | Cleared: Planning | **Can lock**: A hidden hold stops Ready [DKT-547](http://localhost:7420/items/DKT-547) | **Can lock**: Stays open if its runner is gone [DKT-557](http://localhost:7420/items/DKT-557) |
| **Canceled** | Cleared | Cleared | Harmless: Can hold the parent epic | **Can lock**: Others waiting on it never clear [DKT-566](http://localhost:7420/items/DKT-566) | Cleared: Withdrawn | Cleared: Withdrawn | Harmless | Cleared: Canceled | Harmless: Ignored | **Can lock**: Stays open if its runner is gone [DKT-557](http://localhost:7420/items/DKT-557) |
| **Project paused** | Harmless: Kept; open ones can run out | Harmless | Harmless | Harmless: Held until you resume | **Can lock**: Your answer never wakes its producer [DKT-556](http://localhost:7420/items/DKT-556) | Harmless | Harmless | Harmless | Harmless | Harmless: No new starts |
