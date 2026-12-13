# Gaps found by the workflow map

The map shows 115 ways work can go wrong on pages 2 to 8: 36 handled by Docket, 30 that rely on an agent following instructions, and 49 with a gap. Some gaps appear on more than one page. Numbers like F5.5 match the boxes on the [map](docket-workflow.drawio).

Page numbers and findings are from main at `ea65f99c`, 2026-12-13. Ticket status lives in Docket, not here.

## Filed from this review, most urgent first

| Ticket | Priority | Problem | On the map | Way out today |
| --- | --- | --- | --- | --- |
| [DKT-545](http://localhost:7420/items/DKT-545) | P1 | One Bug without a regression test line stops the lease clean-up for every project | F3.6, F6.13 | Release the lead on that Bug, or add its regression test line. |
| [DKT-546](http://localhost:7420/items/DKT-546) | P1 | An epic in Review that loses its producer cannot be claimed, taken over or handed off | F5.5, F5.12, F6.16, F7.13 | "Ask for a fresh packet" works while the packet is open. With findings being fixed, the owner has to send the epic back to Planning, cancel the Bugs or move them out. |
| [DKT-547](http://localhost:7420/items/DKT-547) | P1 | Sending an epic back to Planning locks its status, and the old approval still counts | F2.10, F2.11, F7.12 | The owner moves the epic to Ready or clears the status hold. |
| [DKT-548](http://localhost:7420/items/DKT-548) | P1 | An accepted release can stay at Promoting or Promote failed with no retry and no alert | F5.7, F5.11 | File and finish a Bug on the epic to force a new review round, send the epic back to Planning, or the owner marks it Done. None of these is named in the product. |
| [DKT-549](http://localhost:7420/items/DKT-549) | P1 | Deferring a review item traps the epic or ticket: no decision left and no way to finish | F3.12, F5.14, F7.6 | Epic: declare exactly the same review text again, or the owner marks it Done. Ticket: cancel it, or open another PR to allow a new packet (not tested). |
| [DKT-550](http://localhost:7420/items/DKT-550) | P1 | An owner answer can become unreadable after a takeover, and then blocks every new question | F6.19, F7.4 | Release the lead, mark the answer moot, claim again and ask again. The old run's recorded coordinator may still collect it. |
| [DKT-551](http://localhost:7420/items/DKT-551) | P2 | A Bug filed while a release packet is open leaves the producer unable to send a new one | F4.7, F5.6 | The owner clicks "Ask for a fresh packet" or decides the old packet. |
| [DKT-552](http://localhost:7420/items/DKT-552) | P2 | A release can be accepted and promoted while some of its review items were never shown to the owner | F5.4 | None once promotion starts. Until then, agents have to remember to send every item in one packet. |
| [DKT-553](http://localhost:7420/items/DKT-553) | P2 | Merging a ticket before its review packet puts it in Review with nothing to review | F3.11, F3.13 | Open another PR so the ticket counts as In progress long enough to send the packet. Removing the review item closes the ticket unreviewed. |
| [DKT-554](http://localhost:7420/items/DKT-554) | P2 | Answering a scope question is refused when the epic has no producer and another scope check is waiting | F4.5, F7.8 | A new producer claims the epic, then the owner answers again. |
| [DKT-555](http://localhost:7420/items/DKT-555) | P2 | Replacing the producer of a started epic moves it back to Ready, and it may then fall to Planning | F6.18 | A fresh readiness check, or the owner moves it to Ready. |
| [DKT-556](http://localhost:7420/items/DKT-556) | P2 | A producer run by Docket is not woken during release review, or for anything that happened during a pause | F6.21, F7.3 | Send the producer a chat message. |
| [DKT-557](http://localhost:7420/items/DKT-557) | P2 | Docket never restarts a ticket when the runner that held its worker is gone, and can restart a failing one forever | F6.1, F6.2 | Bring the same runner back with its saved state, or start a worker another way. For the loop, hold the project or epic in worker settings. |
| [DKT-558](http://localhost:7420/items/DKT-558) | P2 | With a named review environment, Design tickets and hand-linked PRs never count as deployed | F3.10 | Send a review packet before the merge so the owner's approval closes it, or cancel it. |
| [DKT-559](http://localhost:7420/items/DKT-559) | P2 | Docket closes a ticket while its worker still holds it or has listed unfinished work | F3.14 | None for the list; it stays only in the run history. The claim waits for the worker to finish or someone to release it. |
| [DKT-560](http://localhost:7420/items/DKT-560) | P2 | Docket names the wrong next step in four situations | F2.7, F2.8, F3.3, F3.9 | Agents have to work it out from the refusal text or their instructions. |
| [DKT-561](http://localhost:7420/items/DKT-561) | P3 | A ticket split off during Build lands in Inbox without being flagged for triage | F4.9 | The owner moves it to Planning. |
| [DKT-562](http://localhost:7420/items/DKT-562) | P3 | If the producer ends its run before the postmortem, only the owner can finish the epic | F5.9 | The owner writes it. Reopening the epic may also work, but that was not tested. |

Each ticket has the evidence, a suggested fix and acceptance criteria. Docket marks them Needs shaping until the parts they change are declared.

## Already had a ticket

| Ticket | Problem | On the map |
| --- | --- | --- |
| [DKT-439](http://localhost:7420/items/DKT-439) | Planning asks for an approval there is nothing to answer, or loses one silently | F2.3, F2.4, F2.12, F7.5 |
| [DKT-540](http://localhost:7420/items/DKT-540) | Takeover refused when the old worktree cannot be read | F6.15 |
| [DKT-541](http://localhost:7420/items/DKT-541) | A producer run by Docket is not woken in Planning | F7.2 |
| [DKT-534](http://localhost:7420/items/DKT-534) | A readiness pass opens the ticket despite blocking gaps | F4.4 |
| [DKT-380](http://localhost:7420/items/DKT-380) | Marking an epic Done by hand skips the postmortem | F5.15 |
| [DKT-537](http://localhost:7420/items/DKT-537) | The delivery tool gives up before checks exist | F8.2 |
| [DKT-500](http://localhost:7420/items/DKT-500) | The release check fails with "fetch failed" | F8.6 |
| [DKT-501](http://localhost:7420/items/DKT-501) | "Update when quiet" never finishes | F8.7 |
| [DKT-503](http://localhost:7420/items/DKT-503) | A stray parked run blocks the update | F8.8 |
| [DKT-504](http://localhost:7420/items/DKT-504) | A retried update shows the old result | F8.10 |
| [DKT-385](http://localhost:7420/items/DKT-385) | A failed reinstall can disable the Update button | F8.14 |

## Not filed, and why

| On the map | Problem | Way out today | Why not filed |
| --- | --- | --- | --- |
| F7.16 | Overdue Problems pass from the producer to the coordinator, never to the owner's action list. If there is no running coordinator, nobody is told. | The rows stay visible under Agents are handling, marked escalated. The owner has to look. | Needs the owner's choice. BUILD_SPEC keeps these with agents, so it looks deliberate. |
| F8.5 | A PR names a Planning ticket that Docket wants to open but that lacks required shared parts. Docket refuses the whole GitHub batch. | Declare the missing parts on the ticket. Settings does not show which ticket caused it, so the owner sees old sync data, not the cause. | Suspected. The refusal was reproduced only by setting the state by hand. |
| F5.10 | A reviewed Bug closes after the last packet, or a ticket is added, once the epic is already Done but before the postmortem. Docket then calculates that the epic should not be Done. | Owner writes the postmortem, or someone reopens the epic. I did not prove every way a ticket can join a Done epic. | Suspected. Not proven that work can join a Done epic this way. |
| F7.10 | Only the run that reserved an approval can report what happened. If it ends first, the use stays unresolved. | The owner withdraws the old approval, checks what really happened on the host, then approves again. The refusal doesn't say to withdraw. | Low impact, and the owner can recover it. |
| not drawn | An older epic misses a status move. The 5-minute catch-up job deliberately skips these epics. | Any workflow event on the epic recomputes it; clearing an owner hold also does. | Low impact. Only affects epics older than the current workflow. |
| F6.6 | The runner renews the claim every 30 seconds while the agent process is alive, even if the agent does nothing. The claim never expires, the producer can't take over a live holder, and the ticket page hides the release button because the run looks live. The documented owner Stop isn't built on the server. | Docket marks the worker stalled after 30 minutes and wakes a hosted producer once. The producer or owner can send it a message, or the runner can be stopped, which frees the ticket. | Covered by instructions. The owner Stop in BUILD_SPEC is not built; check DKT-453 first. |
| F8.11 | An update fails after agents or GitHub sync wrote to Docket. | Check merges from that window and link any missing PR from the ticket's run. | Suspected, and only after a failed update. |

## Rely on instructions only

Nothing in Docket enforces these. They work while agents follow their skill.

| On the map | What can go wrong |
| --- | --- |
| F2.1 | No producer picks it up. It waits until someone starts one. |
| F2.4 ([DKT-439](http://localhost:7420/items/DKT-439)) | A document changes while your question is open. Approve fails until the planner asks again. |
| F2.7 ([DKT-560](http://localhost:7420/items/DKT-560)) | Gaps found, but Docket still names the verifier as next. The producer must send it to the planner. |
| F2.8 ([DKT-560](http://localhost:7420/items/DKT-560)) | An estimate or declaration is missing. Docket skips the move and only writes to the server log. |
| F2.15 | A pass alone never moves it. You have to move it to Ready. |
| F3.2 | The other ticket is Done but its merged PR was never linked. This one stays blocked until it is. |
| F3.3 ([DKT-560](http://localhost:7420/items/DKT-560)) | The epic has no producer. It says "Claim and build", but every claim is refused. |
| F3.8 | Sync missed the PR and the producer linked it. Only a link from the ticket's own run counts. |
| F3.9 ([DKT-560](http://localhost:7420/items/DKT-560)) | A check has no evidence, but the next step says to confirm the environment. |
| F3.15 | Waiting on you: your answer does not mark it ready to resume. The agent has to be listening. |
| F3.20 | Agents parked on this ticket never become ready until they change what they wait for. |
| F4.1 | Nobody gives a reason. The digest lists it, and the epic cannot release until someone does. |
| F4.6 | The question was withdrawn, but the ticket still says you must decide. |
| F4.11 | Only Bugs can start in Review. The epic has to return to In progress first. |
| F5.8 | A Bug closes during promotion. The acceptance no longer counts; review again. |
| F5.13 | Nobody classifies it. The epic cannot release until someone does. |
| F5.16 | The ticket closes while the epic still has review items open. Send a packet for those. |
| F6.4 | Without the bridge or a saved session, someone has to release the old claim. |
| F6.5 | Connected but doing nothing. The claim never runs out; the producer gets a "quiet" flag. |
| F6.6 | A worker Docket started hangs. It keeps the claim, and the page hides the release button. |
| F6.7 | It finishes with no PR. The ticket stays In progress and Docket does not restart it. |
| F6.10 | It waits on you or the coordinator. Docket never marks that ready by itself. |
| F6.11 | It waits on a canceled ticket. It never clears until the agent changes the wait. |
| F6.14 | Only the name changes. The old claim and its questions stay until someone takes over. |
| F7.1 | An older question is still open. The new agent cannot ask until you answer or dismiss it. |
| F7.7 | The gaps changed after you were asked. Your approval is saved but approves nothing. |
| F8.1 | A check fails. The implementer has to notice and fix it. |
| F8.3 | A conflict or failed batch drops the PR. Someone has to queue it again. |
| F8.11 | Suspected: merges from that window may not be sent again. Link them by hand. |
| F8.12 | Recovery steps have to be done on the host by hand. |

### Smaller cases left off the diagram

| How it is handled | What can go wrong | Way out |
| --- | --- | --- |
| Handled | An agent tries to cancel a ticket whose worker was stopped for its budget. | The producer arranges the successor, or the owner cancels it. |
| Handled | Takeover and the host replace tool both need an already recorded producer. | Any agent can record itself when no producer is recorded; or the owner sets one or hands the epic off. Tickets can also be released by the host tool. |
| Handled | The reservation compares producer names exactly, while takeover ignores capitals, dashes and underscores. A new producer name, or a worker that claims without naming a producer as the skills say, is refused. | The reservation runs out after 30 minutes and the ticket returns to Ready. |
| Instructions only | A child run has no lease, so nothing ends it while its lead lives. | The lead finishes the child, or it ends with the lead or after a restart. |
| Handled | The parked run can't do any write, including finishing or releasing its own claim, because every write first resumes it and resuming refuses such a link. | The producer removes the link (it shows as a Problem), or the owner releases the claim. |
| Instructions only | Runs started through the installed bridge belong to one connection. A new worker without the saved credential is refused. | Start it on the same host, where the bridge holds the credential, or use takeover or owner release. |
| Instructions only | Back to Planning ends the runs and the packet but leaves the old question, declared resources and the producer's name. | Answer or dismiss it in Needs You. |
| Handled | Docket doesn't treat it as an owner action; it goes under Agents are handling. | Once its asking run ends it returns to the owner as an older question. Until then the agent should ask again properly. |
| Instructions only | The owner only gets the choice to stop or keep a held resource after the producer records a triage note from its recorded connection. A producer set by the owner or the host tool has no recorded connection, so its notes don't count. | The producer records itself once with update\_item producer, then adds the note. |
| Handled | Leases keep running during a pause. An agent that stops without parking loses its claim, and nobody can claim until the pause ends. | Agents are told to save and park. After the pause the tickets can be claimed again. |
| Instructions only | Replacing a silent producer through Docket needs a coordinator connection recorded on a held run in the epic, and that connection must match. | Recover the coordinator session with its dispatch ID, use the host tool, or the owner sets the producer. |

## Incident replay

Past lock-ups from Docket's own log, traced on the map. From 2026-11-23 to 2026-12-13 the log has 48 claims released from the owner side (one more was undone) and 10 epic hand-offs across 8 epics. Coordinator releases made for the owner are included, because Docket records both the same way.

| What happened | When | On the map | State |
| --- | --- | --- | --- |
| About 15 claims released together for a fresh restart the owner asked for | 2026-11-24 | 6.16 | Not a fault |
| An agent lost its connection to Docket while its claim stayed live, so even the same agent was refused. This is the most common stated reason since 2026-12-09 | 2026-12-03 to 12-13 | F6.3, F6.4 | Addressed by the reconnecting bridge in 0.5.0 (DKT-396). Sessions from before it still need a release |
| Producers released and re-claimed their own epics, 20 times, only to read or send owner answers from a live connection | Mostly 2026-12-07 to 12-08 | F6.4, F7.1, F7.4 | Partly fixed by DKT-295 and DKT-297. The remaining case is [DKT-550](http://localhost:7420/items/DKT-550) |
| An agent stopped or hit its usage limit while holding the claim | 2026-12-09 and 12-10 | 6.9, F6.9 | Handled, after a wait |
| DKT-278 takeover refused five times because the old worktree could not be read | 2026-12-13 | F6.15 | [DKT-540](http://localhost:7420/items/DKT-540) |
| The job that releases expired claims failed 121 times in a row because of DKT-507 | 2026-12-13, 10:59 to 11:29 UTC | F3.6, F6.13 | [DKT-545](http://localhost:7420/items/DKT-545) |
| DKT-359 promotion stayed "running" | Since 2026-12-10 | F5.7 | [DKT-548](http://localhost:7420/items/DKT-548) |
| Claims refused because another ticket was changing the same part | Throughout | F3.4 | Handled; it works as intended |

Many releases between 2026-12-01 and 12-10, and some hand-offs, have no recorded reason, so they could not be traced to a step.

## Where the documents and the code disagree

| Topic | What the code does | What the document or message says | Source |
| --- | --- | --- | --- |
| Retrying a failed promotion | A failed promotion is final; the route refuses another attempt and submit\_packet is refused in this state. | The workflow next action says "Resolve the promote failure and rerun promotion"; the problem text says "arrange a new owner-reviewed promotion attempt" without saying how. | `shared/src/workflow/definition.ts:167`, `server/src/api/agent-promote.ts:49`, `server/src/api/agent-promote.ts:158-165`, `server/src/domain/problems.ts:489-493`, `server/src/domain/packets.ts:494-506` |
| What to do after a deferred release check | Production smoke is ignored once the epic has any review item or packet. The working route is to declare the same text again. | The submit\_packet refusal tells the agent to pass "Production smoke"; the next action says send a packet. | `server/src/domain/workflow/facts.ts:1059`, `server/src/domain/packets.ts:531-539`, `shared/src/workflow/definition.ts:209-211`, `server/src/domain/human-review.ts:190-199`, `docs/BUILD_SPEC.md:363` |
| Who moves an epic to Ready | Docket moves it when the approval and an independent pass are current; agents are refused. | BUILD\_SPEC section 5.1 lists owner or agent for Planning to Ready; the planning-spec reference speaks of the owner making the epic Ready. | `server/src/domain/workflow/transitions.ts:34-42`, `shared/src/workflow/definition.ts:240-247`, `docs/BUILD_SPEC.md:254`, `skills/docket-planner/references/planning-spec.md:10` |
| Status table for epics | Docket owns Inbox to Planning, Ready to In progress, In progress to Review, Review to In progress and both moves to Done for epics. | BUILD\_SPEC section 5.1 still lists these as agent moves through set\_status or submit\_packet (later sections correct it). | `server/src/domain/workflow/transitions.ts:34-42`, `docs/BUILD_SPEC.md:252-264`, `docs/MCP_SPEC.md:753` |
| What sending back to Planning does | It also places an owner hold when Docket would compute another status, and Docket will not move the epic until the owner acts. | BUILD\_SPEC section 5.1 describes the claim, packet and child effects and says children wait "until the epic is Ready again"; it does not mention the hold. | `server/src/domain/items.ts:1057-1066`, `server/src/domain/workflow/transitions.ts:51-81`, `docs/BUILD_SPEC.md:256` |
| Postmortem blocks nothing | Done does not wait for it, but the final "released" state does, and the producer must still hold a run on the epic. | The producer skill says the postmortem "blocks nothing" and does not warn that finishing the run first locks the producer out. | `shared/src/workflow/definition.ts:106-123`, `server/src/domain/postmortem.ts:449-464`, `skills/docket-producer/SKILL.md:132` |
| Taking over an epic in Review | Claim, takeover and owner hand-off all refuse an epic in Review. | The takeover guide says to claim the parked epic as its recorded producer, mentioning only a "review" check, with no route for Review. | `server/src/domain/runs.ts:1333-1344`, `server/src/domain/claim-takeover.ts:402-403`, `server/src/domain/runs.ts:1638`, `skills/docket-producer/references/takeover.md:11` |
| Open packet after a late Bug | submit\_packet refuses while the old packet is open. | The next action says "Check integrated journeys and send the release packet". | `server/src/domain/packets.ts:471-478`, `shared/src/workflow/definition.ts:209-211` |
| Sending a review packet after the merge | Once the merge reaches the review environment the ticket is in Review, and submit\_packet accepts only In progress. | The worker skill says to submit the packet when review is declared, with no warning about the merge. | `server/src/domain/packets.ts:499-505`, `skills/docket-worker/SKILL.md:102-103`, `shared/src/workflow/definition.ts:392-402` |
| Confirming the review environment | For a named environment only a deployment GitHub reports counts. An agent report is ignored. | The ticket's next step tells the implementer to confirm it with evidence. BUILD\_SPEC agrees with the code. | `shared/src/workflow/definition.ts:412-419`, `server/src/domain/workflow/facts.ts:857-866` |
| Split tickets wait for triage | Splits are left out of the added-mid-flight rule, so Docket opens them by itself. | The code comment says an agent's split into a started epic waits in Inbox for triage. | `server/src/domain/split.ts:303-304`, `server/src/domain/workflow/facts.ts:784-791` |
| Closing with leftover work | Docket closes the ticket itself, and that settles the leftover list. | The worker exit-reports reference says items left must be moved to the ticket that will do them, or reported as a partial exit, before closing. | `server/src/domain/exit-reports.ts:210-213`, `skills/docket-worker/references/exit-reports.md:39` |
| Claimable tickets | A claim also needs a lead on the parent epic. | The ticket step says to claim and build, with the implementer next, and does not mention the epic lead. | `shared/src/workflow/definition.ts:476-488`, `server/src/domain/runs.ts:1346-1359` |
| Closing without a review | For tickets in an epic, Docket owns the move to Done and refuses set\_status done from an agent. | The review-packet skill and the packet refusal text say to close through set\_status done. | `server/src/domain/workflow/transitions.ts:34-42`, `server/src/domain/packets.ts:529-538`, `skills/docket-review-packet/SKILL.md:26` |
| Lease expiry goes through the workflow | Expiry asks for Ready directly and applies the Bug regression rule. | BUILD\_SPEC says expiry reconciles through applyTransitions and that a missing regression line cannot block a release. | `server/src/domain/runs.ts:332-374`, `docs/BUILD_SPEC.md:1603` |
| Who settles an idle ticket | Needs-you routing sends it to the producer. | The idle module says the owner resolves it. | `server/src/domain/needs-you-routing.ts:98`, `server/src/domain/idle.ts:1-110` |
| Finishing the run after sending a packet | An epic in Review can't be claimed again, and its Bugs need a held epic lead. | The review-packet skill tells the agent to finish its run and stop as soon as the packet is sent, with no exception for an epic. | `server/src/domain/runs.ts:1333`, `server/src/domain/runs.ts:1350`, `skills/docket-review-packet/SKILL.md:62` |
| Owner release of an epic in Review | The server refuses a hand-off unless the epic is in Planning, Ready or In progress. | The page shows the release button for an epic in any status, and its comment says epics can change producers at any point. The takeover refusal also says to ask the owner to release it. | `server/src/domain/runs.ts:1638`, `web/src/routes/items/activity/leadActions.tsx:31`, `server/src/domain/claim-takeover.ts:437` |
| Status after an epic changes producer | Takeover sets a started epic to Ready; owner hand-off keeps it In progress because Ready would re-run the start checks. | Both are documented separately. The takeover text gives no reason for treating epics differently. | `server/src/domain/claim-takeover.ts:481`, `server/src/domain/runs.ts:1657`, `docs/BUILD_SPEC.md:304`, `docs/BUILD_SPEC.md:1358` |
| Which statuses allow owner epic hand-off | Planning, Ready and In progress. | BUILD\_SPEC says In progress only and that any other status is refused. | `server/src/domain/runs.ts:1638`, `docs/BUILD_SPEC.md:304` |
| Who gets an answer after a takeover | After a takeover by claiming a parked epic, or by the host tool, no run is recorded, so nobody but the old coordinator can read it. | MCP\_SPEC says the answer stays with the recorded run that took over, and doesn't say what happens when none is recorded. | `server/src/domain/claim-takeover.ts:336`, `server/src/domain/messages.ts:148`, `server/src/domain/messages.ts:415`, `docs/MCP_SPEC.md:806`, `docs/MCP_SPEC.md:1016` |
| When a hosted producer is woken | Only while the epic is In progress. | BUILD\_SPEC says an epic with a chat and hosted lead is woken for owner answers, finished runs and new items, with no status limit. | `server/src/domain/chat-wakes.ts:79`, `server/src/domain/chat-wakes.ts:298`, `docs/BUILD_SPEC.md:1781` |
| Owner Stop for workers | The server never sends a stop instruction and has no such action in the worker API; only the runner has code for it. | BUILD\_SPEC describes owner Stop as parking the run and stopping the process. | `server/src/domain/dispatches.ts:549`, `server/src/domain/dispatches.ts:717`, `tools/docket-chats/lib/workers/dispatch-loop.mjs:644`, `shared/src/api/workers.ts:97`, `shared/src/api/workers.ts:227`, `docs/BUILD_SPEC.md:1820` |
| Naming the producer when an implementer claims | The refusal tells the producer to start an implementer with producer set to its name, and the ticket is then reserved under that exact name. | The coordinator and takeover skills say implementers claim without a producer field. | `server/src/domain/epic-producer.ts:324`, `server/src/domain/runs.ts:1289`, `skills/docket-coordinator/SKILL.md:55`, `skills/docket-producer/references/takeover.md:9` |
| Reusing a dead worker's parked run | Writes from another connection are refused for runs with a private credential until that connection proves custody. | The crash-recovery reference says to give a new worker the run ID and have it call heartbeat first, without mentioning the credential. | `server/src/mcp/register.ts:306`, `server/src/domain/runs.ts:1169`, `skills/docket-coordinator/references/crash-recovery.md:28` |
| Unknown worktree on an epic | Triage runs are refused for epics, although the takeover refusal for an epic tells the producer to send a triage agent. | The refusal text and MCP\_SPEC treat an epic and a ticket the same for this step. | `server/src/domain/runs.ts:1737`, `server/src/domain/claim-takeover.ts:436`, `docs/MCP_SPEC.md:835` |
