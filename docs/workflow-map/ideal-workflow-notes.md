# The ideal workflow: walkthrough notes

Agreed with the owner, step by step, 2026-12-31 to 2027-01-01. These notes are the source for version 2 of the workflow map. Nothing here is built or ticketed by this file. "(proposed)" marks a detail the agent added and the owner accepted as part of a stage.

## Rules that apply everywhere

- **Packet rule.** Anything that needs the owner is a human review item on that ticket or epic, with a packet, and shows in Needs You. The packet says why, where to go, the exact steps, what to expect and what happens next. Docket refuses a request without one. Related: DKT-929, DKT-919, DKT-907.
- The owner reviews finished work once per epic, and only when it gives users something new to see or do. Backend-only epics get a short summary.
- No problem quietly disappears. If no agent fixes it, it reaches the owner.
- Overview = what needs me now. Work = what is happening. Roadmap = what to get ready next.

## Roles

| Role | Looks after |
| --- | --- |
| Coordinator | The whole project: when epics start, overlaps, free agents, matching loose tickets to features |
| Feature owner (new) | One feature across its phases: assessment, feature page, slices. Wakes when needed; never acts as a producer |
| Producer | One epic, from Start Planning to release. Also a temporary one per upkeep batch |
| QA agent (new) | The QA plan, and rulings on disputed tests |
| Test agent (new) | Writes tests from approved test cases; never builds the feature |
| Implementer | One ticket, through to done |
| Verifier | Independent checks |

## A. Start a project

Pick a source, point to the folder, Docket reads it and prefills (name, repo, main branch), lists the rules found, owner answers project rules, agents connected and files installed, setup tested. Nothing else starts until this is done. Then Docket studies the code, writes a playbook, proves it by running it, and gives a short summary. Existing projects also get a proposed feature list.

Branches: no Git; not on GitHub; has its own rules; already a Docket project; stopped halfway; idea only; on GitHub but not local; nothing to study; will not start ("Ready, with problems"); needs something only the owner has; code and docs disagree.

Playbook facts are updated by agents once proved. Rules change only through the owner.

**Knowledge base** (DKT-222, larger): queryable and connected, built from code, tickets and decisions. Layers: true now, changing now, planned, hoped for. Every answer has a source. **Borders between epics** are settled during planning; whoever lands first builds the shared foundation, only as far as the second has agreed it needs.

## B. Ideas to features

- **Pile:** sort everything once into features, additions, small tickets and unclear; owner corrects; each feature becomes a stub with the original words kept.
- **One feature:** its own chat. Assess (borrowed from Spec Kit's `assess`): capture, optional research, define, shape, decide. States: Stub, Being assessed, Brief ready, Dropped with reason.
- **Brief:** problem, who has it, outcomes, requirements, out of scope, open questions. Next phase in detail, later phases light.
- **New idea mid-assessment:** add now, later phase, or its own feature; decided in the assessment.
- **Deliverable:** one approved version of the feature page (brief, phases, next phase cut into value slices, what changed). Approval creates or updates epics for the next phase only, with a real link to feature and phase.
- **Effect of a new version:** not started = updated; in planning = producer adjusts; being built = owner chooses; finished = new epic.
- **Phase plan**, once per phase (skipped for a one-epic phase): journey, epics, order, borders, shared decisions. Every phase requirement belongs to an epic and every epic requirement to a ticket.
- **One prototype per feature.** The phase prototypes the whole journey lightly (main screens, movement, shared parts) from the real product, and the owner approves that vision before the split. Skipped when nothing is on screen or one epic is enough. Each epic adds only its slice; the owner reviews only what is new or changed, or nothing if the vision already covers it. Each screen has one owning epic. Shared parts change once, for everyone, through the feature owner; the owner decides only if it changes something approved. Every addition runs all approved journeys again, one change at a time. It is matched to the real product after an epic goes live.
- **Slice size:** one result, triable alone. Scored 1, 2, 3, 5, 8, 13: 1-5 good, 8 needs a reason, 13+ must split; unknowns get a short investigation. Aim for 8-12 tickets; over 15 at planning goes back; grown by half triggers a look. Scores are compared with actuals.
- **Feature owner's two checks:** each epic's plan against the brief; the original problem when a phase ships.
- **Roadmap** lists feature phases in landing order. Docket says when the next epic's planning is due, and moves it to Overview only when waiting would leave agents idle. The owner starts planning.

Evidence (live DB, 2026-12-31): DKT-278 grew 18 to 63, DKT-307 14 to 39, DKT-306 29 to 41. 16 finished epics starting at 20 tickets or fewer grew about 44% overall.

## C. Plan an epic

1. **Start Planning** opens a chat. The agent reads, then clarifies for as many rounds as needed.
2. **Spec.** Owner approves.
3. **Prototype** if there is anything on screen; checked against every requirement first; close to real behaviour; says what it fakes. Learning goes back into the spec. Owner approves; it is locked as the agreed result.
4. **Technical plan and QA plan**, by different agents. The plan gives each main piece's responsibility, names, inputs, outputs, errors and connections. Browser tests are written now and run against the prototype.
5. **Analyze** checks that everything agrees. Owner approves both plans.
6. **Tickets**, independently checked for coverage. The epic moves to Ready on its own; the owner can hold it. A change to anything approved comes back.

**QA plan:** coverage matrix from requirement and acceptance criterion to test case; readable cases (numbered preconditions, step, expected result), exportable as CSV; risks, tools, data and anything that needs the owner. Related: DKT-911, DKT-912.

**Exploration:** if the answer could change the plan, explore before approval; if only building can tell, record a risk and make it the first ticket. The prototype step is the design work.

## D. Tests first

- Browser tests: written during planning, pass on the prototype, fail on the current app.
- Unit and integration tests: written ticket by ticket by the test agent from the technical plan. Small inner helpers are tested by the implementer, still before the code.
- A ticket cannot move to building until its tests exist, are checked and have failed for the right reason. Then they are locked.
- **Changing a locked test is a proposal.** Test does not match its case, or only names changed: QA agent approves. Expected result changes: owner, with a packet.

## E. Build and merge

Claim (Docket creates branch and PR), tests first, build, independent check, merge, proof on dev, done.

**Continuous delivery, no release or epic branches.** Quick checks (target 5 minutes), straight to main, unfinished epics switched off. Main goes to dev and the full suite runs there; merges during a run share the next one. Only a version that passed everything can be released. Database changes must work with old and new code. Removing the switch is the epic's last ticket.

Evidence: 21 min PR tests plus 22 min queue per ticket (medians). 71 of 355 PRs merged since 2026-12-10 entered the queue more than once.

**Failure loop:** full run on dev, failure, group by cause, investigate (rerun on this and the last good version), ticket, fix test first, merge, full run. Exits: passes on dev; change undone; two failed fixes go to the producer; still stuck goes to the owner. Real bug = urgent ticket; unreliable test = test ticket; setup or outage = rerun. An unreliable test is set aside with one day to fix, and epics that rely on it cannot be released.

Today: two failures of one job in 60 minutes show the coordinator a Problem (DKT-164); nothing investigates or files a ticket. Of 14 failed queue runs, 8 came down to two tests (dkt588-usage-slots, dkt593-notices:178), 1 matches DKT-880, 5 are unexamined.

**Before switching:** fix unreliable tests; on a trial epic, add bugs on purpose to a throwaway copy and count what the tests catch. Every missed bug gets a test case and a note on why.

## F. Loose tickets and upkeep

The coordinator matches each ticket: joins an epic, goes to a feature owner as an idea, goes on a feature's Upkeep list, or closes with a reason. Urgent at once, the rest within a day. What fits no feature goes to a permanent Project health feature.

**Upkeep batch:** a small temporary epic (score 5 or less) with a temporary producer and a short batch plan. Starts on an urgent ticket, when the owner clicks Start, at 5 tickets, or when the oldest is 7 days old; overdue upkeep takes the next free spot. Docket's code checks daily. A stuck ticket returns to the list; after two failures the feature owner looks.

## G. Review, release, after

Epic switched on in dev, all test cases run together, packet if users get something new, owner gives feedback in one go, accepts, goes live. Live straight away by default, per project; Docket keeps the button. Docket watches after release and switches the epic off if something serious breaks. Then cleanup, lessons, producer stands down.

Feedback: small bug = accept, goes to Upkeep; must fix = fixed and only that part rechecked; changed mind = later slice unless the owner says now; discuss = epic chat; no answer = waits, others continue.

## To ticket once the owner has seen the whole picture

Guided project setup and playbook; features, assessment and the feature owner; roadmap of phases; knowledge base (update DKT-222); packet rule; planning with separate approvals (check DKT-439); QA plan, matrix and QA role (extend DKT-911, DKT-912); tests first and locked tests; continuous delivery and switches; failure loop; loose ticket matching and upkeep batches; go-live setting and watching after release.
