---
title: Problems and what to do
summary: What each problem means, who fixes it (an agent, or you), and what each button does, on Needs you and on the item's banner.
group: Working with agents
order: 4
anchors:
  - problems.stale_run
  - problems.failed_run
  - problems.cleanup_failed
  - problems.github_sync
  - problems.merge_queue_failure
  - problems.promote_failed
  - problems.cycle
  - problems.date_risk
  - problems.canceled_blocker
  - problems.deferred_verified_blocker
  - problems.orphaned_resources
  - problems.unpushed_work
  - problems.parked_too_long
  - problems.check_in_overdue
  - problems.missed_pickup
  - problems.wait_missing_wake
  - problems.dispatch_custody
  - problems.dispatch_resources
  - problems.resume_unattended
  - problems.wait_no_next_step
  - problems.wait_owner_unasked
  - problems.extra_backup_failed
  - problems.backup_missed
  - problems.agent_files_drift
  - problems.radar_conflict
  - problems.idle_ticket
  - problems.worker_restart_exhausted
  - problems.start_stopped
  - problems.requested_worker_lost
  - problems.workflow_missing
  - problems.workflow_switch_unreadable
  - problems.workflow_transition_stale
  - needs-you.shared-questions
  - needs-you.agent-problems
  - needs-you.resolutions
  - item.problem-banner
related:
  - shared-changes-and-conflicts
  - run-states
  - crash-recovery
  - blockers-and-dependencies
---

Every problem says three things, in plain words:

- **What's wrong**, such as "GF-228's branch eps5000/redesign-438-shell is out of date with main: 53 files conflict".
- **What fixes it**, such as "Rebase it onto main, or split it into short story PRs".
- **Who acts**: **an agent** (the lead of the item, or your coordinator) or **you** (a decision, or a recovery step).

Agents read the same words in `get_context`, so you and they agree on what to do.

A **Release promotion failed** problem means the configured promote or smoke command failed after you accepted the release. The epic producer inspects the host runner and recovery state, then prepares a new owner-reviewed attempt. Docket does not retry the command automatically.

A **Merge queue repeatedly failed** problem names the required CI job and two recent batch runs. The coordinator and affected PR implementers inspect those GitHub Actions runs and fix the cause. A passing batch clears the problem; a single failed batch does not raise it.

A **Cleanup repeatedly failed** problem names the item whose expired claim, hold, park, child run, part lease or chat turn Docket could not clear on two passes. It shows a short masked cause. The coordinator checks that item and the server log, which names the cleanup phase and item, then fixes the cause. Other items continue to clear. One failed pass stays quiet because a transient error can recover on the next pass; a successful pass clears the problem.

## Who sees a problem first

**Agent problems** go to the agents first:

- the conflict radar's findings: a branch that is out of date with main, or two items' branches that change the same lines. The leads of the items involved get them in their context and as one note on the item ("Docket's conflict radar: …");
- a run **parked** too long, which goes to its coordinator;
- a **wait with no next step**, or on a decision nobody has asked you for, which goes to the run's coordinator;
- **work left in a worktree** after a run ended, which goes to the item's lead or the run's coordinator.
- a **check-in overdue**, or a **handoff nobody picked up**, which goes to the epic's producer while it's active, else the run's coordinator. If neither is there it comes to you at once; otherwise only if it's still open after the producer grace (30 minutes, `DOCKET_PRODUCER_GRACE`);
- a **completed Docket run with Orca resources still present**: inspect the exact dispatch, terminals, process parentage and worktree. Orca releases its own settled agent after retention. A possible child or unknown process is for review, not an automatic stop; keep private artifacts and changes.
- a **workflow shadow mismatch**: the computed workflow and an existing planning, start or release gate disagree. The producer or lead checks the item evidence and reports a rule defect if the old gate is right. Docket records one open problem per item until the mismatch clears.

An agent problem reaches your **Problems** only when:

- nobody can act on it ("Nobody is working on GF-228", "No coordinator or lead is on GF-280");
- it's still open after a day ("Not fixed by an agent for a day"). Your admin can change the day with `DOCKET_AGENT_PROBLEM_GRACE_HOURS`; or
- only you can decide: a parked run is waiting on a person, or the work is on a canceled or deferred item.

Until then, Overview shows **Agents are handling N problems** under Health. Open it to see them, so nothing is hidden.

**Your problems** (everything else) show at once.

**The number on Overview** in the sidebar is what you can act on in the current project: the cards plus your Problems. Problems agents are handling aren't counted, and with nothing for you there's no number.

**Overlaps** between two items follow the same idea: Docket runs safe ones in parallel, puts the rest in order, and shows you one quiet line, **Docket handled N overlaps today**. You get a card only when an overlap needs you. See [Shared changes and conflicts](/help/shared-changes-and-conflicts).

## The buttons

- **Remind the agent** posts the problem's explanation to the item's lead as a note from you. You can undo it.
- **Open the item** (or **Open**) goes to the item, where the banner at the top shows the problem.
- **Not an active branch** (radar findings) removes that branch from the item's branches. The radar stops checking it, and the finding clears at once. You can undo it.
- **Acknowledge** means "I've seen it, stop telling me". The problem leaves Needs you and stops counting as open: on the item or epic it folds into one quiet line, **You acknowledged 2 problems**, which you can open to see them, each with "Acknowledged by you" and when. It comes back as open when it needs you again: an agent proposes a resolution, or the problem changes (another kind, a new branch, or files beyond the ones you acknowledged). You can undo it.
- **Keep for later** (work left in a worktree) takes it off Needs you. The worktree stays **At risk**, so it won't count as safe to prune. You can undo it.
- **Safe to discard** (work left in a worktree) says you're fine losing it. The worktree can then count as **Safe to prune**, so a coordinator may delete it. Docket asks you to confirm first, and you can undo it.
- **Neither of those two commits, pushes, saves or deletes anything.** To keep the work in git, ask an agent to commit and push it. Docket never removes a worktree or files itself.
- **Decide…** (a ticket nobody is on) opens the ways forward: move it to Ready, Planning or Inbox, cancel it, or clear its branches. Each says what it does, and you can undo it.
- The kind's own buttons stay: **Inspect**, **Fix**, **Timeline**, **Mark released** and **Review**.

## Proposed resolutions

When a problem needs a bigger change than a rebase, an agent proposes one: split the work, change its scope, change the order of work, or something else, with a plan and a reason. It shows as a card on Needs you and on the item's banner. Choose:

- **Approve**: the agent goes ahead.
- **Go a different way**: say which way instead (a note is required). The problem stays open, and the agent may propose again.
- **Acknowledge**: fine, proceed.

Each choice reaches the agent as a note from you, and in its context. Each also counts as acknowledging the problem. Routine fixes, such as a rebase or removing an old branch, need no proposal: the agent just does it, and the item's Activity records it.

## Each kind

| Problem | Who acts | What to do |
|---|---|---|
| Out of date with main | An agent | Rebase onto main, or split into short story PRs. If the branch is an old draft, use **Not an active branch**. |
| Heading for a merge conflict (two items' branches) | An agent | Neither stops. Docket says which merges first, and the other rebases on it. Pairs that only conflict because a branch is out of date with main aren't listed: fixing that fixes them. |
| In progress, but nobody is on it | You | A ticket has been In progress for 3 days with no agent, no run and no activity. **Decide…**: move it to Ready so any agent can pick it up, to Planning to reshape it, or to Inbox; cancel it; or clear its old branches and keep it In progress. Meanwhile the conflict radar ignores its branches, and conflicts it had clear with "the other ticket is idle". Any agent working on it again makes it live. |
| Worker reached the restart limit | The producer, then the coordinator after four hours | The worker finished three times without opening a pull request or pushing new work. Check the last report and the branch, then resolve what stopped progress. Docket pauses automatic restarts. |
| Docket stopped starting it | Its producer, else your coordinator, else you | Docket starts Ready tickets by itself, but this one's starts failed three times, its worker was lost after two restarts, or the lost worker left no known branch. Fix the cause, then claim the ticket, start a takeover on its branch, or move it to Planning and back to Ready so Docket tries again. Left for 30 minutes, it is yours. |
| A requested worker was lost | Its producer, else your coordinator, else you | A worker your producer asked for (a verifier, a reviewer) was lost, Docket won't ask for it again, and nobody was told: the project was paused, or no producer chat was there to wake. Ask for it again on the ticket, or carry on without it. |
| No Workflow notes | You | The project has a ticket Ready or In progress but no Workflow notes, so owner-only defaults apply: only you move work to Ready, producers don't implement, and review items and Ready criteria stay. **Open Workflow notes** and save them, starting from Docket's default. Acknowledging it quiets Needs you until the notes are emptied again. |
| A switch Docket can't read | You | A line in the notes' **Switches** block has a value Docket can't read, so that switch takes its strict default (Ready by you, solo mode off, epic run cap 4). Fix the line it names: Ready authority is owner, producer or planners; Solo mode is off or on; Epic run cap is a whole number from 1 to 20. |
| The Transition section outlived its reconciliation | You | The project was onboarded as an existing project, so its notes carry a temporary **Transition** section saying its own documents win until the reconciliation is decided. That reconciliation ticket is Done, but the section is still there. **Open Workflow notes** and remove it, or approve the notes proposal the reconciliation filed; **Open the reconciliation** shows the ticket. Acknowledging it quiets Needs you until the notes change. |
| Lead agent silent (stale) | You or your coordinator | Check whether the agent is still running. If it stopped, release its claim. See [Run states](/help/run-states). |
| Lead run failed | The epic's producer first, then your coordinator, else you | Read the error in Activity, then restart the work or move it back to Ready. The ticket is Blocked until someone does. A Docket worker lost on a ticket In progress or in Review shows here too: Docket restarts only Ready tickets, so claim it, start a takeover on its branch, or move it back to Ready. It reaches you at once when no producer or coordinator is on it, or once it has been open for the producer grace. |
| Parked a long time | Your coordinator first | Check it's still waiting for something real; resume it or release its claim. |
| Check-in overdue | The epic's producer first, then your coordinator | The lead said when it would next check in (for example after CI), and that time passed with no word from it. Check on the agent; if it stopped, recover or release its claim. A new signal, a revised check-in or a handoff clears it, and it replaces "Lead agent silent" for that run. A lead that is quiet inside a declared wait (such as a long CI run) isn't shown as silent at all. |
| Blocked: handoff not picked up | The epic's producer first, then your coordinator | The lead handed off to the producer and nothing has happened on the ticket since. The ticket is Blocked until someone picks it up: start its next step, take over or release the claim, or ask you if it needs a decision. Any work on the ticket clears it. |
| Waiting without a clear wake | Your coordinator, or you if none is named | Name the external wake event, actor and deadline, or revise a cyclic or overdue wait. Every listed item must clear; a coordinator-only wait needs an explicit relay. This does not lift a host HOLD or project freeze. |
| Dispatch needs a custody check | Your coordinator, or you if none is named | Orca reported a failed or exited dispatch or unavailable supervisor while Docket still has a parked claim. Verify the exact dispatch and worktree before recording a live handoff or deciding a safe next step. No claim or host action happens automatically. |
| Ready to resume, unattended | You or your coordinator | Ask your coordinator to resume it. |
| Waiting, with no next step | Your coordinator first | A parked story waits on a ticket nobody is moving. Dispatch the ticket, or shape it or assign it. This holds nothing. |
| Waiting on a decision nobody asked for | Your coordinator first | Its text says your decision is still needed, and nobody has asked. The coordinator asks you a real question. If it reaches you, no agent is there to ask: record your decision on the ticket, or start a coordinator. A ticket that is only waiting on a person doesn't raise this. |
| Left running after its run ended | You or your coordinator | Stop it, then **Mark released**. See [Workspace states](/help/workspaces-and-pruning). |
| Work left in a worktree | Its lead or coordinator first | They commit and push it, or say it can go. If it reaches you: ask an agent to push it, or choose **Keep for later** or **Safe to discard**. On a canceled item, there's nothing to push: keep it or let it go. See [Crash recovery](/help/crash-recovery). |
| Dependency cycle | You | Remove one link. See [Blockers and dependencies](/help/blockers-and-dependencies). |
| Blocked by a canceled item | You | Remove the link, or reopen the blocker. |
| Blocker not verified | You | Finish the deferred check, or change the link to wait for Done. |
| Date conflict | You | Ask the lead to move the planned start, or bring the blocker's finish forward. |
| Agent files changed outside Docket | You | **Review**: adopt, restore or keep local. See [Agent files](/help/agent-files). |
| Extra backup copy failed | You | Check the extra backup folder in Settings. |
| Backup failed or overdue | You | Check free space on the data volume, then take a backup now. It clears on the next good backup. See [Backups](/help/backups-restore-export). |
| GitHub sync stopped or failed | Your Docket operator or coordinator | Restart Docket Sync. If GitHub authentication failed, run `gh auth login` on the sync host, then restart it. PR workflow facts use attributed reported artifacts or stay unknown until sync recovers. |
| Two items overlap, and it needs you | You | Docket handles most overlaps itself. You get a card for a dependency loop, a dispute over who owns a part, or one still unresolved after a day. **Run one after the other**, or **They're compatible** (on a waiting one, **Keep this order** or **Run in parallel**). See [Shared changes and conflicts](/help/shared-changes-and-conflicts). |
| Changes an approved design | You | Always comes to you, and that item waits while other work continues. **Approve the design change**, or **Send back** with a note. See [Shared changes and conflicts](/help/shared-changes-and-conflicts). |
| Changed shared parts it didn't declare, and it needs you | You | Docket records the safe ones itself. For the rest: **Add to the declaration**, or **Send back**. |
