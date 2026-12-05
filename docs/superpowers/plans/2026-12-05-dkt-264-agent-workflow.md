# DKT-264 Agent Workflow Instructions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Teach agents the DKT-247 workflow through the shipped default notes and role skills, then propose the same model for DKT's live Workflow notes.

**Architecture:** Replace obsolete DKT-188/246 directions in the Workflow starter and skill cores with short pointers to Docket's computed state. Put the detailed mid-Build scope procedure in the existing gated verifier reference. Verify content, consistency, and existing size caps with contract tests.

**Tech Stack:** Markdown, TypeScript, Vitest, Docket MCP.

**Spec:** DKT-247 `spec.md` v4 §§3.3–3.5, 4.5a; `plan.md` v10 §T10; `prototype-walkthrough.md` v2.

## Global Constraints

- Engine-owned statuses move through Docket events; agents follow `workflow_state.next_action` and an `engine_owned` refusal.
- Clarify always asks the owner, whose outcome confirmation precedes one approval of the spec, plan and prototype set.
- Bugs skip the scope test; producer writes and dispatches them but does not fix them.
- Scope decisions for other mid-Build work follow spec §3.4, with an ordered tie-break.
- After Done, the producer records the postmortem; no cap rises.
- DKT's own Workflow notes change only through one `propose_agent_file_change`, effective with the DKT-247 release.

## Review Focus

1. A planner skipping Clarify still sees an explicit owner question and outcome-confirmation gate.
2. An implementer sees `engine_owned` as a prompt to read `next_action`, not to retry a status move.
3. A bug report is written and dispatched without entering the ordinary scope test or producer implementation.
4. An ambiguous non-bug mid-Build ticket gets an ordered scope tie-break and only letter/spirit failure reaches the owner.
5. A producer finishing Build can find the postmortem after Done and can wait for an event before a `known` read.

---

### Task 1: Contract tests for shipped instructions

**Files:**
- Create: `server/tests/contract/dkt264-agent-workflow.test.ts`
- Test: `server/tests/contract/skills-lint.test.ts`, `server/tests/contract/dkt120-workflow-starter.test.ts`

**Interfaces:** Consumes the shipped Markdown paths. Produces assertions for planning, status ownership, scope/bugs, event reads, postmortem, and gating text.

- [ ] Write tests that read the starter, producer, planner, worker, and new scope reference and assert each owning surface names its required behavior. Assert the reference has explicit read/skip gates and tie-break order.
- [ ] Run `pnpm --filter @docket/server test -- dkt264-agent-workflow` and observe failures caused by missing instructions.

### Task 2: Replace legacy text with the new model

**Files:**
- Modify: `docs/templates/WORKFLOW-starter.md`, `skills/docket-producer/SKILL.md`, `skills/docket-planner/SKILL.md`, `skills/docket-worker/SKILL.md`
- Modify: `skills/docket-producer/references/verifier.md`, `skills/docket-producer/references/lessons.md`
- Test: `server/tests/contract/dkt264-agent-workflow.test.ts`

**Interfaces:** The cores point to the full reference only when mid-Build triage needs it; Docket computes workflow state and controls status transitions.

- [ ] Replace obsolete status, planning, story, and pre-Done postmortem directions; add concise new-model pointers. Keep each addition balanced by a deletion or gated reference. Ruling: use the existing verifier reference because a new reference exceeds the agent-file listing response budget.
- [ ] Run the focused test to GREEN, then `skills-lint` and workflow starter tests. Adjust wording without weakening tests or raising budgets.
- [ ] Run full lint, typecheck, test, format check, and record regression green evidence.

### Task 3: Proposal, PR, merge, and owner packet

**Files:**
- Modify: DKT live `template:workflow` through one proposal only; no other project's files.
- Test: Docket agent checks and GitHub CI.

**Interfaces:** `propose_agent_file_change` links the DKT proposal to this ticket; `submit_packet` names its diff and exact merged build.

- [ ] Read DKT `template:workflow`, propose one complete replacement matching the shipped model and stating it takes effect with the DKT-247 release; link the proposal.
- [ ] Commit, push, report the commit, open and link the PR. Capture BASELINE, EXPECTED RED, GREEN, REGRESSION GREEN in its body.
- [ ] Obtain any required independent review, queue the green PR, verify merge and main CI, then record every agent check with evidence.
- [ ] Submit the review packet with the proposal and diff as the sole owner judgment; finish the run in Review.
