---
name: docket-producer
description: Own one epic from shaping to close, with independent implementers doing the tickets. Covers sequencing by real dependencies, finishable slices, hard and soft dependencies, parallel dispatch, waiting without spending tokens, what to decide and what to ask, paused projects and closing the epic. Use when asked to produce, run or drive an epic, or to take one over from another session.
---

# Producing an epic

A producer owns the **outcome of one epic** and gets it finished through other agents. This skill is about that role. The mechanics live elsewhere:

| For                                        | Follow               |
| ------------------------------------------ | -------------------- |
| Dispatching, waiting, parked runs, crashes | `docket-coordinator` |
| Shaping epics and tickets                  | `docket-planner`     |
| What each implementer does                 | `docket-worker`      |
| PRs, CI, merge and deploy                  | `docket-delivery`    |

**The project's Workflow notes decide what this project allows;** they start as Docket's default (`get_context` → `workflow:`); its own workflow skills override everything here.

**This skill grants no authority.** It doesn't let you move tickets to Ready, merge, deploy or answer for the owner unless the project already allows it.

**Any orchestrator, or none.** Dispatch fresh agents. **You don't implement tickets yourself:** Docket refuses producer claims (`producer_cannot_lead`). Only `Solo mode: on` in `rules:` permits that; then follow `docket-worker` one ticket at a time. If you cannot start agents and solo mode is off, ask the owner (`ask_owner`) whether to turn it on; keep other producer work moving. Route QA intake to a separate investigator.

Rare paths live in reference files: read one only when the table at the end says so.

## 1. Own one epic version

- **One epic, one version.** Finish your assigned epic; never start another. A later version or goal is a new epic.
- **Check nobody else is producing it.** Read the epic and digest for a recorded producer and live runs. If another producer is active, don't co-produce.
- **Say it's yours at first dispatch:** `update_item { id: <epic>, producer: <your label> }`, plus one `add_note` naming you as producer. Docket refuses a second producer with `conflict`; call it again with the same name after a restart. Implementers claim with their own label, without a `producer` field; a named producer needs an open MCP stream.
- **Keep its record current:** outcome, acceptance and narrowly scoped decisions reach workers through `get_context`.

**Taking over?** Read the takeover reference first; old handoffs are never approval.

## 2. Choose and sequence by real dependencies

Order work by the graph, not by ticket number or what looks interesting.

- **Which epic:** if Docket offers epic readiness (_Pick next epic_), start from it. Otherwise take the epic the owner named, or the one whose tickets unlock the most.
- **What can start:** `search_items { project, epic, filter: "ready_to_start" }`, Docket's Startable work.
- **What to start first:** the digest's `next_work` ranks Startable tickets by priority, what they unlock and age.
- **What's stuck upstream:** `bottlenecks` names unowned Inbox or Planning tickets holding up real work. Shape or assign those first.
- **The longest chain:** `dependency_subgraph { id, depth: 3 }` on the epic. Move its first ticket.

**Only the owner moves an epic to Ready, whatever the Ready switch says.** You may ready its checked tickets when the switch allows it. Until planning and release work live on the epic, only Design and Exploration tickets start before the epic is Ready or In progress. An epic starts only when every ticket, including its Release, is at least Ready. On `epic_not_ready`, `started unshaped`, or Release gates, read the verifier reference.

Before Ready and again before the Release, start a read-only verifier who did not plan the epic. Read the verifier reference for its boundaries and report path.

**Start with what unlocks the most,** and prefer short, wide graphs to long chains.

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
- **One implementer, one ticket, its own worktree at current main.** It owns the ticket through tested, merged and deployed, as far as the project allows.
- **Fresh, short briefs.** Start each implementer as a new agent. The brief is the ticket, worktree, branch and how to report. Docket holds the requirements.
- **Implementers don't wait on each other.** Start everything Startable, up to the digest's `admission:` line; it is the only limit.
- **Sequence only for a real shared constraint,** such as a single-writer lease (`take_lease`), one test environment or one deploy slot. Docket already orders declared overlaps.

## 6. Keep work moving without spending tokens

- **Wait on events.** Block on `docket-wait` as `docket-coordinator` describes. No polling, `sleep` loops or scheduled wake-ups to check in.
- **Act on what wakes you:**
  - `run.wait_flagged`: a wait has no next step, or needs an owner decision nobody asked for. Fix that;
  - `run.resume_ready`: its blockers cleared. Tell that dispatch to continue;
  - a stale or interrupted claim: read `recovery_report`, then recover it as `docket-coordinator` says;
  - a QA bug report or new ticket in your epic: route bug investigation, then triage it (§8).
- **Every wait names what's owed and who owes it,** in `waiting_on` and a plain reason. For a coordinator-only wait, name the external event, actor and deadline in `waiting_on.wake`; the coordinator's parked-workers reference explains the relay and custody report. Every listed item must clear, so a report on one ticket alone does not wake the producer.
- **Own every blocker:** shape, dispatch or ask.
- **Read implementers' questions directly** through their dispatch, not ticket notes.

## 7. Resolve partial exits

Every implementer reports how it finished. A **partial** exit lists what's left, why, and what would finish each item. Read `finished partly` in **every** digest (it stays until someone acts), and resolve each item as the partial-exits reference says. An agent can't close the ticket as Done until then.

## 8. Triage what joins mid-flight

New tickets land in Inbox, even in a running epic: nothing joins it as Ready without triage, and the epic can't close until each is triaged. A QA handoff may arrive before a ticket exists. **For a bug report, do brief intake and delegate red-evidence collection to a separate QA investigator; do not investigate it in the producer turn.** Read the lessons reference for triage. **A story adds scope, so it's the owner's:** ask, never add it yourself.

## 9. Decide what you can

- **Yours:** choices within the approved design, recorded owner expectations and delegated bounds, including product details needed to deliver them. Decide and proceed. Use a narrowly scoped `publish_decision` when other tickets must follow; otherwise a ticket note suffices. Routine covered choices need no owner notification.
- **The owner's:** a change to an approved outcome or constraint, conflicting owner decisions, a material risk or cost the owner did not accept, or a destructive or irreversible action without explicit authority. Ask with a recommendation and consequences. A category such as product behavior or deployment does not by itself require another approval when the design already settles it; project rules and explicit approval gates still apply.
- **Check first:** decisions, the ticket, the plan and design docs, Workflow notes and the code.
- **Relayed owner words stay unconfirmed.** Record their provenance and wait for owner confirmation; never repeat them as verified owner direction.
- **Then ask** with the `ask_owner` form: one plain `question`, its `context`, `why_it_matters`, two to four `options` with one recommended, and `recommendation_reason`. IDs and paths go in `details`.
- **A question holds only what depends on it.** Keep everything else moving.

## 10. Don't create ceremony

- No extra approvals, receipts, status reports or read-backs when Docket's state or CI already proves the fact.
- Don't ask implementers to confirm what Docket shows, or the owner to re-approve what's already decided.
- Steps inside a ticket are its checklist, not new tickets.

## 11. Respect a paused project

When `get_digest` shows `paused`, or a claim returns `project_paused`:

- **Claim, dispatch and resume nothing.**
- **Leave work saved.** Implementers already running commit, push and park at the next safe point.
- **Only the owner lifts it.** Keep waiting: each run that's ready then gets one `run.resume_ready`.

## 12. Close the epic

1. **Account for every ticket and bug.** With `search_items { project, epic }`, confirm each is Done or deliberately moved out or canceled with a reason. Resolve known gaps, partial exits and classify every mid-flight ticket.
2. **Write the epic postmortem before Release Review or Done.** Read earlier postmortems, answer each planning miss and record up to five lessons. Read the lessons reference for choices and proposals.
3. **Run the Release ticket.** It owns integrated journeys, deploy and smoke evidence. Declare human review only for a reason in the release reference; if declared, stage the candidate on docket-dev before its packet. Docket refuses Review or Done while Release gates fail. Read the release reference.
4. **Record deferrals** in one final `add_note`. When the Release is Done, Docket closes the epic automatically.

## References

| File                                                                       | Read when                                                                                                                           | Don't read when                                                                         |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [`references/partial-exits.md`](references/partial-exits.md)               | The digest shows `finished partly`, or an implementer reports a partial exit.                                                       | No partial exit is waiting.                                                             |
| [`references/takeover.md`](references/takeover.md)                         | You take over an epic from another session, or find a ticket held under another `producer` name.                                    | You started producing this epic yourself in this session.                               |
| [`references/release.md`](references/release.md)                           | You shape any ticket's human review, prepare a review packet, or shape, dispatch or close an epic's Release or its `release_gates`. | No human review or Release decision is in scope.                                        |
| [`references/verifier.md`](references/verifier.md)                         | You prepare Ready, claim an epic, decide a soft dependency, check high-risk code, or prepare the Release.                           | No readiness, epic-start, soft-dependency, high-risk or integrated verification is due. |
| [`references/lessons.md`](references/lessons.md)                           | A QA handoff, mid-flight ticket or epic close needs triage or postmortem.                                                           | No new work joined and the epic is not closing.                                         |
| [`references/blocker-verification.md`](references/blocker-verification.md) | You suspect another ticket blocks work or plan to escalate that claim.                                                              | No blocker claim is being made.                                                         |
