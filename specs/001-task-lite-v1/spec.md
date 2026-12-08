# Feature Specification: Docket (formerly Task Lite) V1 (local agent coordination with owner supervision)

**Feature Branch**: `eps5000/speckit-v1`

**Created**: 2026-11-14

**Status**: Clarified, planned and tasked. Ready to build (see [tasks.md](tasks.md)).

**Input**: User description: "Flesh out the requirements and spec for Docket V1: a local agent coordination service that AI agents work through (find ready work, claim it, plan, record evidence, follow decisions, hand off for human review), with a supervision UI that shows the owner what agents did, what they're doing and what needs the owner. It should cut agents' token use, make dependency tracking automatic, and give the owner visibility." Sources: docs/REQUIREMENTS_DRAFT.md (owner decisions 1–20), docs/BUILD_SPEC.md, docs/MCP_SPEC.md, docs/UI_SPEC.md, design/prototype.html.

## Overview

One owner runs Docket on their own computer. AI agents (installed coding agents, and the same agents launched as workers by an orchestrator) connect to it to find work they may start, claim it, get the context they need, publish their plan, record what they did and verified, follow shared decisions, and hand finished work to the owner for verification. Docket enforces the rules (claims, dependencies, review gates), so agents don't have to remember them. The owner uses a browser UI to see what needs them, what agents are doing, where the work is, and what happened, and to decide, nudge and archive. Docket never starts agents itself.

## Clarifications

### Session 2026-11-14

- Q: How should the owner find out that something needs them when the Docket tab isn't in front of them? → A: Opt-in desktop (browser) notifications for new "for you" items only (handoff ready, question asked), plus the for-you count in the browser tab title. No email or phone; nothing leaves the machine.
- Q: Should the owner be able to edit an item's text in the UI (title, description, outcome, acceptance criteria), especially while shaping it in Planning? → A: Yes. Inline editing of those four fields on the Details view, with conflict detection and Undo. Planned dates, effort and blocker links stay agent-edited in V1.
- Q: Where should nightly backups be stored? → A: Inside the service's data volume by default. The owner can opt in to also writing each backup to a folder on the host machine, for an extra copy that survives losing the volume.
- Q: Should the browser UI require an owner key to unlock, so a local agent can't record a human approval through the UI's API? → A: Yes. The owner pastes the key once per browser, and the session lasts 30 days from last use. The owner can lock the browser or rotate the key (which ends every session) in Settings.
- Q: Should the owner be able to cancel an item themselves in the UI? → A: Yes, any open item, with an optional reason and Undo. Canceled items leave the owner's views like archived ones, and anything they block stays blocked until the link is removed.
- Owner requirement (2026-11-15, not a clarify question): after an Orca crash pruned worktrees holding in-flight work, Docket must record enough to restart interrupted work without guessing (where the work lives, the brief, what was started), must distinguish "parked, waiting on purpose" from "finished", and must surface leftover processes and sessions. Docket records; the coordinator acts (owner decision 26; User Story 11).
- Owner requirement (2026-11-17, not a clarify question): the owner wants in-app help, and wants to view, customize per project, install and verify the agent files Docket ships, because projects may combine Docket with other workflow tools (for example Spec Kit) (owner decision 29; User Stories 12 and 13).
- Owner requirement (2026-11-18, not a clarify question): agents often tailor instructions for a project, and people or agents will also edit installed files directly. Agents must be able to propose changes for the owner's approval, and Docket must detect and help remedy edits made outside it (owner decision 30; User Story 14).
- Owner requirement (2026-11-18, not a clarify question): onboarding a real project (Gameflow: GitHub code, Spec Kit planning, Jira tickets) must work from a fresh install, with no skills installed yet, and must not duplicate work already imported from Jira (owner decision 31; User Story 15).
- Owner requirement (2026-11-18, not a clarify question): no unlock step and no commands to connect agents; Docket is a local tool, so local processes are trusted by default, with an opt-in protected mode (owner decision 32).
- Owner requirement (2026-11-18, not a clarify question): Jira sub-tasks carry real descriptions, so checklist steps need details, a source, and a dialog to read them in (owner decision 33; User Story 16).
- Owner requirement (2026-11-20, not a clarify question): parallel epics that touch the same APIs, models and database must not collide, even when agents run unattended; Docket enforces it (owner decision 36; User Story 18).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Agents find, claim and complete work through Docket (Priority: P1)

An agent connects, asks for work it may start, claims one item, publishes a short plan, records progress, the checks it ran, and the commits it made, and closes the item. If it stops early, or goes silent, the item becomes available to another agent. Two agents never hold the same item.

**Why this priority**: This is the coordination core. Without it there is nothing to supervise, and nothing that saves tokens or tracks dependencies.

**Independent Test**: With seeded sample work and no UI, a scripted agent client can connect, list ready work, claim the top item, publish a three-step plan, mark steps done, record a passing check and a commit, and close the item. A second client trying to claim the same item is refused with the current holder's details.

**Acceptance Scenarios**:

1. **Given** a Ready, unblocked, unclaimed item, **When** an agent asks for work it may start, **Then** the item is listed, highest priority first, and items that would unblock the most other work come first among equals.
2. **Given** that item, **When** the agent claims it, **Then** the agent becomes its lead, the item moves to In progress, and the agent receives a run identifier and a lease expiry.
3. **Given** an item already led by another agent, **When** a second agent tries to claim it, **Then** the claim is refused with the current lead, their last signal and the lease expiry, and the rejected claim is visible to the owner.
4. **Given** a lead agent, **When** it publishes a plan and later sends only one changed step, **Then** the other steps are unchanged, and the revision is kept as history with its reason.
5. **Given** an item with no human review items and passing checks, **When** the agent closes it, **Then** it becomes Done, closed by the agent, and the agent's run ends as finished.
6. **Given** a lead agent that sends no signal for the stale period, **When** the owner looks at the item, **Then** its run shows as stale (not finished). When the lease expires, the claim is released and the item returns to Ready with its plan intact.
7. **Given** the service restarts while runs are open, **When** it comes back, **Then** every open run stays open with its claim and none shows as finished; its agent's next call continues the same run, and one that never returns ends as interrupted when its lease runs out (owner decision 41).
8. **Given** an agent retries a write after a timeout with the same retry key, **When** the server receives it, **Then** the original result is returned and nothing is duplicated.

---

### User Story 2 - The owner sees what agents did, are doing, and what needs them (Priority: P1)

The owner opens Docket and immediately sees what needs them: handoffs to verify, questions to answer, and problems (stale or failed runs, dependency cycles, date conflicts). They can see what agents are doing right now, see all work on a board, list, map or timeline, and open any item to see its details, plan and checks, dependencies, and full activity history, each with who said what and how it's known.

**Why this priority**: Visibility is one of the three reasons Docket exists, and it's how the owner trusts the agents' work.

**Independent Test**: With seeded sample work, the owner can answer "what needs me?", "what are agents doing?", "where is epic RCP-1?" and "what happened on RCP-14?" from the UI alone. Each answer matches the seeded state, and every agent-reported fact is labelled as such.

**Acceptance Scenarios**:

1. **Given** two handoffs ready and one open question, **When** the owner opens the home view, **Then** it shows "3 for you" with those three entries first, plus problems, deferred checks and the owner's planning queue, on one screen at a typical laptop size.
2. **Given** agent runs in different states, **When** the owner looks, **Then** each run shows as live, reported, stale, needs input, failed, finished or interrupted, in words and not only colour, with how the state is known.
3. **Given** any item, **When** the owner opens it, **Then** they see four views (Details, Checklist, Dependencies or Map, Activity), with counts and attention markers on the view tabs, and the item opens on the view they last used for it.
4. **Given** a checklist that mixes owner-added steps, agent steps, subagent contributions, and checks from CI or from the agent, **When** the owner reads it, **Then** each entry shows its source distinctly, and nothing but an owner decision looks like human approval.
5. **Given** work across two projects, **When** the owner starts a new visit, **Then** the scope is All projects. Switching to one project scopes every page except Settings.
6. **Given** agents change data while the owner has a page open, **When** the change happens, **Then** the page updates without a reload and without moving the owner's keyboard focus.
7. **Given** the owner has turned on desktop notifications and the UI is open in a background tab, **When** a handoff becomes ready or an agent asks a question, **Then** one notification appears naming the item and what's needed. Clicking it opens that item's packet or question, and the tab title shows the for-you count, for example "(3) Docket". Nothing else triggers a notification.

---

### User Story 3 - The owner verifies finished work before it closes (Priority: P1)

When an agent finishes work that the owner must check by hand, it hands off a packet: what to verify, exact steps, what the agent already checked, known gaps, and attachments. The owner marks each item Looks good, Needs changes (with a note), or Defer, and the outcome follows: close, send back, or close with the item recorded as not verified. A ticket can't close while any human review item is undecided.

**Why this priority**: Owner verification is the one gate Docket always enforces, and it's the main reason the owner opens the UI.

**Independent Test**: With seeded packets, the owner can approve one packet (the ticket closes and unblocks its dependents), send one back with one finding as a checklist step and one as a new bug, and defer an item with a follow-up test ticket. The resulting states, links and labels match the rules.

**Acceptance Scenarios**:

1. **Given** an item with declared human review items, **When** the agent tries to close it without a handoff, **Then** it is refused, with the number of undecided items.
2. **Given** a submitted packet, **When** the owner opens it, **Then** they see the latest round, the commit it was built from, each item with three choices, and a submit button that names the outcome ("Approve and close ticket", "Send back to codex", "Close ticket (1 deferred)"). The button stays disabled until every item is decided.
3. **Given** Needs changes, **When** the owner submits without a note, **Then** it is refused. With a note, the finding becomes either a checklist step on the ticket or a new Bug in Ready linked to it. The ticket returns to In progress, and its review items come up again for the next round.
4. **Given** Defer with a follow-up, **When** submitted, **Then** the ticket closes as "review deferred, not verified", a test ticket in Inbox carries the same check, and the item appears on the owner's deferred list and in agents' cleanup list until resolved.
5. **Given** an open packet, **When** an agent reports a newer commit for that ticket (or for any ticket in an epic, if the packet is epic-level), **Then** the packet shows as out of date to the owner. The owner can ask for a fresh packet, which returns the ticket to In progress for the agent.
6. **Given** approvals in round 1, **When** round 2 arrives, **Then** approved items stay approved.
7. **Given** any owner decision, **When** made, **Then** it can be undone for a short period, and it is recorded with the owner as the actor.
8. **Given** a finding the owner marks *Looks good* on a ticket in an epic (owner decision 35), **When** they add "Notes for later" and keep it for *The epic's future tickets*, **Then** the ticket's agent receives the note as an owner note, the packet's round and the ticket's Activity show it, and an owner decision with the note appears on the epic, with "From your review of <ticket>, round <n>: …" as its rationale. A `get_context` on another ticket in that epic includes the decision. Without an epic, that choice is disabled and says why; Undo removes the decision with the verdict.

---

### User Story 4 - Dependencies decide what's ready, automatically (Priority: P2)

Agents and the owner link items so that one blocks another. Docket computes what is blocked and what is ready, across projects, and agents only ever see startable work. A project (or a single link) can require a blocker to be merged, or verified by the owner, rather than just done. Cycles are refused when created, and flagged when they arrive in imported data. The owner sees progress and the blocking chain on a map.

**Why this priority**: Automatic dependency tracking is one of the three reasons for Docket. It builds on the core loop (US1).

**Independent Test**: Link A → B → C. B and C are not startable until their blockers clear. Closing A makes B startable with no other action. Setting the project's rule to "PR merged" makes a done-but-unmerged blocker block again, and reporting the merge clears it. Linking C → A is refused with the cycle path.

**Acceptance Scenarios**:

1. **Given** B blocked by A, **When** A is not cleared, **Then** B never appears in "ready to start", and shows "Blocked by A" with A's status.
2. **Given** a project rule of "PR merged", **When** a blocker is done but no merged PR is reported, **Then** its dependents stay blocked with "needs merge". When the agent reports the merge, they become startable, and the UI labels the merge as agent-reported.
3. **Given** a link requiring owner verification, **When** the blocker closes with a deferred check, **Then** the dependent stays blocked, and the owner sees it as a problem with a way to open it.
4. **Given** an attempt to create a link that would form a cycle, **When** it is made, **Then** it is refused, showing the cycle path.
5. **Given** an epic, **When** the owner opens its map, **Then** items are arranged in waves (what nothing blocks, then what can start after), with blockers from outside the epic shown separately, done work marked, and links traced on hover.
6. **Given** a blocker that is canceled, **When** its dependents are evaluated, **Then** they stay blocked and the owner sees "Blocked by canceled X" with a way to remove the link. Nothing unblocks silently.

---

### User Story 5 - Agents get the right context in one call, and follow shared decisions (Priority: P2)

When an agent starts an item, it gets everything it needs in one bounded response: the outcome and acceptance criteria, the decisions it must follow, the epic and label briefs, its blockers, planning documents, and the last review's notes. Agents record decisions that other agents must follow. The owner can record, confirm or withdraw decisions, and the owner's decisions are authoritative.

**Why this priority**: This is the biggest single saving in agent tokens and repeated work. It depends on items, epics and labels existing (US1 and US7).

**Independent Test**: For a seeded item, one context request returns all six parts, within the budget, with any truncation marked. An agent-published decision appears in the context of every item in its scope. The owner confirms it, and it becomes authoritative. An agent's attempt to change an owner decision is refused.

**Acceptance Scenarios**:

1. **Given** an item in an epic with labels, decisions and planning documents, **When** an agent requests its context at the default size, **Then** it receives, in priority order: essentials, active decisions (owner's first), epic and label briefs, blockers with what each is waiting for, planning documents, and the last review. The response fits the default budget, with cuts marked.
2. **Given** an agent publishes a decision scoped to an epic, **When** another agent requests context for any ticket in that epic, **Then** the decision is included.
3. **Given** an owner decision, **When** an agent tries to supersede or withdraw it, **Then** it is refused, with a pointer to ask the owner.
4. **Given** an agent decision, **When** the owner confirms it, **Then** it becomes an owner decision. When the owner withdraws a decision, it drops out of agents' context but remains in history.
5. **Given** agent decisions scoped to an item, an epic or a label, **When** they're published, **Then** they never appear in Needs you. The owner sees them in a Decisions section where they apply.
6. **Given** a ticket in an epic, with a label, and 3 active project decisions (owner decision 38), **When** the owner opens its Details, **Then** the Decisions section lists only the ticket's own, its epic's and its labels' decisions, each with its scope chip, plus one line, "3 project decisions also apply · View", that opens the project Decisions page; the same holds on the epic's page (its own and its labels'). **When** an agent publishes a project decision, **Then** Needs you shows "New project-wide decision by <agent>: <title>" with *Confirm*, *Withdraw…*, *Acknowledge* and *Open*, and the card leaves once the owner confirms, withdraws, supersedes or acknowledges it (each undoable); agents' context is unchanged.

---

### User Story 6 - The owner steers without a review round (Priority: P2)

The owner answers agents' questions, leaves notes for the agent working on an item, releases a stale claim, returns failed work to Ready, and adds checklist steps, checks or review items of their own. Agents receive answers and notes exactly once, on their next read.

**Why this priority**: Steering keeps work moving between reviews. It depends on US1 and US2.

**Independent Test**: The owner answers a seeded question, and the item shows "waiting for codex to read it" until the agent reads it once. The owner leaves a note, and the agent sees it once. The owner releases a stale claim through a confirmation whose focus starts on Cancel, the run becomes interrupted, and the item returns to Ready.

**Acceptance Scenarios**:

1. **Given** an agent asks the owner a question, **When** asked, **Then** the run shows as needs input, the question appears in Needs you, and the owner can answer inline.
2. **Given** an answer or a note, **When** the agent next reads the item, **Then** it receives the answer or note exactly once, and the owner sees that it was read.
3. **Given** a stale lead, **When** the owner releases the claim, **Then** a confirmation explains the effect (run interrupted, not finished; work kept; item back to Ready). After confirming, any later call from the old run is refused with the current state.
4. **Given** an owner-added step, check or review item, **When** an agent revises the plan or checks, **Then** the owner's entries are kept, and agents cannot edit or remove the owner's review items.
5. **Given** a failed run, **When** the owner chooses Return to Ready, **Then** the item is unclaimed and startable again.

---

### User Story 7 - The owner plans and keeps the workspace tidy (Priority: P2)

The owner captures ideas quickly, shapes work in Planning (their stage, where agents may draft planning documents), moves items to Ready one at a time or in bulk by label, groups large initiatives with labels that have a brief, and archives done work so it stops cluttering their views.

**Why this priority**: Planning feeds the agents' queue, and archiving keeps supervision lean. Both depend on US2.

**Independent Test**: Quick capture creates an Inbox item and opens it. Moving to Planning, then to Ready, makes it startable. A label page moves every Planning item with that label to Ready. Archiving a done item removes it from the board, list, timeline and epic list, but it stays searchable and can be unarchived.

**Acceptance Scenarios**:

1. **Given** the owner presses New, **When** they enter a title and create, **Then** the item lands in Inbox and opens. Creating from an epic fills in the epic and keeps the owner on the epic.
2. **Given** an item in Planning, **When** the owner moves it to Ready, **Then** agents can start it (if unblocked). Agents may also move items to Ready when the project's own workflow allows it.
3. **Given** a label with Planning items, **When** the owner chooses "Move N to Ready" on its page, **Then** all of them move, and the action can be undone.
4. **Given** done items, **When** the owner archives one or all, **Then** they disappear from the owner's views but remain in search, in agents' queries and on progress maps. They can be restored, and the action can be undone.
5. **Given** a planning document added by an agent, **When** the owner opens it, **Then** it renders in a viewer with its version, author and a download option, and earlier versions are kept.
6. **Given** an item in Planning, **When** the owner edits its title, outcome or acceptance criteria inline, **Then** the change is saved with Undo available, recorded as the owner's, and returned to agents in the item's context. If an agent changed the same field first, the owner's edit is refused, and the latest text is shown for the owner to reapply.
7. **Given** an Inbox item the owner no longer wants, **When** they choose Cancel item and confirm, **Then** it becomes Canceled with their optional reason, leaves their views, can be undone for a short time, and still turns up in search.

---

### User Story 8 - The owner sees dates, effort and a forecast (Priority: P3)

The owner sees planned dates (labelled with who set them), actual time worked, blockers that finish after a dependent's planned start, remaining effort over time, and, once there is enough history, a forecast range that never overwrites planned dates.

**Why this priority**: Planning depth that is useful once real work flows. Not needed to coordinate.

**Independent Test**: With seeded dates and effort, the timeline shows planned and actual bars, blocker ends, and a date-risk flag. The burn-down shows remaining effort with scope changes marked. The forecast says "not enough history yet" until the threshold is met, and then shows a P50 to P85 range with its assumptions.

**Acceptance Scenarios**:

1. **Given** an item whose blocker is planned to finish after the item's planned start, **When** shown, **Then** it is flagged as a date risk, on the timeline and in Problems.
2. **Given** fewer than 8 estimated items completed in the last 4 weeks, **When** the owner views the forecast, **Then** it says "No forecast yet: needs 8 completed items with effort (have N)".
3. **Given** enough history, **When** the owner views the forecast, **Then** it shows P50 and P85 dates, the rate, the sample size, and how many items are unestimated, and planned dates are unchanged.

---

### User Story 9 - The owner imports a Jira project after reviewing a dry run (Priority: P3)

Before a pilot, the owner can point Docket at a Jira Cloud project, see a dry-run report of what would import, what would be skipped and what would lose detail, and then import. The Jira credential is used only for that import.

**Why this priority**: It's needed for the pilot, not for coordination. It depends on US1 to US4.

**Independent Test**: Against a small test Jira project, the dry run reports counts by type, lossy fields and cycles, and writes nothing. Import then creates items with their Jira keys searchable, and stores the report with the project.

**Acceptance Scenarios**:

1. **Given** valid Jira details, **When** the owner runs the dry run, **Then** a report lists issues, would-import, skipped and lossy counts per field, the lossy items with reasons, detected cycles, and the fields used for points and dates. No records are written.
2. **Given** the owner confirms, **When** the import runs, **Then** all items are created together, attachments are downloaded with per-file failures reported, and imported items show "Imported from Jira".
3. **Given** the import has finished or been cancelled, **When** anything is inspected, **Then** the Jira credential appears nowhere: not in records, logs or the report.

---

### User Story 10 - The owner runs Docket safely on their machine (Priority: P2)

The owner starts Docket with one command, connects their agents by following short instructions, unlocks the UI in their browser with an owner key that agents never get, and trusts that data survives restarts and container replacement, that backups restore, and that deleting a project removes its records and documents together.

**Why this priority**: It is a prerequisite for any real use, but it is operational rather than a user journey through the product, so it is P2 behind the P1 slices, which can be demonstrated on a developer machine.

**Independent Test**: On a clean machine: start the service, connect two different agent clients, unlock the browser, create work, replace the container (the work is still there), restore last night's backup into a scratch instance (identical), and delete a project (its records and documents are gone, other projects untouched).

**Acceptance Scenarios**:

1. **Given** a clean machine with the container runtime, **When** the owner follows the README, **Then** the service is running and an agent is connected within 10 minutes.
2. **Given** a browser without an owner session, **When** it opens the UI, **Then** it must unlock with the owner key. Without that session, agents' credentials cannot perform owner actions.
3. **Given** a request from another machine, or a request whose Host or Origin isn't allowed, **When** it arrives, **Then** it is refused.
4. **Given** text that looks like a secret, **When** anyone tries to save it, **Then** it is refused and not stored or logged.
5. **Given** the owner has enabled the extra host-folder backup location, **When** the nightly backup runs, **Then** the same backup appears in both places. Settings shows the last successful time for each, and the host copy can be restored after the service's data volume is removed.
6. **Given** the owner deletes a project after typing its key, **When** confirmed, **Then** its items and documents are removed together, and backups age out on their stated retention.

### User Story 11 - Interrupted work restarts cleanly, and nothing is left running (Priority: P1)

The coordinator (an Orca orchestrator, a script or the owner) dispatches workers. A worker crashes, or the orchestrator does, or worktrees get pruned. Docket still knows, for every piece of in-flight work: the instructions it was given, the worktree and branch, the last pushed commit, whether anything was unpushed, how far through its checklist it got, and what it left running. Workers that are idle on purpose are recorded as parked, so they're never mistaken for finished. After a crash the coordinator gets one restart list, re-dispatches from it, and cleans up leftovers. The owner sees anything at risk.

**Why this priority**: losing in-flight work and rebuilding mandates by guesswork has already happened in practice. Coordination is only trustworthy if it survives crashes.

**Independent Test**:
1. Dispatch three workers through the MCP client, each with a workspace and a brief: one active, one parked waiting on an item, and one that declared a dev server and left a commit unpushed.
2. Simulate a crash: restart the service and stop sending signals.
3. `recovery_report` lists each worker correctly: the active one interrupted with its brief and workspace; the parked one parked, and `resume_ready` once its item is done; the third at risk, with its orphaned dev server and unpushed commit.
4. Re-dispatching from the report resumes the work from the checklist.
5. The owner sees the at-risk work and the orphaned resource under Problems.

**Acceptance Scenarios**:

1. **Given** a worker claimed an item with a workspace and a brief, **When** the service restarts and the worker never returns, **Then** once its lease runs out (decision 41) `recovery_report` lists it as interrupted (lease_expired) with the exact brief, worktree path, branch, last pushed commit and checklist progress, and a new worker can claim and resume it.
2. **Given** a worker is waiting for the coordinator, **When** it parks with `waiting_on: orchestrator` and stays idle for hours, **Then** it keeps its claim, never shows as stale or finished, and its workspace is reported as in use.
3. **Given** a worker parked waiting on RCP-12, **When** RCP-12 is done, **Then** the parked run is flagged ready to resume. If nobody resumes it within 30 minutes, the owner sees "Ready to resume, unattended".
4. **Given** a worker declared a dev server and its run ended without releasing it, **When** 15 minutes pass, **Then** the owner sees "Orphaned resources" with how to find it, and can mark it released once it's stopped.
5. **Given** a run ended by lease expiry with uncommitted changes or unpushed commits, **When** the owner looks, **Then** they see "Unpushed work may be lost" with the worktree path, until a later run pushes or they mark it handled.
6. **Given** a coordinator about to prune worktrees, **When** it checks `recovery_report` or Agents → Workspaces, **Then** only workspaces whose runs all ended, fully pushed, clean and with resources released are marked safe to prune.

### User Story 12 - Help is one click away (Priority: P2)

The owner can open short how-to articles from the sidebar, from the search palette, or from a "?" next to the screen or state they're looking at: connecting an agent, reviewing a packet, what parked, stale and at risk mean, recovering after a crash, pruning safely, blocker rules, Jira import, backups and restore, and agent setup.

**Why this priority**: the product now has coordination concepts (claims, leases, parking, workspaces) that a new owner can't guess. Help makes them learnable without leaving the app.

**Independent Test**: from a fresh install, open Help, search for "parked", open the article, and follow a "?" from the Agents page to the same article.

**Acceptance Scenarios**:

1. **Given** the owner is on Agents → Workspaces, **When** they click the "?" by the heading, **Then** the "Workspace states and safe pruning" article opens.
2. **Given** the search palette is open, **When** the owner types "restore", **Then** the backup and restore article appears under Help.

---

### User Story 13 - See, tailor and install the agent files (Priority: P2)

The owner can see exactly which instructions agents get: the bundled skills and AGENTS.md block, the owner's service-wide edits, and each project's overrides and Workflow notes, with history and diffs. They install them into a project's repo with one command, or with one click when they've mounted a folder, and later see whether the installed copy was edited locally.

**Why this priority**: different projects run different workflows (some also use Spec Kit), and when an agent misbehaves the owner needs to see which instructions it had.

**Independent Test**:
1. Edit `docket-worker` for one project.
2. Install it into that project's repo with the copy-paste command.
3. Edit the installed file by hand.
4. Run the check.

The diff shows the local edit, and the install log shows the exact versions sent.

**Acceptance Scenarios**:

1. **Given** a bundled skill, **When** the owner edits it service-wide, **Then** a new version is saved with a diff against the bundled one, and *Revert to bundled* restores it.
2. **Given** a project override of a skill, **When** the owner opens that project's agent files, **Then** the effective set shows the override and which layer each file comes from.
3. **Given** the owner set Workflow notes on a project, **When** an agent calls `get_context` for an item in it, **Then** the bundle includes those notes.
4. **Given** a mounted push folder, **When** the owner clicks *Install* for a project, **Then** the files are written to the repo, the AGENTS.md block is replaced only between its markers, and the install is logged with every file's version.
5. **Given** an installed copy was edited locally, **When** the owner runs the check (in the UI with a mount, or by command without one), **Then** each changed file is listed with a diff against what was sent.
6. **Given** a Docket upgrade changes a bundled skill the owner has edited, **When** the owner opens Agent setup, **Then** it says "Bundled version updated" and offers a diff, and the owner's version is not overwritten.

### User Story 14 - Agents propose instruction changes, and drift is caught (Priority: P2)

An agent working on a project can read that project's agent files and Workflow notes, and propose a change with a reason. The owner sees the proposal with a diff and approves, edits then approves, or declines. When anyone edits installed instruction files directly instead (a person in VS Code, or an agent told to), Docket notices: from the push folder's scheduled check, or from the hashes agents report when they claim work. The owner sees what changed and can adopt it, restore Docket's version, or keep it on purpose. Every run records which instruction versions it worked from.

**Why this priority**: agents commonly do the tailoring, and an unreviewed or accidental edit to instructions silently changes how every later agent behaves. The owner needs both a safe path and a safety net.

**Independent Test**:
1. An agent proposes a change to `docket-worker` for one project; the owner approves it, and it becomes the project's copy, with "proposed by … · approved by owner" in its history.
2. A person then edits the installed `SKILL.md` by hand.
3. The next agent claim on that project reports the changed hash; the owner sees "edited outside Docket", with the diff, and adopts it.

**Acceptance Scenarios**:

1. **Given** an agent with a run on a project, **When** it calls `propose_agent_file_change` with new content and a reason, **Then** nothing changes until the owner acts, and the proposal appears on the project's Agent files page and as one line in Needs you.
2. **Given** a pending proposal, **When** the owner approves it, **Then** it's saved as the project's copy (or the default, if proposed for the default), with the proposer and approver in its history, and the next install or `get_context` uses it.
3. **Given** a push-folder install, **When** an installed file is edited by hand, **Then** within the scheduled check interval the owner sees "Agent files changed outside Docket", with a diff and *Adopt*, *Restore* and *Keep local*.
4. **Given** an install without a push folder, **When** an agent claims an item and reports instruction hashes that differ from what was sent, **Then** the owner sees the same problem, and the run shows "instructions edited locally".
5. **Given** the owner chose *Keep local*, **When** the same content is reported again, **Then** no new alert is raised; **When** it changes again, **Then** a new alert is raised.
6. **Given** an agent is asked by a user to edit its installed skill files, **When** it follows the shipped skills, **Then** it proposes the change through Docket instead, and tells the user so.

### User Story 15 - Onboard a project with an agent (Priority: P1)

The owner creates a project (or imports it from Jira), then asks any connected agent to onboard the repo. The agent calls `onboard_project` and follows the guide it returns: it surveys the repo's planning sources, matches them to items already in the project, creates the rest in Planning with acceptance criteria, dependencies, labels, decisions and planning documents, proposes the project's Workflow notes, and finishes with a summary. The owner reviews everything from one card and installs the agent files from there.

**Why this priority**: it's the first thing a real pilot does, and without it Docket starts empty.

**Independent Test**:
1. On a fresh install, import a fixture Jira project.
2. Point an agent at a fixture repo with Spec Kit specs and tasks, some matching the Jira items.
3. Call `onboard_project`, then follow the guide.

The result: the Jira-matched tasks enrich the existing items instead of duplicating them; the rest are new items in Planning; specs are attached as planning documents; Workflow notes are proposed; and the review card lists every change.

**Acceptance Scenarios**:

1. **Given** no skills are installed, **When** an agent calls `onboard_project` for a new key, **Then** the project is created (marked "created by <agent>"), and the result contains the full onboarding guide.
2. **Given** a project that already has imported Jira items, **When** an agent onboards it, **Then** `onboard_project` adopts the existing project, and the guide tells the agent to match by Jira key and title before creating anything.
3. **Given** onboarding is in progress, **When** the agent creates items, **Then** every new item is in Inbox or Planning; nothing is Ready.
4. **Given** the agent calls `finish_onboarding` with a summary, **When** the owner opens Needs you, **Then** one card shows the counts (created, enriched, documents, decisions), the open questions, the proposed Workflow notes, and *Install agent files*.
5. **Given** a client that supports MCP prompts, **When** the owner runs the onboarding prompt, **Then** the agent receives the same guide.
6. **Given** an agent, **When** it tries to change a project's settings or delete it, **Then** it can't; those remain owner actions.

### User Story 16 - Checklist steps with details (Priority: P2)

A ticket's checklist steps can carry details: a description in Markdown, and where the step came from. The owner opens a step in a dialog to read or edit everything about it. Agents add details when they plan, and read a step's details when they work on it. Jira sub-tasks import as steps with their full descriptions, and their comments are collected on the parent.

**Why this priority**: real work (Gameflow's Jira sub-tasks) carries descriptions that a one-line step drops.

**Independent Test**: import a fixture Jira project whose sub-tasks have long descriptions and comments. Each parent's steps carry the descriptions in details, with a source of the Jira key; one note on the parent collects the comments; the step dialog shows it all; and an agent's `get_step` returns the details while `get_item` shows only a marker.

**Acceptance Scenarios**:

1. **Given** a step with details, **When** the owner clicks its title or details icon, **Then** a dialog shows its title, status, source, rendered details, history and subagent notes, with *Previous* and *Next*, and Esc closes it.
2. **Given** the dialog, **When** the owner edits the details and saves, **Then** a new version is recorded (with a conflict check against the version they opened), and agents see the change.
3. **Given** an agent planning, **When** it calls `set_plan` with steps that include details, **Then** they're stored, and `get_item` standard shows each step with a "· details" marker instead of the text.
4. **Given** an agent working a step, **When** it calls `get_step` or `get_context`, **Then** it receives that step's details within the budget.
5. **Given** a Jira import, **When** a sub-task has a description and comments, **Then** its step has the description in details, a header line ("Jira GF-123 · assignee Sam · due Dec 4 · 3 pts"), source GF-123, and its comments appear in one "Comments from Jira sub-tasks" note on the parent, grouped by sub-task with author and date.

### User Story 17 - Install and onboard without manual steps (Priority: P2)

The owner installs the agent files for every client a repo uses in one go and sees, per client, whether what's installed is current. An agent onboards a large repo in one session. Prompted by the Gameflow pilot (owner decision 34).

**Why this priority**: the pilot hit manual steps (one install per client, no way to tell what's installed) and an onboarding too big for single calls.

**Independent Test**: with a repo that has an `AGENTS.md`, install both clients in one go: one summary lists each client's files, `CLAUDE.md` starts with `@AGENTS.md`, and Agent files shows both up to date. An agent then applies 150 or more onboarding operations in batches in one session, each with its own result.

**Acceptance Scenarios**:

1. **Given** a repo with `.codex/` only, **When** the owner opens the Install dialog, **Then** Codex is ticked and Claude Code isn't; with no markers, both are ticked.
2. **Given** both clients ticked, **When** the owner clicks *Install*, **Then** both are written, and one summary lists each client's files.
3. **Given** an installed client, **When** Docket ships newer skills, **Then** its state reads "Installed · update available" with *Update*; after an edit in the repo, "Changed outside Docket" with *Review changes*; the button never says plain *Install* for it.
4. **Given** a repo with `AGENTS.md` and no `CLAUDE.md`, **When** Claude Code is installed, **Then** the new `CLAUDE.md` starts with `@AGENTS.md`, outside the Docket markers; an existing `CLAUDE.md` is never given the line.
5. **Given** an onboarding of 305 matches, 44 enrichments and 39 documents, **When** the agent sends them with `apply_batch`, **Then** each operation is checked like its single call and reports its own result, a failed one changes nothing, and no second connection is needed.
6. **Given** a step imported from a Jira sub-task, **When** an agent adds details through `set_plan` or `update_step`, **Then** they're stored and the history reads "details added by <agent>"; rewriting the details or changing the text is refused.

### User Story 18 - Shared changes and conflict guardrails (Priority: P1)

Agents working in parallel worktrees declare the shared parts each item will change. Docket refuses to start work that overlaps other in-flight work until the owner decides, hands out short leases for single-writer files, flags changes that weren't declared, and warns when two branches are heading for a merge conflict. Every agent sees what other in-flight work will change.

**Why this priority**: without it, unattended agents either wait on unrelated epics or create conflicts and duplicate concepts (the Gameflow pilot hit both).

**Independent Test**: two items declare a change to the same model; the first is claimed; claiming the second is refused with a seam conflict, and Needs you shows an overlap question; choosing *Run one after the other* adds a blocker so the second becomes startable only once the first is merged; choosing *They're compatible* lets it be claimed. A hand-off (`submit_packet`, or `set_status` to `done`) listing a file mapped to an undeclared shared part is flagged. The radar reports two branches that edit the same lines.

**Acceptance Scenarios**:

1. **Given** an item without declarations, **When** anyone moves it to Ready, **Then** it's refused with "Declare the shared parts this item will change (or none)"; the owner may override with a reason.
2. **Given** GF-240 in progress declaring `model:Token`, **When** an agent claims GF-312 which also declares `model:Token`, **Then** the claim fails with `seam_conflict` naming GF-240, GF-312 stays Ready, and Needs you shows "GF-240 and GF-312 both change model Token" with *Run one after the other*, *They're compatible*, and *Open both*.
3. **Given** the project marks `file:…/GameflowDbContextModelSnapshot.cs` as single-writer, **When** two agents take its lease, **Then** the second is told who holds it and until when; the lease ends when the holder's PR merges, it hands off or releases, or it expires.
4. **Given** an agent hands off with changed files (`submit_packet`, or `set_status` to `done`), **When** a file maps to a shared part the item didn't declare, **Then** the hand-off is held (the packet is created but its review gate stays closed; closing as done is refused with `not_declared`) and Needs you shows "GF-312 changed shared parts it didn't declare: table decks".
5. **Given** two in-flight items with branches that conflict, **When** the radar runs, **Then** both items show "Heading for a conflict with GF-240 (3 files)", and both agents see it in their context.
6. **Given** an agent planning GF-330, **When** it calls `get_context`, **Then** it sees the other in-flight items' declared changes to the parts GF-330 declares, and a short list of all in-flight shared changes in the project.
7. *(owner decision 37)* **Given** 4 in-flight epic branches far behind main and 2 current ones, **When** the radar runs, **Then** there are 4 "out of date with main" problems ("GF-228's branch eps5000/redesign-438-shell is out of date with main: 53 files conflict", "Rebase it onto main, or split it into short story PRs. If it's an old draft, remove it from GF-228's branches", "An agent (the lead of GF-228)") plus only the pair conflicts with files beyond those, each lead gets one note, and the owner's Problems shows none of them while the items have leads: Needs you says "Agents are handling 6 problems".
8. **Given** a radar finding on GF-228 still open a day later (or GF-228 with no lead), **When** the owner opens Needs you, **Then** Problems shows it with "Not fixed by an agent for a day" (or "Nobody is working on GF-228"), *Remind the agent*, *Open the item*, *Not an active branch* and *Acknowledge*; *Open the item* lands on GF-228's problem banner, and *Not an active branch* clears the finding at once (Undo brings it back).
9. **Given** an acknowledged problem, **When** an agent calls `propose_resolution` (split, with a plan and a reason), **Then** the problem is back on Needs you with the proposal; *Go a different way* (with a note) keeps it open and tells the agent; a second proposal brings it back; *Approve* tells the agent to go ahead; each choice shows in the agent's `get_context`.
10. *(owner decision 39)* **Given** GF-240 in progress adding `model:Token.expiresAt`, **When** an agent claims GF-312 adding `model:Token.scopes`, **Then** the claim succeeds, and both tickets show "Docket: in parallel" with the reason; if both branches insert at the same line, the radar gives them a merge order, stops neither agent and shows no owner card.
11. **Given** both items change `model:Token.expiresAt`, **When** the second is claimed, **Then** it gets `seam_conflict`, Docket adds a `merged` blocker from the first, the agent takes other work, and Needs you shows one quiet line, not a card, even if a trial merge is clean.
12. **Given** a declaration marked `changes_approved_design` with a note, with or without an overlap and in any Overlap handling mode, **When** an agent claims that item, **Then** the claim is refused with `design_review`, the owner has a Needs you card and a ticket banner with the note, and other items keep running.
13. **Given** that review, **When** the owner chooses *Approve the design change*, **Then** the item can be claimed and isn't asked about again unless its note, parts or kind of change materially change; **When** they choose *Send back* with a required note, **Then** the item stays paused, a held packet is withdrawn, and the agent reads the note. Both can be undone, and only the owner can do either.

### Edge Cases

- **A lead's lease expires mid-work, and the agent calls again with its old run:** it is refused with the current state. The item has already returned to Ready, with its plan and logs kept.
- **Two owner tabs, or the owner and an agent, change the same item at once:** the later write is refused as a conflict. The UI shows the latest state and says who changed it.
- **A packet is open and the owner adds a new review item:** the new item waits for the next round, and the ticket stays open until it is decided.
- **A blocker is in another project, or is archived:** blocking still applies. Archived doesn't mean cleared, and cleared depends on the link's rule.
- **An epic-level review exists:** child tickets without their own review items say "reviewed with its epic". The epic can't close until its children are done or canceled.
- **Imported data contains cycles, or links to items outside the import:** cycles are imported as they are and flagged under Problems. External links are listed in the dry-run report as skipped.
- **A verified-rule blocker has no human review items:** creating such a link is refused, with advice to declare review or use "done".
- **A very long title, or a large document:** titles are truncated with the full text on hover. Documents above the size limit are refused with the limit stated. Unknown file types are download-only.
- **The connection to the service drops in the UI:** a banner says it's reconnecting. After a minute it says changes won't be saved, and actions are disabled.
- **An agent sends text over a field's limit:** refused, with the limit.
- **The extra backup folder is missing, full or not writable:** the default backup still succeeds, and the owner sees a problem ("Extra backup copy failed: <reason>") until a later copy succeeds.
- **Notifications are off or blocked by the browser:** nothing is lost. The tab title count and Needs you still show everything. A burst of handoffs produces one notification per item, not repeats.
- **Context exceeds the budget:** lower-priority sections are cut, with an inline marker. The essentials and decisions are never cut first.
- **The owner archives an item that isn't done:** refused. Cancel exists for that.
- **The owner cancels an item an agent is working on:** the agent's run is interrupted and its claim released, and the agent's next call is refused with the item's canceled state. Items it blocked show "Blocked by canceled X" until the link is removed.
- **A run belonging to a client that never answers liveness checks:** it shows as reported rather than live, never as live by assumption.
- **A deleted project's IDs:** agents get "not found".
- **A worktree was pruned while its run was open:** Docket can't see that. The run goes stale, then interrupted, and the restart list points to the last pushed commit, so the coordinator recreates the worktree from it. Anything unpushed is flagged as possibly lost.
- **A worker parks and never resumes:** it keeps its claim. After 24 hours the owner sees it under Problems and can release the claim.
- **A worker reports nothing about its workspace:** the workspace state is "unknown" and is never treated as safe to prune.
- **The push folder isn't mounted or isn't writable:** *Install* falls back to showing the command, and says why.
- **A repo's AGENTS.md has no Docket markers:** install appends the block between new markers and changes nothing else.
- **An installed file was deleted locally:** the check reports it missing; reinstalling restores it.
- **An agent proposes a change to a file the owner edited since the agent read it:** the proposal shows a three-way comparison; approving it doesn't silently drop the owner's edit.
- **An agent reports hashes for files Docket never installed:** they're listed as unknown, and never treated as a problem on their own.
- **A secret appears in proposed content:** the write check rejects it, as for any text.
- **Onboarding is run twice on the same project:** the second run reconciles against what the first created (matching titles and source paths) instead of duplicating it.
- **An agent tries to onboard with a deleted project's key whose cleanup hasn't finished:** it's refused, as for imports.

## Requirements *(mandatory)*

### Functional Requirements

**Work items and workflow**

- **FR-001**: The system MUST support projects, each with a short key, and items of four types: Epic (the only container), Story, Task and Bug. Item IDs are the project key plus a number, unique and never reused.
- **FR-002**: Items MUST have a title, description, outcome, acceptance criteria, priority (1–3), optional epic, labels, optional planned dates (recording who set them and when), and optional effort.
- **FR-003**: The system MUST enforce the workflow Inbox → Planning → Ready → In progress → Review → Done, plus Canceled, allowing only the transitions defined in the build spec. Disallowed transitions are refused with the allowed alternatives.
- **FR-004**: An item MUST NOT reach Done while any of its human review items is undecided. No other condition gates Done.
- **FR-005**: An epic MUST NOT reach Done until all its children are Done or Canceled.
- **FR-006**: Every change MUST be recorded as an immutable event with the actor (owner, a named agent with its client and label, or the system), the time, and what changed.
- **FR-007**: Concurrent conflicting changes MUST be detected. The losing write is refused with the current record. Retried writes with the same retry key MUST NOT be applied twice.

**Agent access and coordination**

- **FR-010**: Installed agent clients MUST be able to connect over the Model Context Protocol on the local machine, with a shared agent credential. The connecting client is identified from its handshake, plus an optional worker label.
- **FR-011**: Agents MUST be able to list work they may start: Ready, not blocked and unclaimed, sorted by priority, then by how much other work each item unblocks.
- **FR-012**: Agents MUST be able to list resumable work: In progress with no lead (sent back by review, or after a failed run).
- **FR-013**: Claiming the lead on an item MUST be atomic. Exactly one agent can hold it, and a refused claim returns the holder, the last signal and the lease expiry, and is visible to the owner.
- **FR-014**: A lead claim MUST carry a lease that is renewed by any call from that run. When the lease expires, the claim is released, the run is interrupted, and the item returns to Ready with its work kept.
- **FR-015**: Run state MUST be derived only from evidence:
  - live: recent activity from the run's own connection;
  - reported: activity, but not from its own connection;
  - stale: no signal for the stale period;
  - plus needs input, failed, finished and interrupted.

  A run MUST never be shown as finished unless the agent finished it.
- **FR-016**: On service start, every open run MUST become interrupted.
- **FR-017**: Agents MUST be able to publish and revise a plan as one-line steps. A revision changes only what is sent, keeps history, and requires a reason. Owner-added steps are always kept.
- **FR-018**: Agents MUST be able to record checks they ran (state, evidence and provenance), subagent contributions (observed or relayed), progress notes, commits, and links to external evidence. None of these is human approval.
- **FR-019**: Agents MUST be able to declare, edit and remove their own human review items while those items are not in an open packet. They MUST NOT change items the owner added.
- **FR-020**: Agents MUST be able to submit a handoff packet: items to verify, verification steps, what was already checked and how, known gaps, attachments, the commit it was built from, and an estimate. Submission is refused if the item is blocked, a packet is already open, there's nothing to verify, or an agent check is failing without a known gap explaining it.
- **FR-021**: Agents MUST be able to read the owner's review decisions round by round, owner notes and answers. Notes and answers are delivered exactly once.
- **FR-022**: Agents MUST be able to ask the owner one open question per item at a time. Asking marks their run as needing input.
- **FR-023**: Agents MUST be able to poll for changes since a cursor, filtered by project, item and event type, in order and without gaps.
- **FR-024**: Agents MUST be able to read the dependency neighbourhood of an item, to a chosen depth, with planned dates labelled as entered or absent, and the downstream items a given delay would put at risk.
- **FR-025**: Every agent-facing result MUST be bounded (paged lists, a summary view, field selection), and MUST come with a complete compact text rendering. Writes MUST change only what is sent.
- **FR-026**: Every agent-facing error MUST carry a code (validation, conflict, not found, forbidden, unavailable, internal) and a one-sentence next step.
- **FR-027**: Agents MUST NOT be able to record review decisions, answer questions as the owner, write owner notes, archive, delete projects, or release another agent's claim.

**Dependencies**

- **FR-030**: Items MUST be linkable as "blocks" (which affects eligibility) or "relates" (informational only), across projects. Parent epics and "relates" links never block.
- **FR-031**: Each project MUST have a rule for when a blocker counts as cleared: done (the default), PR merged (done, plus a merge reported by the agent), or verified (done, with every human review item approved and none deferred). Individual links MAY override it.
- **FR-032**: Creating a link that would form a cycle MUST be refused, with the cycle path. Cycles already present (for example from an import) MUST be detected and shown as problems.
- **FR-033**: A canceled blocker MUST stay uncleared until someone removes the link, and MUST be shown as a problem.
- **FR-034**: A "verified" link to a blocker with no human review items MUST be refused. A verified blocker that closes with a deferred check MUST stay uncleared and be shown as a problem.
- **FR-035**: Changing a project's rule or a link's rule MUST re-evaluate eligibility immediately, and be recorded.

**Context and decisions**

- **FR-040**: Agents MUST be able to request one bounded context bundle for an item, in this priority order: essentials (with a count of unread notes, without delivering them); active decisions in scope, owner's first; epic and label briefs; blockers with what each is waiting for, and dependents; planning documents; the last review. There are three size budgets, and truncation is always marked.
- **FR-041**: Decisions MUST have a scope (project, epic, label or item), a title, the decision, an optional rationale, an authority (owner or agent), and a status (active, superseded or withdrawn). An item's context includes every active decision from its project, epic, labels and itself.
- **FR-042**: Owner decisions MUST be authoritative. Agents can publish agent decisions, supersede or withdraw agent decisions, but not change owner decisions.
- **FR-043**: The owner MUST be able to record decisions, confirm agent decisions (making them owner decisions) and withdraw any decision. Withdrawn and superseded decisions stay readable in history.

**Human review**

- **FR-050**: The owner MUST be able to decide each item in an open packet as approve, needs changes (note required; becomes a checklist step or a new Bug in Ready linked to the ticket), or defer (optional note; optional follow-up test ticket in Inbox carrying the same check).
- **FR-051**: The outcome MUST follow from the decisions:
  - any "needs changes": the ticket returns to In progress, and its review items come up again;
  - otherwise: the ticket closes with the owner recorded as closer.

  Approvals carry forward to later rounds.
- **FR-052**: A packet MUST be marked out of date when a newer commit is reported for its ticket, or for any child of an epic with an epic-level packet. The owner MUST be able to ask for a fresh packet, which returns the ticket to In progress, withdraws the packet, and notifies the agent.
- **FR-053**: Deferred checks MUST remain listed for the owner and for agents (for cleanup) until their follow-up is done and approved, or they are re-declared and approved.
- **FR-054**: Earlier packet rounds MUST remain readable, with their decisions shown by outcome (approved, needed changes, deferred), each in a distinct style.

**Owner UI**

- **FR-060**: The UI MUST provide: Needs you (home), Work (board, list, map, timeline, with an Epics row), item pages (four views), the handoff packet screen, label pages, Agents, and Settings (projects, connections, service health).
- **FR-061**: Only items that need the owner (handoffs ready and open questions) MAY drive the red attention count. Problems MUST list stale and failed runs, cycles, date risks, canceled blockers, and verified blockers with deferred checks, each with one action that opens the right place.
- **FR-062**: Every owner change MUST be undoable for a short period, or confirmed when destructive, with focus on Cancel.
- **FR-063**: The UI MUST update live as agents change data, keep the owner's focus, and warn clearly when the service is unreachable.
- **FR-064**: The owner MUST be able to quick-capture items, move items between Inbox, Planning and Ready, change priority, add checklist steps, checks and review items, answer questions, leave notes, release stale claims, return failed work to Ready, archive and unarchive done items, record and confirm decisions, set each project's blocker rule, edit an item's title, description, outcome and acceptance criteria inline, and cancel any open item.
- **FR-064a**: Owner edits to an item's text MUST use the same conflict detection as agent writes: an edit based on a stale version is refused with the latest text shown. Edits MUST be undoable, recorded with the owner as the actor, and visible to agents on their next read.
- **FR-064b**: The owner MUST be able to cancel any open item with an optional reason. Cancel MUST be undoable, and it is recorded as the owner's.
  - **An item with an active lead:** its run ends as interrupted, and the agent's next call gets the current state.
  - **An item with an open packet:** the packet is withdrawn.
  - **An epic with open children:** canceling is refused, naming those children.
  - Canceled items leave the owner's default views, but stay searchable.
  - Undo restores the item's previous status. It doesn't restore an interrupted run.
- **FR-065**: Each item MUST open on the view the owner last used for it. Opened items MUST appear as tabs (at most 8) that remember their view. Scope MUST reset to All projects on each new visit.
- **FR-066**: Every state, provenance and attention signal MUST carry text, not just colour. The UI MUST meet WCAG 2.1 AA in light and dark themes, at window widths down to 1024 px.
- **FR-067**: Search MUST find items (including archived and imported ones, by Jira key), labels and views.
- **FR-068**: The owner MUST be able to opt in to desktop notifications from the browser. Only new "for you" events notify: a handoff becoming ready, or a question being asked. There is at most one notification per event, and clicking it opens the item. The browser tab title MUST show the current for-you count. Nothing is sent off the machine. If the owner declines or revokes permission, the UI keeps working without notifications.

**Documents**

- **FR-070**: Agents and the owner MUST be able to store documents on items or projects. A document stored again under the same name becomes a new immutable version, and earlier versions are kept.
- **FR-071**: The UI MUST preview Markdown (sanitised), plain text and structured text, images, video and PDF. It MUST offer download for every document, including unknown types.

**Dates, effort, forecast**

- **FR-080**: The timeline MUST show planned dates labelled with who set them, actual worked time, blocker end dates, date risks, and undated items.
- **FR-081**: A burn-down MUST show remaining effort per day for the chosen scope, with scope additions marked and unestimated items counted separately.
- **FR-082**: A forecast MUST appear only once at least 8 estimated items have completed in the last 4 weeks, in at least 2 different weeks. It MUST show P50 and P85 dates with its assumptions, and MUST never change planned dates.

**Jira import**

- **FR-090**: The owner MUST be able to run a dry run against a Jira Cloud project that writes nothing and reports mapped, skipped and lossy data per field, lossy items with reasons, cycles, and the fields used.
- **FR-091**: After review, the import MUST create all records together, preserve Jira keys as searchable references, mark items as imported, and store the report with the project.
- **FR-092**: The Jira credential MUST be held only for the import session and MUST never be stored, logged or included in the report.

**Operation and safety**

- **FR-100**: The service MUST start with one command, and MUST be reachable only from the local machine by default. Requests with a disallowed Host or Origin MUST be refused.
- **FR-101** *(amended by owner decision 32)*: **In protected mode**, owner actions MUST require an owner session established with an owner key that agents never receive. The session lasts 30 days from last use in that browser. The owner MUST be able to lock a browser (ending its session) and rotate the key (ending every session). An agent's credential MUST NOT be accepted for any owner action.
- **FR-102**: Data and documents MUST survive container replacement. Health and readiness checks MUST identify storage problems.
- **FR-103**: Nightly backups MUST include records and documents, MUST be kept for a stated period, and MUST be restorable with a documented command. By default, backups are stored with the service's data.
- **FR-103a**: The owner MUST be able to opt in to an extra backup location: a folder on the host machine. When it's enabled, each nightly backup is also written there, with the same retention. Settings MUST show each backup location with its last successful backup time. A failed copy to the extra location MUST appear as a problem, and MUST NOT affect the default backup.
- **FR-104**: Deleting a project MUST require typing its key, and MUST remove its records and documents together.
- **FR-105**: Text that looks like a secret MUST be refused on write and never stored or logged. Credentials MUST never appear in logs.
- **FR-106**: The service MUST NOT launch agents or call model APIs.
- **FR-107**: Settings MUST show the agent connection instructions for each supported client, and a compatibility matrix of verified clients.
- **FR-108** *(default, not asked)*: The service MUST keep a diagnostic log of each agent call (tool, client and label, run, duration and outcome code), without call contents, so the owner can see why an agent struggled.
- **FR-110** (owner decision 26): Runs MUST be able to record where their work lives (host, repo, worktree path, branch, base ref and SHA, head and pushed commits, and whether there are uncommitted changes) and the orchestrator's identifiers. These are set on claim or start and updated as work proceeds.
- **FR-111**: Runs MUST be able to record the brief they were given, stored immutably with the item and returned unchanged for a restart.
- **FR-112**: Runs MUST be able to park with a reason and what they're waiting on (items, the orchestrator, a person, a time). A parked run never goes stale or loses its claim, and resumes on its next call. It's flagged ready to resume when its waits clear. The owner sees parked runs past 24 hours, and runs ready to resume but unattended for 30 minutes.
- **FR-113**: Runs MUST be able to declare and release long-lived resources (processes, dev servers, sessions, containers, temp directories, ports) with enough detail to find them. Resources still unreleased 15 minutes after their run ends MUST show to the owner as orphaned, with an action to mark them released.
- **FR-114**: Every ended run MUST record why it ended (finished, failed, released, lease expired, released by the owner, service restart, canceled). Runs that ended unexpectedly with unpushed or uncommitted work MUST show to the owner as "unpushed work may be lost" until a later push or the owner marks it handled.
- **FR-115**: The system MUST provide a restart list for coordinators: interrupted, stale and parked runs, each with its brief, workspace, last pushed commit, checklist progress and open question; every workspace with its state (in use, parked, at risk, safe to prune, unknown); and orphaned resources.
- **FR-116**: The owner UI MUST show where each run's work lives (branch, worktree, push state, resources, brief), offer a copyable resume note, and list every workspace with its state on the Agents page.
- **FR-117**: The system MUST NOT inspect, stop or delete anything on the host, except reading and writing agent files in a folder the owner explicitly mounts for that purpose (FR-125). Recovery actions are the coordinator's or the owner's, guided by what the system records.
- **FR-120** (owner decision 29): The owner UI MUST provide Help articles, reachable from the sidebar, the search palette and contextual "?" links.
- **FR-121**: The system MUST keep the agent files it ships (each skill and the AGENTS.md block) in three layers: bundled (read-only, updated by upgrades), service-wide edits, and per-project overrides. Each edit is a new version with an author, note, history and diff, and can be reverted to the layer below.
- **FR-122**: For each project, the system MUST show the effective agent files (which version of each file applies and from which layer), and MUST flag files whose bundled version changed after the owner edited them, without overwriting the owner's version.
- **FR-123**: Each project MUST be able to hold Workflow notes (Markdown, ≤ 10,000 characters), versioned like the agent files, and `get_context` MUST include them for that project's items.
- **FR-124** (changed by owner decision 50): The system MUST offer installing a project's effective agent files, for Claude Code or Codex, into that project's repo, by a copy-paste command that downloads them from Docket with a short-lived single-use link. It MUST refuse a new user-wide install.
- **FR-125**: The system MUST offer an opt-in push install into a host folder the owner mounts for that purpose. It writes only skill folders and the marked Docket section of AGENTS.md/CLAUDE.md, and never deletes, except folders Docket itself installed and recorded, when unmodified (B28: the `tasklite-*` skill folders an install from before the rename recorded in its manifest, removed only while each still matches the recorded hash; an edited one is kept and reported).
- **FR-126**: Every install MUST be logged with its time, client, target, method and the exact version of every file, and installed files MUST carry a manifest of those versions.
- **FR-127**: The system MUST show whether installed copies differ from what was sent: in the UI for pushed installs, and through a copy-paste check command for others.
- **FR-128** (owner decision 30): Agents MUST be able to read, through MCP, the agent files and Workflow notes in effect for a project, and to propose a change to any of them with a reason. A proposal changes nothing until the owner approves it.
- **FR-129**: The owner MUST be able to approve, edit then approve, or decline each proposal, seeing a diff against the current version (and a three-way view if the file changed since the agent read it). History MUST record the proposer and the approver.
- **FR-130**: Agents MUST NOT be able to change agent files or Workflow notes directly. Proposals are the only agent path.
- **FR-131**: The system MUST detect installed instruction files that differ from what was sent: by checking push-folder installs on a schedule, and from instruction hashes agents report when they claim an item.
- **FR-132**: For each detected difference, the owner MUST see what changed (a diff, when the content is available) and be offered *Adopt* (save it as the project's copy), *Restore* (reinstall Docket's version) or *Keep local* (accept it; no further alerts until it changes again).
- **FR-133**: Each run MUST record the instruction versions it reported working from, and the owner MUST see them on the run, flagged when they differ from what was sent.
- **FR-134**: The shipped skills and AGENTS.md block MUST tell agents to propose instruction changes through Docket rather than editing installed files, and to report their instruction hashes when they claim work.
- **FR-135** (owner decision 31): The owner MUST be able to create a project in Settings (key, name, colour, blocker rule).
- **FR-136**: Agents MUST be able to start onboarding through MCP: create a new project, or adopt an existing one, and receive the onboarding guide in the tool result, so no installed files are needed.
- **FR-137**: The onboarding guide MUST be bundled, editable by the owner like the other agent files (as the default or per project), and also offered as an MCP prompt.
- **FR-138**: The guide MUST direct agents to reconcile with items already in the project (Jira keys, titles, source paths) before creating new ones, to create everything in Inbox or Planning, to attach planning sources as documents, to propose Workflow notes, and to finish with a summary.
- **FR-139**: Finishing onboarding MUST give the owner one review card: what was created and enriched, the documents and decisions added, open questions, the proposed Workflow notes, and *Install agent files*.
- **FR-140**: Agents MUST NOT change a project's settings or delete a project. Projects an agent created are marked as such until the owner reviews them.
- **FR-141** (owner decision 32): By default (local trust), the UI MUST open without an unlock step, and agents MUST connect from the local machine without a token. The Host and Origin guards (FR-100) MUST still apply in every mode.
- **FR-142**: Every owner action MUST record how it was made (the browser UI, or another client such as a script, identified by its user agent), and Activity MUST show it.
- **FR-143**: A **protected mode** setting MUST restore the owner session (FR-101) and the agent bearer token. Turning it on or off MUST be an explicit configuration change, never done from the UI by an agent.
- **FR-144**: The agent-files install MUST also write each client's project connection file into the repo (`.mcp.json` for Claude Code, `.codex/config.toml` for Codex), containing no secret. In protected mode it references the token through an environment variable. *Check* and drift MUST cover these files.
- **FR-145** (owner decision 33): Work steps MUST support optional details (Markdown, ≤ 10,000 characters) and an optional source (≤ 100 characters, for example a Jira key), versioned with the plan like the rest of the step.
- **FR-146**: The owner UI MUST show a step dialog (title, status, source, rendered details, history, subagent notes, previous and next, editable details with a conflict check). Rows show a details indicator; there's no inline expansion.
- **FR-147**: Agents MUST be able to write details and source in `set_plan`, update details in `update_step`, and read one step in full with `get_step`. Ordinary item reads MUST show only a details marker; `get_context` MUST include the current step's details within its budget.
- **FR-148**: The Jira import MUST put each sub-task's description into its step's details (with a header line for assignee, dates and story points), set the source to its Jira key, and collect all sub-task comments into one note on the parent, grouped by sub-task.
- **FR-149** (owner decision 34): The agent-files install MUST accept several clients at once (the dialog, the owner API, push and the copy-paste command), defaulting to the clients whose markers the repo has, else both, and MUST show one summary of each client's files. The single-client form MUST keep working.
- **FR-150**: For each client and target, the dialog and Agent files MUST show one of "Installed · up to date", "Installed · update available", "Changed outside Docket" or "Not installed", with the matching action, computed from the latest install's manifest and the drift checks without new stored state. An installed client MUST NOT be offered a plain *Install*.
- **FR-151**: When a repo has `AGENTS.md` but no `CLAUDE.md`, the Claude Code install MUST create `CLAUDE.md` starting with `@AGENTS.md`, outside the Docket markers, and MUST NOT add the line to an existing `CLAUDE.md`.
- **FR-152**: Agents MUST be able to send up to 100 writes in one call (`apply_batch`), each checked like its single call (secrets, limits, versions) and applied on its own with its own result; token budgets MUST hold.
- **FR-153**: Agents MUST be able to set or extend the details of steps imported from Jira through `set_plan` and `update_step`, recorded as "details added by <agent>"; the step's text, and owner-typed steps, stay owner-only.
- **FR-154** (owner decision 35): The owner MUST be able to add an optional note to a *Looks good* verdict, and choose where to keep it: this ticket (the default), the epic's future tickets (only when the ticket has an epic; otherwise the choice is disabled with a reason) or all of the project's work.
- **FR-155**: A note on an approval MUST be stored on the verdict, posted as an owner note on the item ("Approved with a note: …") delivered to its agent like other owner notes, and shown in the packet's round history and the item's Activity.
- **FR-156**: A note kept for the epic or the project MUST also become an owner decision in that scope: the title from the note (≤ 120 characters, cut at a word boundary), the full note as the decision, and "From your review of <item>, round <n>: <finding>" as the rationale, linked from the item's Activity. Agents MUST receive it through the decisions in scope (`get_context`, `get_item`).
- **FR-157**: The decision MUST be created in the same transaction as the verdict, so undoing the review also removes it. *Needs changes* and *Defer* MUST keep their behaviour.
- **FR-158** (owner decision 36; DKT-305): Each project MUST keep a registry of **shared parts** (kinds: table, model, endpoint, file, other, agent_file, workflow, tool, budget and doc; a normalised key such as `model:Token` or `doc:global/docs/BUILD_SPEC.md#5.21`; optional path patterns that map changed files to the part; a single-writer flag). Existing keys and declarations remain valid. Agents MAY add parts; only the owner marks a part single-writer or removes one. Docket-record identity matching, computed knock-on matching and Ready enforcement follow in DKT-309/310.
- **FR-159**: An item MUST declare the shared parts it will change (each with add, change or remove, and a note), or declare none, before it can move to Ready. The owner MAY override with a reason, recorded in Activity.
- **FR-160**: Claiming an item MUST be refused (`seam_conflict`) when one of its declared parts is declared by another in-flight item (Ready-claimed, In progress, or Review), unless the owner has marked that pair compatible or one blocks the other. Docket MUST raise one owner question per pair, with *Run one after the other* (adds a `merged` blocker), *They're compatible*, and *Open both*.
- **FR-161**: Single-writer parts MUST be taken with a lease (one holder; ends on merge, hand-off, release or expiry; renewable). Taking a held lease MUST fail with who holds it and until when.
- **FR-162**: Hand-off (`submit_packet`, and `set_status` to `done`) MUST accept the changed file list. Files that map to parts the item didn't declare MUST hold the item for owner review with a question (a held packet, or a refused close); the owner can add the parts to the declaration or send it back.
- **FR-163**: When the project's repository is reachable from Docket, a conflict radar MUST trial-merge in-flight items' branches with each other and with the main branch at least every 15 minutes, without writing to the repository, and flag pairs that conflict on the items and in agents' context.
- **FR-164**: `get_context` MUST include the declared changes of other in-flight items that overlap the item's parts, and a capped list of all in-flight shared changes in the project.
- **FR-165** (owner decision 37): Every problem Docket shows (radar findings, stale or failed runs, cycles, date conflicts, canceled or unverified blockers, recovery problems, agent file drift, overlaps and undeclared holds) MUST say what's wrong, what fixes it and who acts (an agent, or the owner), in plain words written by the server, the same for the owner and for agents.
- **FR-166**: Agent problems (radar findings) MUST go first to the leads of the items involved, in `get_context` and as one note on each item, and MUST reach the owner's Problems only when no item involved has a lead or they are still open after `DOCKET_AGENT_PROBLEM_GRACE_HOURS` (default 24), saying why ("Nobody is working on GF-228", "Not fixed by an agent for a day"). Needs you MUST say how many problems agents are handling and list them on request. Owner decisions MUST stay immediate.
- **FR-167**: Agent problem cards MUST offer *Remind the agent* (the explanation as an undoable owner note), *Open the item* and, for a radar finding, *Not an active branch* (removes that reported branch, undoable; the finding clears at once). Every card and banner MUST link to the Help page "Problems and what to do".
- **FR-168**: Every problem card MUST offer *Acknowledge* (undoable; who and when are stored); an acknowledged problem MUST leave Needs you until a proposed resolution arrives or it materially changes (another kind, a new branch, or files beyond the acknowledged ones). A decision on its proposal MUST count as acknowledging it.
- **FR-169**: The item page MUST show a problem banner on every tab while the item has an open problem, acknowledged or not ("Acknowledged by you <when>"), with a warning icon that has an accessible name, the three lines, any proposed resolution and the same actions; several MUST stack with a count, and the Problems card's *Open* MUST land on it (`?problem=<id>`).
- **FR-170**: The radar MUST report a branch that conflicts with main as one "out of date with main" problem, MUST leave out a pair whose conflicting files are all explained by either branch's conflict with main (reporting only the files beyond), and MUST clear a finding as soon as its branch stops being reported.
- **FR-171**: Agents MUST be able to propose a resolution of a problem or of an item (`propose_resolution`: split, rescope, reorder or other, a plan in Markdown and a reason). The owner MUST be able to *Approve*, *Go a different way* (a note is required; the problem stays open and the agent may propose again) or *Acknowledge* it, from a Needs you card or the banner; each choice MUST reach the proposing agent and the item's lead as an owner note and in `get_context`.
- **FR-172**: Routine fixes (rebasing onto main, removing an archival branch from the item's branches) MUST need no proposal; the agent acts and the item's Activity records it.
- **FR-173** (owner decision 38): A ticket's Decisions section MUST list only the decisions scoped to the ticket, its epic and its labels, labelled by scope; an epic's MUST list its own and its labels'. Project decisions MUST NOT be listed there; instead one line MUST say how many active project decisions also apply ("N project decisions also apply · View", only when N > 0) and link to the project Decisions page. *Show withdrawn and superseded* applies to what's listed.
- **FR-174**: Each project MUST have a Decisions page listing every project-scope decision with *Confirm* (agent decisions), *Supersede*, *Withdraw* (each undoable) and *+ Record a decision* (scope Project), and a *Needs your review* filter (agent-recorded, unconfirmed). It MUST be reachable from the "also apply" line, the project switcher, Settings → Projects and Help.
- **FR-175**: An agent's new project-scope decision MUST appear in Needs you as a card with its text and reason, *Confirm*, *Withdraw…*, *Acknowledge* and *Open*, counted as for you, until the owner confirms, withdraws or supersedes it, or acknowledges it (it stays an agent decision; undoable). Item, epic and label decisions MUST NOT create cards. Agent project decisions recorded before this change MUST show as one grouped card per project, not a card each.
- **FR-176**: Agents' reads MUST be unchanged: `get_context`, `get_item` and `list_decisions in_scope_of` include every decision in scope, project ones included, with no tool description changes.
- **FR-177** (owner decision 39, amending FR-160 and FR-162): For any overlap, Docket MUST ask in order: can they safely run at the same time; if not or if unclear, would running them in order solve it; and only if neither works, or it changes an approved design, reach the owner, with the evidence and a recommendation.
- **FR-178**: A declared change MAY name a member (`model:Token.expiresAt`, `table:decks.archived_at`). A bare part MUST mean "could touch anything in it", and existing declarations MUST keep working as bare parts. Each change MUST carry `design_impact` (`none` by default, or `changes_approved_design` with a required note).
- **FR-179**: Docket MUST classify an overlap at the claim and whenever declarations or radar results change. File-only overlaps and add-only changes to different members run in parallel. The same member, a change or removal touching a part another item uses, a bare part overlapping a semantic part, or anything unclear MUST be sequenced with a `merged` blocker (first claimed goes first) and `seam_conflict`. Unclear MUST NOT reach the owner by itself.
- **FR-180**: An overlap MUST reach the owner when sequencing would create a blocker cycle, agents report disputed ownership, or an automatic outcome is still unresolved after `DOCKET_OVERLAP_GRACE_HOURS` (default 24). A clean trial merge MUST NOT override a semantic sequence.
- **FR-181**: A real text conflict between two in-flight branches MUST NOT stop either agent: Docket MUST pick a merge order (the first to merge, or else the earlier claim) and tell both leads through `get_context` and one note, naming the files. The radar MUST also run soon after a branch or commit is reported (debounced, read-only). The UI and Help MUST say it sees committed local branches only, and that a clean trial merge means git can combine them, not that they work together.
- **FR-182**: Undeclared shared files at hand-off MUST get the same three questions: a safe overlap is added to the declaration, attributed to Docket, without a hold; the rest are sequenced or escalated.
- **FR-183**: Settings MUST offer Overlap handling (*Agents resolve*, the default; *Ask on shared data*; *Ask on every overlap*) as a global default with an optional per-project override. Only the owner can change it (no MCP write).
- **FR-185** (owner decision 39): A declared change to an approved design MUST always reach the owner, with or without an overlap and in every Overlap handling mode, as a Needs you card and a ticket banner showing the item and the note, with *Approve the design change* and *Send back* (a note is required). Both MUST be undoable and attributed to the owner.
- **FR-186**: Until it is approved, that item MUST be paused and no other item: `claim_lead` and starting it MUST be refused with a clear error, closing it MUST be refused, a packet MUST be held, and the agent MUST be told to pause only the affected work and take other work.
- **FR-187**: An approval MUST hold for that declaration, and MUST NOT ask again unless its design note or affected parts materially change. An agent MUST NOT be able to approve or clear an open review, and the automatic overlap classifier MUST NOT clear it.
- **FR-188** (owner decision 41): A Docket restart MUST NOT end open runs. Each MUST keep its claim, workspace and `run_id`, with a lease of at least `DOCKET_RESTART_GRACE_MINUTES` from the restart, and MUST end by normal lease expiry if its agent never returns. An open child run MUST get the same window as a stored deadline that another restart doesn't move: a signal continues it, and a child silent at the deadline MUST end as interrupted (`service_restart`) without affecting its parent. Parked children MUST stay parked, and children MUST NOT gain a lease outside a restart. One `service.restarted` event MUST record the restart.
- **FR-189**: The backup scheduler MUST compare the wall clock at startup and on each wake, and when the newest good backup is older than the last scheduled time MUST run one catch-up backup, never concurrently.
- **FR-190**: A failed or overdue backup MUST be an owner-visible Problem with a plain explanation, and MUST clear on the next success.
- **FR-191**: Parked-too-long and unpushed-work Problems MUST go to the lead or coordinator first, and reach the owner only when no one can act on them or after the grace period, saying why.
- **FR-192**: When the repository is readable, unpushed work MUST be checked read-only against git and report commits and uncommitted changes separately, and MUST NOT call a commit unpushed when it is on main. Otherwise it MUST say the state is unverified.
- **FR-193**: Work on a canceled or deferred item MUST say so and MUST NOT tell the owner to push it. Docket MUST NOT delete a worktree or files itself.
- **FR-194**: The owner's outcomes on that work (*Keep for later*, *Safe to discard*) MUST say what they do and don't do before confirming, including whether the worktree may count as safe to prune, and MUST be undoable.
- **FR-196** (owner decision 42): Every producer session MUST be able to connect to Docket at launch with no credentials in shared or committed files and no change to user-level client config.
- **FR-197**: A named coordinator (the run's recorded orchestrator, or one the owner registered for the project) MUST be able to set a run's current action, park reason or waiting-on, or resume it, without its `run_id`. Docket MUST record who did it, and this MUST NOT grant claim, close, review or owner power.
- **FR-198**: When a parked item gets newer real activity or a blocker clears, Docket MUST mark it ready to resume or visibly flag it within a few minutes. A flag MUST clear when the run or a coordinator responds and MUST NOT flap.
- **FR-199**: Worker claims and releases under one producer MUST NOT move a story between In progress and Ready. One active lead and all seam, lease, design-review and overlap protections MUST hold, and a real release or an expired producer hold MUST return it to Ready.
- **FR-200**: A read-only tool call MUST NOT resume a parked run, renew its lease or change its park. Only a mutating call naming the run resumes it.
- **FR-201** (owner decision 43): `/` MUST be the Overview page, for one project or All projects, with every owner action from Needs you still available and first among the page's sections. Old Needs you links MUST keep working.
- **FR-202**: Overview's metrics MUST each be defined once on the server and be read-only. Completed MUST count tickets that entered Done in the window and are still Done, excluding epics, canceled tickets and imports.
- **FR-203**: Agents MUST be counted per story at producer level, never as raw runs, so a story handed between workers counts once. The sidebar's Agents badge MUST equal Overview's *working* count for the same project scope, from one server-side source. A view that lists raw runs MUST say so.
- **FR-204**: Every number on Overview MUST link to a view showing exactly what it counts. The time window MUST offer 24 hours, 7 days and 30 days, default to 7 days, compare with the preceding window, and be remembered per browser, working when storage is unavailable.
- **FR-205**: Overview MUST NOT show an estimated metric, except token use under FR-259–FR-268 (decision 48, B63), which is measured and labels its estimate. Charts MUST have text equivalents, and status MUST NOT be shown by colour alone.
- **FR-206** (owner decision 44): A named coordinator (FR-197) MUST be able to park an item's live lead run with a required duration, a reason and what it waits on, without its `run_id`, gaining no claim, close, review or owner power.
- **FR-207**: A coordinator's park MUST be at most 4 hours, and its deadline at most 24 hours after the run's last own signal, across renewals. A request over a limit MUST be refused with a clear error and MUST NOT be shortened. A coordinator MUST be able to renew within the limits or end the park early, and Docket MUST record and show who parked it and until when.
- **FR-208**: At the deadline, including one that passed while Docket was down, the run MUST return to open on a lease of the restart grace, so a live agent continues and a dead one loses its claim through normal lease expiry. Docket MUST NOT leave it parked past the next sweep, release it directly, or process an expiry twice.
- **FR-209**: A run's own park MUST stay unlimited. Its later `park_run` MUST replace a coordinator's time limit, a real write by it MUST resume it, and a read MUST NOT. A coordinator MUST NOT be able to put a limit on a park the run set itself.
- **FR-210**: An expired coordinator park MUST reach the coordinator through the feed and the digest, and the owner only under FR-191's routing. A park MUST NOT extend or hide a part lease, and overlaps, holds, producer holds, activity flags and `resume_ready` MUST work as for any parked run.
- **FR-211** (owner decision 45): Every parked lead MUST show what it waits for and what clears it, how long since that run first parked on it, who owns the next action, and one exact sentence on how the same run resumes, derived from stored facts, in `park_run`, `get_digest`, `get_context` on the item and its blocker, and the item page, inside the token budgets.
- **FR-211a**: When a named blocker's link was created after the waiting run claimed the item, the card MUST add a short advisory to confirm the blocker holds the whole story and, if only part is held, to split that part out. It MUST NOT add a link type, flag, event or gate.
- **FR-212**: The next action's owner MUST be the blocker's live lead, else the run's recorded orchestrator, else a project coordinator, else the owner, following an uncleared blocker chain with a bounded depth and surviving a cycle.
- **FR-213**: Docket MUST flag `wait_no_next_step` when an uncleared blocker has no live lead, no open question, no pending packet or owner action, and no real activity for 15 minutes, checked in the two-minute job with no git. Flags MUST raise once and clear when the condition ends, without flapping.
- **FR-214**: Docket MUST flag `wait_owner_unasked` when a run waits on a person, or its park reason or a direct blocker's text says an owner decision is pending, and that item has no question, proposal (including a pending Workflow or agent-file proposal from one of its runs), review or other owner action. Text citing a recorded decision or a choice already made MUST NOT count.
- **FR-215**: Wait flags MUST go to agents first, with one `run.wait_flagged` event each, and reach Needs you and the badge only under FR-191's routing, saying why.
- **FR-216**: When every named blocker clears, Docket MUST emit one `run.resume_ready` naming the same run, label, client and dispatch with the resume instruction, without implying delivery. Nothing in FR-211–FR-216 may block a claim, status change, queue or delivery.
- **FR-217** (owner decision 46): A host process MUST tell the coordinator of an item's live lead (open, needs input or parked) through Orca when an owner-side change can affect the lead's work: edits to the title, description, outcome or acceptance; status changes, cancel and archive; decisions published or confirmed on the item; owner notes; answered questions; review, overlap and hold decisions; blocker links added or removed; and `run.resume_ready`. An item with no live lead MUST get no message.
- **FR-218**: It MUST ignore agent-authored events and housekeeping, and MUST NOT write to Docket, resume, park, claim, change a status or consume a one-time delivery.
- **FR-219**: A message MUST name only the item, the kinds of change and, as information only, the implementer's Docket run and dispatch, never answer, note or ticket text. Because an agent using the owner API is recorded as the owner, it MUST say "from the owner side".
- **FR-220**: Edits to a ticket MUST be batched until 60 seconds of quiet and for at most 2 minutes after the first change. An answered question MUST go immediately and carry what is waiting on that ticket.
- **FR-221** (changed at the shared host coordinator's requirement; owner accepted 2026-11-23): The relay MUST message only the coordinator and MUST NOT send to a dispatch address on any path, including `test-send`. It MUST NOT send to a stored Run ID or session address. The target MUST be the Run `worker-show` reports for the lead's recorded dispatch. The message MUST leave the coordinator to decide whether and when to relay it under its own gates, and MUST tell it not to call `get_item` on the implementer's behalf. With no coordinator, the change MUST be recorded locally as undelivered and MUST NOT raise anything in Needs you.
- **FR-222** (changed at the shared host coordinator's requirement; owner accepted 2026-11-23): The relay MUST keep a durable cursor and ledger outside the repo, start at the end of the feed on its first run, catch up once after a stop under 24 hours, coalesced per ticket and within the rate limit, deliver at least once (a rare repeated pointer after a crash or reconcile is accepted), bound its retries, rate-limit per session and run one instance at a time. After a stop of 24 hours or more, a batch held that long, or an untrusted state, cursor or feed, it MUST enter `hold_reconcile`: send nothing, keep its cursor, report what is waiting with no content, and leave only through an explicit operator `reconcile` command. It MUST NOT drop an event without a record.
- **FR-223**: The relay MUST offer a local status and log with no message content, and a documented per-user auto-start on Windows. It MUST need no server change.
- **FR-224** (owner decision 47): `ask_owner` MUST require a plain one-sentence question, context, why it matters, 2 to 4 options each with a description and consequences, exactly one recommended option and its reason, and MUST accept optional technical details.
- **FR-225**: Every field except the details MUST be refused when it contains a Docket or tool ID, a commit hash, a code path or a link, with an error naming the field and what to do. Ticket keys MUST be allowed. The check MUST NOT judge reading level.
- **FR-226**: A call in the old single-text shape MUST get a `validation` error that teaches the new shape. Questions stored before decision 47 MUST keep rendering and answering as they did.
- **FR-227**: The owner MUST be able to answer in an accessible dialog showing the background, why it matters, each option with what happens if chosen, the recommendation and its reason, an optional note, *Something else* for free text, and collapsed technical details, and MUST be able to pick the recommendation in two actions.
- **FR-228**: The agent MUST receive the chosen option and note from `get_item` in a structured form and as readable text, so text-only clients see the choice. Undo, delivery once and the read receipt MUST be unchanged.
- **FR-229**: The agent skills and MCP instructions MUST tell agents what to check before asking, what to decide themselves, what only the owner decides, and how to write for someone who has not seen the work.
- **FR-230** (owner decision 48): Overview MUST show tickets finished, PRs merged and times parked per day or hour for the selected window and project, each defined once on the server, with an axis of whole numbers, a tooltip on hover and keyboard focus, and a text alternative.
- **FR-231**: Merged MUST count only what Docket has on record, MUST say so, and MUST say when finished tickets have no merge recorded. It MUST NOT be estimated.
- **FR-232**: Parked MUST count `run.parked` events and exclude epics.
- **FR-233**: When the trends diverge, Overview MUST say so in one plain sentence, and MUST NOT change the Needs you badge.
- **FR-234**: A read-only daily brief, linked from Overview, MUST show what finished, what's stuck, what needs the owner and what changed in decisions, for a chosen day in the configured timezone, per project or All, with every line linking to its ticket, or to the Decisions page for a decision wider than one ticket.
- **FR-235**: The brief MUST show a cost section only when the token use source is on (FR-259), and MUST NOT show a placeholder. Any dollar figure MUST be labelled as FR-267 requires.
- **FR-236**: A wait on a person MUST NOT raise `wait_owner_unasked` unless text says an owner decision is still pending.
- **FR-237**: A park reason citing an active decision that applies to the item at any scope MUST NOT raise `wait_owner_unasked`, whenever that decision was made.
- **FR-238**: A run held by an active owner decision MUST show "Held by your decision" with a link, MUST NOT raise `parked_too_long` or `wait_no_next_step`, and MUST NOT reach the owner for being parked. An agent's decision MUST NOT silence an alert. When the owner lifts the decision, aging MUST restart from that moment.
- **FR-239**: The sweeper MUST end a part lease past its stored expiry, even for a parked holder, with `end_reason: expired` and one `lease.ended` event naming the holder's coordinator.
- **FR-240**: Work MUST split Ready into Startable and Waiting on its board, filters and counts without changing the stored status, and each waiting ticket MUST say what it waits on.
- **FR-241**: `get_digest` MUST list ranked next work (priority, transitive unlocks, age, each with a reason) and bottlenecks (unowned Inbox or Planning tickets blocking real work), and Overview's In flight card MUST link to Startable. Both MUST stay fast at 300 items and be cycle-safe.
- **FR-242** (owner decision 48): The owner MUST be able to choose a ticket or epic as a goal on the Map and see the longest chain of open hard blockers to it highlighted, with the rest muted.
- **FR-243**: The critical path MUST name the one ticket to move next and why, MUST handle cycles and ties deterministically, and MUST add no status, link type or gate.
- **FR-244**: The chain MUST also be available as an ordered text list, and its status MUST never be shown by colour alone.
- **FR-245**: Agents → Workspaces MUST be able to show every worktree of a project's repository, read with bounded git inside the push folder, with no fetch and nothing written.
- **FR-246**: Each worktree MUST show its branch, last activity, ticket if known, uncommitted files, commits not on a remote, whether it's merged to main, and a verdict of Safe to remove, Holds work, In use, Kept for later or Unknown.
- **FR-247**: Unknown MUST never be reported as safe. A read that times out and a worktree outside the push folder MUST be Unknown, and the latter MUST say it can't be checked.
- **FR-248**: Docket MUST NOT delete or prune a worktree. It MAY offer a copyable command, without `--force`, only for Safe to remove, with a note to check it first.
- **FR-249**: The worktree list MUST be grouped and filterable, handle hundreds of rows, and label worktrees with no run "Not tracked by Docket".
- **FR-250** (owner decision 48): An agent MUST be able to withdraw an unanswered question with a plain reason, if it is the run that asked, that run's recorded coordinator or a coordinator registered for the project. It MUST leave Needs you at once, free the item for a new question, and stay in the item's history marked Withdrawn. It MUST NOT answer for the owner.
- **FR-251**: A split MUST create a new ticket and move the chosen acceptance criteria in one atomic write, and MAY move or copy blockers, shared-part declarations and steps. Every criterion MUST end up on exactly one ticket unless explicitly copied, and the original MUST keep at least one.
- **FR-252**: A split MUST let the caller choose whether the new ticket depends on the original, the original depends on it, or neither, MUST keep the epic, and MUST show "Split from" and "Split into" on both tickets.
- **FR-253**: The lead's claim, runs, reviews and decisions MUST stay on the original. Only the lead, its coordinator or the owner MAY split a claimed ticket, with a version check. A packet built on the old criteria MUST be marked out of date, never changed.
- **FR-254**: Undoing the owner's split MUST restore both tickets exactly.
- **FR-255**: Agents MUST reach both features without a new tool and within the text-only token budget, and the worker and coordinator skills MUST say to prefer a split when a blocker holds only some acceptance criteria. Neither feature may add a gate.
- **FR-259** (owner decision 48, B63): Token use MUST be off by default and turned on by one labelled switch in Settings → Connections, whose note MUST be visible before it is turned on and MUST say that the logs include the owner's conversations with the agents, that Docket doesn't use that content, and what is kept. The switch MUST show its status: off, helper not running, or the last read time.
- **FR-260**: With the switch off, the collector MUST NOT open, list or stat the log files, the server MUST store nothing, and no token use MUST appear anywhere. Turning it off MUST stop reading on the next cycle and take no other action, and the UI MUST say that counts already collected stay until their project is deleted.
- **FR-261**: The collector MUST keep only token counts, model, session ID, time and working folder. Message content MUST NOT reach a record, its state or its log, even from a malformed line.
- **FR-262**: A session whose working folder isn't a known workspace of a Docket project MUST NOT be sent, and the server MUST refuse it.
- **FR-263**: The collector MUST be read-only and incremental by byte offset, tolerate partial last lines, rotation and very long lines, and stay within a limit on bytes, time, records and memory per pass.
- **FR-264**: Codex MUST be counted from per-turn usage, never cumulative totals. Claude Code MUST count each `message.id` once across lines, subagent logs and resumed sessions.
- **FR-265**: New input, cached input, cache writes and output MUST be kept and shown separately. No view MUST show a single total in their place.
- **FR-266**: A turn MUST be linked to a ticket only when it ran in that run's recorded workspace during the run and exactly one ticket matches. Sessions in an owner-registered coordinator folder MUST show as project overhead, everything else as *Not linked to a ticket* per project, and the percentage linked MUST be reported.
- **FR-267**: Tokens MUST be presented as measured and dollars as an API-equivalent estimate, from a dated price table citing its source per model. The UI MUST say a subscription plan may cost less.
- **FR-268**: A model with no sourced price MUST show its tokens and "Cost not available". Docket MUST NOT invent a price.
- **FR-269**: Docket MUST start and work fully with no GitHub access. The GitHub connection MUST be off by default and enabled in service-wide Settings.
- **FR-270**: Docket MUST NOT store or ask for a GitHub token. A host process MUST read through the existing `gh` login and MUST NOT write to GitHub.
- **FR-271**: The host collector MUST run sources under one contract, post idempotent records to a local, owner-guarded, validated and size-capped route that uses the write path, and save a source's state only after a successful post.
- **FR-272**: `claim_lead` MUST suggest a branch and worktree name holding the ticket key. Each project MUST be able to set the naming rule to Off or Warn (default) and set exempt patterns. The rule MUST NOT block anything.
- **FR-273**: A PR MUST be primary on a ticket only when its head branch names exactly that one ticket by exact key or imported Jira key. Keys in a title or body MUST be related only.
- **FR-274**: Mergify's temporary merge-queue PRs MUST NOT be stored or counted.
- **FR-275**: The ticket MUST show its GitHub links, with Related apart and how fresh the data is. Stale data MUST be labeled and never treated as current.
- **FR-276**: Overview's Merged count MUST use synced merges when connected and recorded ones otherwise, MUST say which, and MUST NOT count a PR twice.
- **FR-277**: Settings MUST show the connection's control, its status (helper not running, `gh` not signed in, connected, repositories, last sync, last error) and plain steps to connect.
- **FR-278** (owner decision 50): With All projects selected, the system MUST show each project's real install state (client, where, current or out of date) and ask which project to install into. It MUST NOT say "Not installed" for a project that has an install.
- **FR-279**: A repo install in a separate worktree, as agents reported it on their runs, MUST say it's in that worktree and not merged yet instead of up to date. This MUST NOT add a Git read.
- **FR-280**: Existing user-wide installs MUST stay in the install log, labelled as no longer supported, and MUST NOT count as installed for any project or create drift or Problems.
- **FR-281**: The system MUST offer a generated, reviewable uninstall for any install, in PowerShell and POSIX shell, that removes only that install's files still matching their recorded hash and keeps and lists the rest.
- **FR-282**: From `CLAUDE.md` or `AGENTS.md` the uninstall MUST remove only the block between the Docket markers, and delete the file only if nothing else remains. It MUST NOT change a connection entry unless that install wrote it and it's unchanged.
- **FR-283**: The uninstall MUST NOT follow links or delete recursively, MUST remove a skill folder only when empty, MUST be safe to repeat, and MUST report and record what it did.
- **FR-284**: The owner MUST be able to mark a legacy user-wide install as removed, with an event and Undo, because Docket can't see the home folder.
- **FR-285** (owner decision 52): The system MUST ship a bundled `docket-delivery` skill that is versioned, listed, linted, installed for Claude Code and Codex, checked for drift and uninstalled like the other bundled skills. It MUST NOT add an MCP tool.
- **FR-286**: An install made before the skill shipped MUST show "update available", and MUST NOT raise drift for the file it never wrote.
- **FR-287**: The skill MUST name no pilot, ticket, repo or number from this project and MUST apply to any language, CI provider and host, saying how to adapt when a project lacks something. The skills lint MUST enforce this.
- **FR-288**: The skill MUST state that the project's Workflow notes, approvals and protected-environment rules take precedence, and MUST NOT grant authority to merge, deploy or touch production.
- **FR-289**: `docket-worker` and `docket-coordinator` MUST each point to the skill for work reaching a PR, CI, a merge or a deploy, within the skill size limits.
- **FR-290** (owner decision 48, B68): The host helper MUST read each project's worktrees with host git, read-only: no fetch, no content filters or signature checks, nothing written, no shell, bounded concurrency and per-worktree timeouts.
- **FR-291**: The helper MUST send only paths, branch names, SHAs, counts, booleans and timestamps, and MUST NOT hold, send, store or log a file name or file content.
- **FR-292**: The Worktree view MUST use host facts only while they are fresh, and otherwise fall back to the container's scan. Stale, missing or partial facts MUST read Unknown, never Safe to remove, and a live run MUST still read In use at once.
- **FR-293**: A worktree MUST leave the view only when a newer complete scan doesn't list it. A partial scan MUST remove nothing, and Docket MUST still never delete a worktree.
- **FR-294**: Settings MUST show the helper's worktree status in words, and the unpushed and uncommitted checks MUST use fresh host facts for a worktree the container can't read.
- **FR-295** (owner decision 53): Only the owner MUST be able to pause or resume a project, with a short reason for pausing, and both MUST be recorded in history and offer Undo.
- **FR-296**: Pausing MUST publish an owner-authority, project-scope decision, and resuming MUST withdraw it. Every parked run in the project MUST show as held by it, with no `parked_too_long`, `wait_no_next_step` or `wait_owner_unasked`, and aging MUST restart when it lifts.
- **FR-297**: While paused, `claim_lead` MUST return `project_paused` with the reason and who to ask, including for an In progress item with no lead.
- **FR-298**: While paused, reads, notes, commits, branch reports, `park_run`, `release_lead` and finishing MUST keep working, and a mutating call on a parked run MUST NOT resume it. An open run's context MUST say the project is paused and to park at the next safe point.
- **FR-299**: While paused, `get_digest` MUST show no next work or bottlenecks, with one plain paused line, and `run.resume_ready` MUST NOT be raised. On resume, each ready run MUST get one event.
- **FR-300**: A banner on Overview, Work and the item page MUST say who paused the project, when and why, with Resume, and project pickers MUST mark it Paused in words.
- **FR-301**: A pause MUST add nothing to Needs you, MUST NOT affect another project, and MUST survive a restart.
- **FR-302** (owner decision 55): The system MUST ship a bundled `docket-producer` skill that is versioned, listed, linted, installed for Claude Code and Codex, checked for drift and uninstalled like the other bundled skills. It MUST NOT add an MCP tool.
- **FR-303**: An install made before the skill shipped MUST show "update available", and MUST NOT raise drift for the file it never wrote.
- **FR-304**: The skill MUST state that the project's Workflow notes and its own skills take precedence, MUST grant no authority, MUST work with any orchestrator or none, and MUST name no pilot project. The skills lint MUST enforce the names.
- **FR-305**: The skill MUST teach the producer role and point to `docket-coordinator`, `docket-planner`, `docket-worker` and `docket-delivery` for their mechanics, within the skill size limits. `docket-coordinator` MUST point to it once.
- **FR-306**: The skill MUST teach the owner-approved dependency rules: a hard dependency blocks because the ticket's current acceptance criteria can't be met without it; a soft one doesn't block, and whoever starts the ticket records proceed, adjust, split or upgrade to hard; a blocker holding only some criteria prefers a split.
- **FR-307** (owner decision 54): With a project chosen, Work MUST reach a read-only *Pick next epic* view in one click. It MUST add no MCP tool and no gate, and MUST assign nothing.
- **FR-308**: For each open epic with open tickets, the view MUST show: open tickets whose whole chain of open hard blockers stays inside the epic; Startable tickets, the first few by name; the other epics or "no epic" its chain depends on, with counts; distinct open tickets in other epics that transitively wait on it; tickets in Inbox or Planning; and the live lead or producer holding it, if any.
- **FR-309**: The numbers MUST come from the one blocker evaluator and the one Startable rule, MUST survive dependency cycles, and in a paused project Can start MUST be computed from dependencies and labelled "once resumed".
- **FR-310**: The default order MUST be not being worked, has something to start, fully or mostly self-contained, then most unblocked elsewhere, with sortable columns. The top available epic MUST be marked Best next with a one-line plain reason, and none when no epic qualifies.
- **FR-311**: Epics that would likely park MUST be separated and say why. Each row MUST link to the epic and its critical path, and each Waits on entry to that epic. The view MUST state once that it is based on dependencies recorded in Docket.
- **FR-312**: Epic cards and the epic page MUST show *No outside dependencies* or *Waits on N epics* with the names available, never by colour alone.
- **FR-313** (owner decision 56): Each install MUST include a `docket-update` script for its client that a project runs itself, from any checkout, using the install's layout, marker, connection-file and old-skill rules and the existing trust rules. It MUST NOT store a credential in the repo.
- **FR-314**: `docket-update` MUST NOT overwrite a file edited locally. It MUST list it and keep what Docket last sent for it in the manifest.
- **FR-315**: `docket-update` MUST print what changed, be idempotent, refuse a folder that isn't a git repo, fail clearly when Docket is unreachable, and MUST NOT commit, push, open a PR or touch another worktree.
- **FR-316**: An install without the updater MUST be able to take its first update with no owner step: while it is behind, `get_digest` and `claim_lead` MUST give a compact notice with the exact command, and only the updater and that project's non-secret files MUST be served, behind the Host, Origin and trust guards.
- **FR-317**: For a repo install with an update available, Agent files MUST say the project's coordinator will take it in, with the command to copy, and MUST NOT present push as the way to update. Status MUST reflect the repo's main branch where Docket can read it, and say plainly when it can't.
- **FR-318**: `docket-coordinator` and `docket-producer` MUST teach taking an update as one small change before dispatching, without blocking work if it can't land, and `docket-worker` MUST tell workers to leave it to their coordinator.
- **FR-319** (owner decision 57): An open item with an open blocker MUST be classified once, on the server, as Queued, Blocked or Held, and every view and agent text MUST use that classification. It MUST NOT change the stored status, claiming, the `blocked` and `blocked_by` facts or any migration.
- **FR-320**: Queued MUST mean every open blocker in its chain is being worked, Ready or Queued, and MUST show in a calm, neutral style with "Starts after <the nearest open blocker>" and "and N more".
- **FR-321**: Blocked MUST be shown only when a blocker in the chain has no next step, has an owner decision pending that was never asked, is canceled, is in a loop, or has a lead parked past the stall threshold other than by a held owner decision, and MUST say which in plain words.
- **FR-322**: A ticket held by an owner decision or a paused project MUST keep "Held by your decision" and MUST be neither Queued nor Blocked.
- **FR-323**: Work MUST offer Queued and Blocked as separate filters, and Work, the Map legend, epic cards, Pick next epic, Overview ("Queued N · Blocked M"), the critical path, the item page, the daily brief, `get_digest` and `get_context` MUST agree on the counts and words.
- **FR-324**: Each state MUST carry words and a glyph, never colour alone, use the shared status tokens, stay within the token budgets and add no MCP tool.
- **FR-325** (owner decision 59): Planning MUST use the violet In progress used, and In progress MUST use Done's tokens, told apart from Done by the same stripe pattern Queued uses with Ready (hatched in bars, swatches, column rules and Map edges; dashed on chips). Planning's old orange MUST NOT be used anywhere.
- **FR-326**: Every surface that draws a status MUST take it from the shared status tokens and the one stripe rule, so a change to either changes them all.
- **FR-327**: In progress and Done MUST never be told apart by colour alone: the stripes plus words, with chip text at least 4.5:1 and stripes at least 3:1 in both themes, and striped bar segments at least 8px wide.
- **FR-328** (owner decision 58): An epic MUST start only when every one of its non-archived tickets is at least Ready (Queued, In progress, Review and Done count; canceled tickets don't). Claiming an epic that is Ready or Planning, or moving it to In progress, MUST be refused with `epic_not_ready` while any ticket is in Inbox or Planning, and the error MUST list those tickets and the four ways forward: finish shaping, propose known gaps for the owner's approval, move the ticket to the epic it belongs in, or take it out of the epic.
- **FR-329**: An epic already In progress MUST NOT be blocked: resuming its claim MUST work, and it MUST show "Started with N unshaped tickets" on the epic and in `get_digest`. Claiming an ordinary ticket MUST be unchanged.
- **FR-330**: A ticket MUST be able to carry up to 6 known gaps. Moving a Planning ticket with open known gaps to Ready MUST need the owner's approval, asked through the existing question form or given on the item page, and approval MUST record an owner-authority decision on the ticket listing the gaps and make it Ready. A ticket with no open gaps MUST move to Ready with no owner step.
- **FR-331**: The implementer MUST see Known gaps to shape in `get_context` (never cut) and on the item page, and MUST be able to record how each was settled; approved gaps MUST NOT change past Planning, and moving back to Planning MUST clear the approval.
- **FR-332**: Pick next epic, the epic card and the epic page MUST mark an epic "Not ready to start: N unshaped tickets", with links where links fit, and such an epic MUST never be Best next.
- **FR-333**: `docket-producer` and `docket-planner` MUST teach checking that every ticket is Ready before starting an epic and resolving unshaped ones; `docket-worker` MUST teach reading known gaps and recording how each was settled. The change MUST add no MCP tool and keep the text-only tool list within its budget.
- **FR-334** (owner decision 60): Every map that draws ticket dependencies (the epic Map tab and Work → Map) MUST leave out an arrow when a longer chain of drawn arrows already connects the same two tickets, worked out from the arrows currently drawn, so a broken chain (a middle ticket canceled, removed or outside the view) brings the arrow back on its own. Links MUST NOT be changed or deleted.
- **FR-335**: A hard (`blocks`) link MUST be hidden only by a chain of hard links, and a soft link MAY be hidden by any chain. Arrows with an end in a cycle MUST always be drawn, and the reduction MUST NOT crash on a cycle.
- **FR-336**: The map MUST offer a *Hide implied links* switch, on by default and remembered per browser, described as "Hides an arrow when a chain of other arrows already connects the same two tickets.", with "n hidden" beside it while it hides any.
- **FR-338** (owner decision 63): Every map with zoom controls (the epic Map tab, label pages and Work → Map) MUST offer **Fit width**, which scales the map so every column fits the canvas's width regardless of its height and scrolls the canvas to the top left; the map then scrolls for the rest.
- **FR-339**: Fit width MUST NOT zoom above 100% or below 50% (the smallest zoom step); a map that doesn't fit at 50% MUST stay at 50% and scroll both ways.
- **FR-340**: The Fit width button MUST be named "Fit width" with a tooltip saying what it does, keep `aria-pressed`, and leave the zoom steps, keyboard panning, *Hide implied links* and drag to pan as they were. Scrolling MUST work with the mouse wheel, a trackpad, the keyboard and touch, and a touch MUST NOT also start the map's drag.
- **FR-337**: The ticket's Dependencies tab MUST still list every dependency, and MUST note a link the epic's map hides with "Also implied through GF-2". Blocking rules, epic readiness, Pick next epic, the digest and MCP results MUST NOT change.
- **FR-341** (owner decision 61): Once a run parks, is released or ends, its summary MUST be its parked reason or how it ended, never an earlier in-progress line, wherever a run's line is shown (the item page, cards, Work, Overview, Agents, the digest, `get_item` and `get_context`). A resume MUST clear the park's line.
- **FR-342**: `park_run`, `release_lead` and `finish_run` MUST accept an optional exit report, `complete` or `partial` with each item left (text, why, what would finish it, and optionally the ticket that would), and closing a ticket as Done MUST record a complete exit. A lead finishing without one MUST be warned. No new MCP tool.
- **FR-343**: A partial exit MUST show in `get_digest` as Finished partly, with the ticket, the items and the reasons, on every digest until someone acts on the ticket after it: edits its acceptance criteria or splits it, links it, claims it, asks the owner on it or its epic, adds a note, or the owner closes it.
- **FR-344**: Where the relay can reach the producer (the coordinator of the run's recorded dispatch), it MUST mail the producer a pointer when a run finishes partly, ended or parked, and record it as undelivered otherwise.
- **FR-345**: The owner MUST see "Finished partly: N items left" on the ticket's card while it waits, and on the item page each item with its why and what would finish it, then how it was settled.
- **FR-346**: An agent's `set_status done` MUST be refused while the ticket's latest partial exit has items left and nobody has acted on it, naming the items and the ways forward, except for the run that reported them. Removing the items with a note, or moving them, MUST allow it. The owner MAY always close it.
- **FR-347** (owner decision 64): An epic's finish line MUST be the ticket in the epic that depends on another ticket in the epic and that no other ticket in the epic depends on (bugs and canceled tickets never qualify, and canceled tickets are ignored on either end of a link). With exactly one such ticket it MUST be found from the links; with several or none the epic MUST show "No finish line" until the producer or the owner marks one, and a mark MUST be a non-bug, non-canceled ticket in the epic.
- **FR-348**: While any non-archived bug in the epic is open (not Done or canceled), its finish line MUST NOT move to Review or Done: `set_status done` and `submit_packet` MUST be refused with `bugs_open`, listing the bugs and the ways forward (fix it, move it to another epic, cancel it with a reason), and the owner's approving review MUST leave it In progress. Bugs outside the epic and tickets that aren't the finish line MUST be unaffected, and a bug's own links MUST keep working.
- **FR-349**: Canceling a bug that is in an epic MUST need a reason from agents and the owner, and moving a bug out of its epic MUST say in Activity that it no longer holds that epic's release.
- **FR-350**: The epic Map tab MUST stack the epic's bugs with no drawn link in a Bugs column left of the waves, with their status, no arrows and an open-bug count in its header; a bug in the chain MUST stay in its wave with a bug marker; the finish line MUST say "Waiting on N bugs" while bugs are open. Hide implied links MUST keep working on the arrows that remain.
- **FR-351**: The epic page MUST show the finish line (or "No finish line") with each open bug as a link and let the owner mark or clear it; epic cards and Pick next epic MUST show the open bug count, without changing an epic's fit or Best next.
- **FR-352**: `get_context` on the finish line MUST show the open bugs holding it, never cut, and `get_digest` MUST list the open epics with open bugs and their finish line; `docket-producer` MUST teach triaging each bug to Ready in the epic or out of it, and `docket-worker` MUST teach the finish line's implementer to check the bugs first. The change MUST add no MCP tool and keep the text-only tool list within its budget.
- **FR-353** (owner decision 65): When an agent creates a Story, Task or Bug (`create_item`, or a split), it MUST be able to declare its shared parts or "none" in the same call, and a ticket it leaves without an outcome, an acceptance criterion or that declaration MUST be marked Needs shaping. An Epic and the owner's own tickets MUST NOT be marked on creation.
- **FR-354**: A Needs shaping ticket MUST show it, with what it lacks, on the ticket, on its epic, on the map and in `get_digest` ("Needs shaping: N"), and MUST stop showing once it is shaped or Ready.
- **FR-355**: When the owner's Move to Ready is refused for an undeclared ticket, the refusal MUST list exactly what the ticket lacks and offer *Ask a planner to shape this*, which MUST mark it Needs shaping with the owner's request and note recorded and undoable; declaring "none" MUST stay available to the owner.
- **FR-356**: Needs shaping MUST add no gate: Ready MUST still need only the declaration and approved known gaps, and a planner who shapes the ticket MUST be able to move it to Ready with no owner step.
- **FR-357**: `docket-producer` MUST teach running a planner for every Needs shaping ticket in its epics, `docket-planner` the shaping checklist ending with shared changes declared or "none", and `docket-worker` filing tickets shaped or Needs shaping with what's known.
- **FR-358**: The change MUST add no MCP tool and keep the text-only tool list within its budget.
- **FR-359** (owner decision 62): A ticket that joins an epic (created in it, or moved into it) after work on the epic began (the later of the epic's first move to In progress and its first ticket's) MUST count as added mid-flight, and one still in Inbox as untriaged. Splits, canceled and archived tickets MUST NOT count. New tickets MUST still land in Inbox.
- **FR-360**: `get_digest` MUST list, for epics In progress or in Review, "Added since this epic started: N untriaged" with each untriaged ticket and its type, and leave the section out when there are none. Epic cards, the epic page and the map MUST mark every ticket added mid-flight, in words.
- **FR-361**: Moving an epic to Done MUST be refused while untriaged tickets added mid-flight are in it, with an error that lists them and how to triage each.
- **FR-362**: `docket-producer` MUST teach the triage loop (a read-only reproduction agent for a bug, then Ready in this epic, another epic, or the owner's call when it can't be reproduced; one owner question for a story: add, defer or drop); `docket-worker` MUST teach filing bugs it finds into Inbox with how to reproduce them, without fixing them in its own ticket unless they block its acceptance; `docket-planner` MUST state the rule.
- **FR-363**: A ticket In progress with no open, parked or needs-input run and no activity by an agent or the owner for 3 days MUST be idle, and MUST have exactly one owner problem ("GF-1 is In progress but nobody has worked on it since <date>") offering to move it to Planning, Ready or Inbox, cancel it, or clear its branches, each undoable. Acknowledging the problem and Docket's own events MUST NOT count as activity; an epic MUST never be idle.
- **FR-364**: The radar and a claim's overlap check MUST NOT raise conflicts against an idle ticket's branches or declarations, and open radar findings and undecided overlaps against one MUST clear with the reason "the other ticket is idle" on both tickets. Owner-decided overlaps MUST stay.
- **FR-365**: Acknowledged problems MUST NOT count as open on items and epics: they MUST fold into one quiet line, "You acknowledged N problems", that expands to show them, and the Work filter *Has problems* MUST leave them out. They MUST come back as open only under decision 37's rules.
- **FR-366**: The change MUST add no MCP tool or migration, and keep the text-only tool list within its budget and the digest within `DIGEST_MAX_CHARS`.
- **FR-367** (owner decision 66): Each skill MUST keep a core `SKILL.md` with what every run needs, ending with a References table when it has references; each `references/<topic>.md` MUST start with its "Read when" and "Don't read when" gates, matching the table. A core MUST keep its safety rules.
- **FR-368**: CI MUST fail when a reference lacks its gates, isn't listed, or a listed reference is missing; when a core passes 500 lines or 4,800 tokens (or 3,600 after the split); when a reference passes 300 lines or 3,000 tokens; or when a reference names a tool, field or value that doesn't exist.
- **FR-369**: A reference MUST be an agent file of its own, with versions, edits, proposals and drift, listed with its skill; one the image no longer ships MUST stop being installed, keeping any owner edit.
- **FR-370**: Installs, `docket-update` and push installs MUST write each skill's references next to it with a manifest entry and hash, and MUST remove a reference Docket no longer ships while it is unmodified, keeping an edited one; uninstall MUST remove the empty `references/` folder.
- **FR-371**: `docket-check` MUST report a reference only when it differs, and Docket MUST read one left out of an agent's report as unchanged.
- **FR-372**: Tool descriptions MUST keep what each tool does, its key fields and a pointer to the skill reference with the detail, without dropping validation, and the text-only tool list MUST stay well within its budget.
- **FR-373** (owner decision 67): Items MUST use Epic, Exploration, Design, Implementation, Bug and Release; Design includes documentation, and a spike meant to learn is Exploration while one whose code remains is Implementation.
- **FR-374**: Creating an epic MUST create exactly one Release ticket in the same write; it MUST be part of shaping, and the epic MUST NOT start while its Release is in Inbox or Planning. A Release MUST NOT be removed, moved out or retyped while its epic is open.
- **FR-375**: A Release MUST automatically depend on every other ticket in its epic, including later additions and bugs, without manual links. Moving a ticket out or canceling it with a reason MUST stop it holding that Release.
- **FR-376**: Review or Done on a Release MUST be refused with `release_gates` naming all open tickets, bugs, known gaps, partial exits and incomplete Release checklist work. Completing the Release MUST close its epic in the same write.
- **FR-377**: The epic Map MUST put its Release alone in the last column, with the Bugs column on the left. Type icons and the rollout marker MUST remain legible without colour.
- **FR-378**: Existing open epics MUST convert an obvious release ticket, generate one where none exists, and mark an ambiguous generated Release Needs shaping for a producer decision.
- **FR-379**: Story and Task MUST migrate to Implementation with an inferred mark and their original type retained; tools MUST temporarily accept the aliases and report conversion. Producers MUST see a count of inferred types to correct. Jira imports MUST retain their original type.
- **FR-380**: An Exploration MUST be allowed to work before its epic is Ready, require no shared-changes declaration or PR, and close with findings and a recommendation linked to the tickets that use them. Dependents MUST say what a blocker type means for their wait.
- **FR-381**: An intermediate deploy, cutover or test flag change in a shared environment that other work depends on MUST be its own Implementation ticket marked as a rollout. Two releases to real users MUST be split across two epics.
- **FR-195**: The Needs you badge MUST equal what the owner can act on on the page, from the same source, with no badge at 0.
- **FR-184**: Automatic outcomes MUST be recorded as Docket (`decided_by: docket`), never as the owner, on both tickets with their reason and evidence. The owner MUST be able to overrule them from the ticket with undo, and Needs you MUST show at most one quiet line, "Docket handled N overlaps today", linking to them. Single-writer leases, the required merge checks, owner-recorded decisions and overlaps the owner already decided MUST be unchanged in every mode.

### Key Entities

- **Project**: a bounded area of work, with a key, a name, a blocker rule, and its labels, decisions and documents.
- **Item**: an Epic, Exploration, Design, Implementation, Bug or Release, with its status, priority, outcome, acceptance criteria, dates, effort and archive state; it belongs to a project and optionally to an epic.
- **Link**: a "blocks" link (optionally with its own blocker rule) or a "relates" link between two items.
- **Label**: a named group within a project, with an optional brief, for initiatives that span epics.
- **Checklist**: on each item, three lists: Work steps (the agent's plan, versioned), Agent checks (self-verification with evidence), and Human review items (what the owner verifies).
- **Run**: one agent execution on an item (lead or child), with its client, label, signals, lease and outcome.
- **Subagent log**: a short, attributed record of a subagent's contribution under a work step.
- **Handoff packet and review decision**: one packet per review round, and the owner's decision per item in it.
- **Question and owner note**: messages between agent and owner, each delivered once.
- **Decision record**: a scoped, authoritative (owner) or advisory (agent) decision with its rationale and status.
- **Document**: a named file on an item or project, with immutable versions.
- **Commit and artifact**: reported delivery evidence (commits, PRs, CI runs, deployments, URLs).
- **Event**: the immutable record of every change.
- **Workspace**: where a run's work lives (host, repo, worktree path, branch, base, head and pushed commits, uncommitted flag), with a derived state: in use, parked, at risk, safe to prune or unknown.
- **Brief**: the exact instructions a run was given, stored immutably with the item.
- **Resource**: a long-lived thing a run started (a process, dev server, session, container, temp directory or port), with how to find it, and when it was released and by whom.
- **AgentFile / AgentFileVersion**: a skill or the AGENTS.md block, in a layer (bundled, service, or project), with immutable versions, content hash, author and note.
- **ProjectWorkflow**: a project's Workflow notes, versioned, delivered in `get_context`.
- **Install**: one install of an effective file set: when, client, target (a repo and path; older rows may be user-wide), method (command or push), and the version of every file sent.
- **AgentFileProposal**: an agent's proposed new content for a file or Workflow notes, with its reason, the version it was based on, its state (pending, approved, declined) and who decided.
- **InstructionReport / Drift**: the instruction hashes reported for an installed location (by a scheduled push-folder check or an agent's claim), the differences from what was sent, and the owner's remedy (adopted, restored, kept local).
- **Onboarding**: a project's onboarding session: who started it, when, its state (in progress, ready for review, reviewed), the agent's summary, and the changes it made.
- **WorkStep details**: optional Markdown details and a source on a checklist step; read in the step dialog, or by agents with `get_step`.
- **Shared part**: a table, model, endpoint, file, agent file, Workflow record, MCP tool, budget or governing-document section (plus the legacy `other` kind) that several items may change; has a normalized key, optional path patterns and a single-writer flag. Docket-record identity matching is pending DKT-309. **Shared-change declaration**: an item's list of parts it will change. **Lease**: temporary single-writer hold on a part.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: From connecting, an agent finds, claims and has full working context for the best available item in at most 4 calls, receiving no more than about 3,500 tokens of results in total on the sample data.
- **SC-002**: Re-reading an item's status costs an agent no more than about 300 tokens, and a 25-item search no more than about 1,000, measured on the compact text block, which is all a text-only client's model reads, so for those clients it is met by design (MCP_SPEC §3 Results). Regressions beyond 20% fail the build.
- **SC-003**: Across 100 simultaneous attempts by two agents to claim the same item, exactly one succeeds every time, and no update is lost.
- **SC-004**: When an item's last blocker clears, it appears in agents' ready list on the very next request, with no human or agent action.
- **SC-005**: The owner can tell what needs them, and act on the first item, within 10 seconds of opening the UI, without scrolling, on a 1440×900 screen at sample-data volume.
- **SC-006**: The owner can verify a two-item handoff and record a decision in no more than 4 clicks beyond the verification work itself.
- **SC-007** (revised by owner decision 41): 100% of runs open at a restart stay open with their claim afterwards, and 0% show as finished.
- **SC-008**: Replacing the container loses 0 items, events or documents, and a restored backup matches the original exactly.
- **SC-009**: A new owner goes from a clean machine to a connected agent in 10 minutes or less by following the README.
- **SC-010**: Every owner-facing screen passes automated accessibility checks with no serious or critical issues, in both themes.
- **SC-011**: A Jira dry run of 500 issues completes in under 2 minutes and accounts for 100% of issues as imported, skipped or lossy.
- **SC-012**: In the pilot, agents follow the workflow (claim before work, plan in the checklist, hand off through packets) without reminders in at least 90% of items, and the owner checks Docket instead of Jira for status.
- **SC-013** *(default, not asked)*: At the stated scale, owner views appear in under 1 second, and 95% of agent requests complete in under half a second on the owner's machine.
- **SC-014**: After a simulated crash with at least three in-flight runs (active, parked, at risk), a coordinator can re-dispatch every interrupted run from the restart list alone (no conversation history, no probing), with 100% of briefs recovered unchanged. 100% of declared resources left running are reported as orphaned within 15 minutes.
- **SC-015**: A new owner finds and opens the right Help article from the screen they're on in one click, for every state named in the UI (parked, stale, at risk, safe to prune, and so on).
- **SC-016**: For any installed copy, the owner can tell within one minute which file versions were sent and whether each was edited locally.
- **SC-017**: An instruction file edited outside Docket is surfaced to the owner within 15 minutes for push installs, or by the next agent claim on that project otherwise, in 100% of cases in the drift test suite.
- **SC-018**: Onboarding the fixture repo after a fixture Jira import creates no duplicate items: 100% of Spec Kit tasks that match an imported Jira item enrich it, and the owner can review the whole onboarding from one card.
- **SC-019**: From a fresh install to a connected agent in a repo takes no typed commands beyond starting Docket: open the UI, create or import a project, click *Install*, and approve the client's one-time prompt.
- **SC-020**: After a Jira import, 100% of sub-task descriptions and comments in the fixture are readable in Docket (in step details and the parent's note), and `get_item` standard for an item with 10 detailed steps stays within its token budget.
- **SC-021**: One agent session onboards at least 150 operations through batches, each with its own result and no second connection, and the batch results stay within their budget (30 + 25 tokens per operation).
- **SC-022**: The owner installs every client a repo uses in one *Install*, and can tell each client's install state from Agent files within one glance, with no command typed.
- **SC-024** (owner decision 37): On the Gameflow-like fixture (4 stale epic branches, 2 current ones), the owner sees 0 radar problems while the items have leads, and the radar reports 4 "out of date with main" problems plus only the genuine pair conflicts (6, not 15); from any problem card the owner can tell what's wrong, what fixes it and who acts without opening another screen.
- **SC-023**: In a seeded run of two agents claiming overlapping items unattended, no overlapping work starts without an owner decision, and 100% of seeded branch conflicts are reported by the radar before either branch reaches the merge queue.
- **SC-028** (owner decision 48): On a project whose finished tickets fall while parks rise, the owner can see the divergence on Overview by the second day, and can read the day's brief in about a minute, with no change to the Needs you count.
- **SC-029** (owner decision 48): On the 300-item stress project, the owner can see what holds up a goal and which ticket to move next, by map or by list, and can tell which worktrees are safe to remove, at 1024 px and 1440 × 900 with no axe violations in either theme. No check writes to a repository.
- **SC-030** (owner decision 48, B63): With the source off, the collector makes no file call on the agents' logs. With it on, planted secret text in a fixture log reaches no record, state or log line, and a ticket's tokens match the fixture's per-turn numbers exactly, with repeated lines and cumulative totals counted once.
- **SC-031** (owner decision 50): No action in Docket can create an install outside a project, and an uninstall in a temporary folder removes only unchanged files Docket wrote, leaving surrounding content byte-identical.
- **SC-032** (owner decision 52): A project installed after this change receives `docket-delivery` for its client, an earlier install shows "update available" with no drift, and the skill passes the skills lint, including the check that it names nothing specific to one project.
- **SC-033** (owner decision 48, B68): With the helper running, a worktree outside Docket's container mount gets a real verdict within one helper cycle, and with the helper stopped no such worktree reads Safe to remove once its facts are over 10 minutes old.
- **SC-034** (owner decision 53): While a project is paused, no claim succeeds and no parked run resumes or raises an alert in it. After Resume, each ready run gets exactly one resume event, no alert appears before its normal time has passed since the resume, and another project is unaffected throughout.
- **SC-035** (owner decision 55): A project installed after this change receives `docket-producer` for its client, an earlier install shows "update available" with no drift, and the skill passes the skills lint, including the check that it names nothing specific to one project.
- **SC-036** (owner decision 54): On the 300-item stress project, the owner can open Pick next epic from Work in one click and see one Best next epic with its reason, or a plain statement that none qualifies, with every number matching the recorded dependencies.
- **SC-037** (owner decision 56): In a temporary repo for each client and shell, `docket-update` takes a fresh, current, older and locally edited install correctly, makes no commit and writes no credential, and an install with no updater reaches it from the served one-line command.
- **SC-038** (owner decision 57): On the 300-item stress project, no ticket whose blockers are all moving shows red, every red Blocked ticket says why in words, and the Queued and Blocked counts match across Work, Overview, the brief and the API, with no axe violations in either theme at 1024 px and 1440 × 900.
- **SC-039** (owner decision 59): On the Work board, the Map, Overview's workload bars and chips at 1024 px and 1440 × 900, in both themes, every In progress mark is striped Done green with its words, no surface uses the retired orange, and axe finds no violations.
- **SC-040** (owner decision 58): No epic with an Inbox or Planning ticket can be started by a claim or a status move, while an epic already In progress keeps working and shows its unshaped tickets; a ticket with known gaps reaches Ready only with an owner decision on record, and its implementer sees each gap and records how it was settled; the text-only tool list stays within 11,800 tokens.
- **SC-042** (owner decision 63): On an epic map with 5 waves and 12 tickets in one wave, at 1440 × 900 and 1024 px in both themes, Fit width shows every wave across the canvas at the top, the wheel and arrow keys reach the last ticket of the long wave, a narrow map stays at 100%, a 16-wave map stops at 50% and scrolls sideways, and axe finds no violations.
- **SC-041** (owner decision 60): On an epic map with a chain and a shortcut across it, at 1024 px and 1440 × 900 in both themes, the shortcut arrow isn't drawn while the switch is on and "1 hidden" shows, every arrow is drawn when it's off, the setting survives a reload, the ticket's Dependencies tab still lists the link with "Also implied through …", and axe finds no violations.
- **SC-043** (owner decision 61): In the synthetic version of the real case (merged and deployed, one acceptance item needing another ticket's flag, parked, session ended), the run's line says why it parked and that it finished partly, the producer's next digest lists the item with its reason until it acts, and the owner's card and item page say "Finished partly: 1 item left", in both themes with no axe violations.
- **SC-044** (owner decision 64): With a finish line, an unlinked bug and a bug in the chain in one epic, the finish line can't reach Review or Done until both are fixed, moved out or canceled with a reason, while bugs in other epics never hold it; the Map shows the Bugs column, the chain bug's marker and "Waiting on 2 bugs" with implied links still hidden, at 1024 px and 1440 × 900 in both themes with no axe violations; and the text-only tool list stays within 11,800 tokens.
- **SC-047** (owner decision 66): `docket-worker` and `docket-coordinator` cores are each at most 3,600 tokens with every safety rule kept, the text-only tool list is at most 10,500 tokens, and a project that runs `docket-update` ends with every skill's `SKILL.md` and `references/` folder, a reference Docket stopped shipping removed while unmodified and kept when edited, in bash and PowerShell.
- **SC-048** (owner decision 67): Creating an epic gives it one Release; adding a ticket or bug holds it immediately, and attempting Review or Done names each remaining gate. With all gates settled, completing Release closes the epic. A seeded existing epic converts or generates its Release without duplication on restart; the Map shows it last, and the UI and agent text distinguish Exploration, Design, Implementation, Bug and rollout in both themes at 1440 and 1024 px.
- **SC-045** (owner decision 65): A ticket an agent creates without its shared changes declared never reaches the owner as a dead end: it is Needs shaping in the producer's digest, the owner's refused Move to Ready names what's missing and reaches a planner in one action, a planner takes it to Ready, axe finds no violations in either theme at 1024 px and 1440 × 900, and the text-only tool list stays within 11,800 tokens.
- **SC-046** (owner decision 62): A bug and a story added to a running epic show as untriaged in the producer's digest and are marked on the epic card, the epic page and the map; the epic can't close until both are triaged; a ticket left In progress for 3 days with no run raises one owner problem and no radar conflict; an acknowledged problem reads "You acknowledged 1 problem" on the item, collapsed; and axe finds no violations in either theme at 1024 px and 1440 × 900.
- **SC-027** (owner decision 47): On a question at the contract's longest limits, the owner can read the background, compare the options and pick the recommendation in two actions at 1024 px and 1440 × 900, with no decoding and no axe violations in either theme.
- **SC-026** (owner decision 39): In every Overlap handling mode, with or without an overlap, an item declaring a change to an approved design never starts or closes before the owner approves it, while unrelated items start and finish.
- **SC-025** (owner decision 39): In an unattended multi-agent run, agents keep working on everything that can safely run, and Needs you shows only overlaps that need the owner. Two add-only branches inserting at the same line are a text conflict with a merge order: no owner card, and neither agent stops.

## Assumptions

- One owner, one machine. V1 has no multi-user accounts, and no access from other devices.
- Agents are installed clients (Codex, Claude Code) and the same clients launched as workers by an orchestrator (Orca). Each connects directly; a client-side bridge is needed only if a specific client can't.
- The orchestrator, or the owner, starts agents. Docket only coordinates them (owner decision 18).
- The agents' own workflow files (`AGENTS.md`, `CLAUDE.md`) carry project-specific rules: when to declare human review, whether agents may move work to Ready, which planning documents are expected. Docket stores and shows these choices but doesn't enforce them (owner decision 11).
- "PR merged" is reported by agents in V1. Observing merges and CI directly is out of scope (ROADMAP.md).
- V1 is built and verified with disposable sample data. A pilot project is chosen afterwards, following ROADMAP.md §1.
- Effort is measured in points, and dates in the owner's local time zone.
- **Scale (default, not asked):** up to 20 projects, 5,000 items, 100,000 events and 10 GB of documents on one machine, with up to 10 agents connected at once. Beyond that is out of scope for V1.
- Event and document retention is unlimited, until the owner archives (which hides) or deletes (which removes) a project.
- Out of scope for V1:
  - editing planned dates, effort and blocker links in the UI (agents edit them; the owner edits the text fields, see Clarifications);
  - a restore UI;
  - bulk agent tools;
  - sprints;
  - GitHub or CI integrations;
  - a dispatcher;
  - versioned contracts;
  - a knowledge layer beyond decision records.
