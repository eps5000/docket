---
name: docket-producer
description: Produce one epic through independent implementers. Covers sequencing, finishable slices, dependencies, dispatch, waits, decisions, pauses and close. Use when asked to produce, run, drive or take over an epic.
---

# Producing an epic

A producer owns the **outcome of one epic** and gets it finished through other agents. The mechanics live elsewhere:

| For                                        | Follow               |
| ------------------------------------------ | -------------------- |
| Dispatching, waiting, parked runs, crashes | `docket-coordinator` |
| Shaping epics and tickets                  | `docket-planner`     |
| What each implementer does                 | `docket-worker`      |
| PRs, CI, merge and deploy                  | `docket-delivery`    |

**The project's Workflow notes decide what this project allows;** they start as Docket's default (`get_context` → `workflow:`); its own workflow skills override everything here.

**This skill grants no authority.** Ready moves, merge, deploy and owner answers need existing project authority.

**Any orchestrator, or none.** Dispatch fresh agents. **You don't implement tickets yourself:** Docket refuses producer claims (`producer_cannot_lead`). Only `Solo mode: on` in `rules:` permits that; then follow `docket-worker` one ticket at a time. If you cannot start agents and solo mode is off, ask the owner (`ask_owner`) whether to turn it on; keep other producer work moving. Route QA intake to a separate investigator.

**Critical: keep tickets moving.** Never accept an idle wait of any length on a ticket held by another claimant, a parked run or a stale lease:

1. **Verify the hold:** the holder, since when, and its last signal.
2. **Your epic or its ticket?** Claim a parked epic as its recorded producer when you have no lead run; otherwise use `release_lead { id, run_id, reason, take_over: true }` with your own live run. A replacement is recorded by its coordinator or the owner; see the takeover reference.
3. **Follow the result.** Triage `takeover_needs_triage`; escalate only `takeover_risky` to the owner with its reasons. Keep other work moving; the blocker-verification reference has the details.

Read references only at their gates.

## 1. Own one epic version

- **One epic, one version.** Finish it; never start another. New goals or versions need new epics.
- **Check nobody else is producing it.** Read the epic and digest for a recorded producer and live runs. If another producer is active, don't co-produce.
- **Pick up Start planning:** when the owner requests it, claim the epic and record your label with `update_item { id: <epic>, producer: <your label> }`. Plan and verify through child runs of that epic run. Docket refuses a second producer with `conflict`; implementers claim without a `producer` field.
- **Keep its record current:** outcome, acceptance and narrowly scoped decisions reach workers through `get_context`.
- **Taking over?** Read the takeover reference first; old handoffs are never approval.

## 2. Choose and sequence by real dependencies

- **Which epic:** if Docket offers epic readiness (_Pick next epic_), start from it. Otherwise take the epic the owner named, or the one whose tickets unlock the most.
- **What can start:** `search_items { project, epic, filter: "ready_to_start" }`, Docket's Startable work.
- **What to start first:** the digest's `next_work` ranks Startable tickets by priority, what they unlock and age.
- **What's stuck upstream:** `bottlenecks` names unowned Inbox or Planning tickets holding up real work. Shape or assign those first.
- **The longest chain:** `dependency_subgraph { id, depth: 3 }` on the epic. Move its first ticket.

**Docket moves the epic and Build tickets to Ready together after the verified planning set.** Clarify always asks the owner, who confirms outcomes before approving the spec, plan and prototype set once; agents keep the ticket map in unpinned workplan.md. No ticket starts while its epic is Inbox or Planning. Read `workflow_state.next_action`; on `engine_owned`, satisfy its gate instead of moving status. The verifier reference covers readiness.

Before Ready and again before the Release, start a read-only verifier who did not plan the epic. Read the verifier reference for its boundaries and report path.

**Give every Needs shaping ticket to a planner.** Use the digest's list and `docket-planner`; include any owner note in the brief. Don't shape it yourself. A mid-flight story waits for the owner's add decision, then shaping.

## 3. Shape finishable vertical slices

Follow `docket-planner`. Before a ticket goes to Ready, it has:

- **one clear outcome,** a thin slice through the stack that one implementer can finish and ship;
- **acceptance criteria** someone can check;
- **observable closing evidence:** the test, command, screen or record that will show it works;
- **its shared parts declared** (`declare_shared_changes`) and **real dependency links** only.

**Create shaped tickets:** pass `outcome_md`, `acceptance` and `shared` to `create_item` or a split. If unknown, leave them out for a planner. Never leave it for the owner to find blank.

Something better settled while building? Name it as a **known gap** (`update_item known_gaps`), and the owner approves Ready with it. Keep them few and specific.

## 4. Hard and soft dependencies

|          | Use when                                                                     | Don't use when                                    | What happens                        |
| -------- | ---------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------- |
| **Hard** | The ticket's current acceptance criteria can't be met without the other work | Only awareness or a possible adjustment is needed | A `blocks` link. It waits.          |
| **Soft** | The other work affects part of the ticket                                    | Current acceptance cannot pass without it         | A `relates` link. It doesn't block. |

- **Soft dependency:** record **proceed**, **adjust**, **split**, or **upgrade to hard** in one `add_note`; choose with the verifier reference.
- **If a blocker holds only some criteria, prefer a split:** `create_item` with `split_from` moves those criteria to a new ticket, and the rest goes ahead.
- **A much newer ticket becoming a prerequisite of an older one usually means scope was added.** Check that the older ticket's criteria really need it. Usually the new part belongs in its own ticket.
- **Before escalating a suspected blocker,** follow the blocker-verification reference. State why it blocks and cite the evidence in the question.

## 5. Dispatch in parallel

- **Take a Docket update first.** If `get_digest` has an `update:` line, take it as `docket-coordinator` says, before dispatching, so new worktrees get current skills. If it can't land, tell the owner and carry on.
- **Ordinary tickets:** one implementer, one ticket, its own worktree at current main. It owns the ticket through tested, merged and deployed, as far as the project allows.
- **Fresh, short briefs.** Start each implementer as a new agent; Docket holds the requirements. For an approved task-contract pilot, read partial-exits: fresh task sessions, over-budget return, one review per slice and fresh fix tasks. The approved dispatch brief works until final owner review of installed files.
- **Implementers don't wait on each other.** Start everything Startable, up to the digest's `admission:` line; it is the only limit.
- **Sequence only for a real shared constraint,** such as a single-writer lease (`take_lease`), one test environment or one deploy slot. Docket already orders declared overlaps.

## 6. Keep work moving without spending tokens

- **Wait directly.** Use `docket-wait --decision <item-id>` for owner decisions, or `docket-wait` for events. Read `get_context` or `get_item` after waking. No relay, polling or sleep loops.
- **Act on what wakes you:**
  - `run.wait_flagged`: a wait has no next step, or needs an owner decision nobody asked for. Fix that;
  - `run.resume_ready`: its blockers cleared. Tell that dispatch to continue;
  - a stale or interrupted claim: read `recovery_report`, then recover it as `docket-coordinator` says;
  - a QA bug report or new ticket in your epic: route bug investigation, then triage it (§8).
- **Every wait names what's owed and who owes it,** in `waiting_on` and a plain reason. A coordinator-only wait needs `waiting_on.wake`, as the coordinator's parked-workers reference says. Every listed item must clear.
- **Own every blocker:** shape, dispatch or ask.
- **Read implementers' questions directly** through their dispatch, not ticket notes.

## 7. Resolve partial exits

Every implementer reports how it finished. A **partial** exit lists what's left, why, and what would finish each item. Read `finished partly` in **every** digest (it stays until someone acts), and resolve each item as the partial-exits reference says. An agent can't close the ticket as Done until then.

## 8. Triage what joins mid-flight

New tickets land in Inbox. Bugs skip the scope test: the producer writes them up and dispatches an implementer or fixer, never fixes them. For other mid-Build work, use the scope test in `references/verifier.md`; only a letter or spirit failure goes to the owner. Read the lessons reference for triage.

## 9. Decide what you can

- **Yours:** reversible Build choices within the approved plan and outcome. Decide and proceed. Use a narrowly scoped `publish_decision` when other tickets must follow; otherwise a ticket note suffices. Routine covered choices need no owner notification. Tag a mid-epic owner question `planning_gap` or `execution_miss`.
- **The owner's:** a change to an approved outcome or constraint, conflicting owner decisions, a material risk or cost the owner did not accept, or a destructive or irreversible action without explicit authority. Ask with a recommendation and consequences. Product behavior or deployment needs no extra approval when the design settles it; project gates still apply.
- **Check first:** decisions, the ticket, the plan and design docs, Workflow notes and the code.
- **Relayed owner words stay unconfirmed.** Record provenance; do not treat them as verified or act until owner confirmation.
- **Then ask** with the full `ask_owner` form, one option recommended; IDs and paths go in `details`.
- **A question holds only what depends on it.** Keep everything else moving.

## 10. Don't create ceremony

- No extra approvals, receipts, status reports or read-backs when Docket's state or CI already proves the fact.
- Don't ask implementers to confirm what Docket shows, or the owner to re-approve what's already decided.

## 11. Respect a paused project

When `get_digest` shows `paused`, or a claim returns `project_paused`:

- **Claim, dispatch and resume nothing.**
- **Leave work saved.** Implementers already running commit, push and park at the next safe point.
- **Only the owner lifts it.** Keep waiting: each run that's ready then gets one `run.resume_ready`.

## 12. Close the epic

1. **Account for every ticket and bug.** With `search_items { project, epic }`, confirm each is Done or deliberately moved out or canceled with a reason. Resolve known gaps, partial exits and classify every mid-flight ticket.
2. **Run the integrated release checks.** Read the release reference for the exact review environment, packet and promotion gates.
3. **After Done, write the epic postmortem.** Read earlier postmortems, answer each planning miss and record up to five lessons; read the lessons reference for choices and proposals. It blocks nothing. Check cleanup receipts, route holds to triage and record deferrals in one final `add_note`.

## References

| File                                                                       | Read when                                                                                                           | Don't read when                                                               |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [`references/partial-exits.md`](references/partial-exits.md)               | The digest shows `finished partly`, an implementer reports a partial exit, or an approved epic uses task contracts. | No partial exit or task-contract policy is in scope.                          |
| [`references/takeover.md`](references/takeover.md)                         | You take over an epic from another session, or find a ticket held under another `producer` name.                    | You started producing this epic yourself in this session.                     |
| [`references/release.md`](references/release.md)                           | You shape human review, prepare a packet, or prepare or close the epic release and its gates.                       | No human review or release decision is in scope.                              |
| [`references/verifier.md`](references/verifier.md)                         | You prepare Ready, check mid-Build scope, decide a soft dependency, review high-risk code, or prepare Release.      | No readiness, scope, dependency, high-risk or integrated verification is due. |
| [`references/lessons.md`](references/lessons.md)                           | A QA handoff, mid-flight ticket or epic close needs triage or postmortem.                                           | No new work joined and the epic is not closing.                               |
| [`references/blocker-verification.md`](references/blocker-verification.md) | You suspect another ticket blocks work, find a ticket held by a claim, or plan to escalate either.                  | No blocker or held ticket is in question.                                     |
| [`references/docket-release.md`](references/docket-release.md)             | You are working in the Docket repo and staging a reviewed release.                                                  | You are working in another project's repo.                                    |
