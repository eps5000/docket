# DKT-261 Mid-Build Scope Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The dispatched worker implements alone as instructed.

**Goal:** Route tickets added during Build through bug triage or independent scope verification, apply owner scope choices, and count mid-epic owner questions.

**Architecture:** The existing workflow definition remains the only source of status rules. New indexed scope and question facts feed its evaluation; every status mutation runs through `server/src/domain/workflow/transitions.ts`. The existing `add_note` and owner answer routes carry the new inputs and effects.

**Tech Stack:** TypeScript, Zod, SQLite/Drizzle, Vitest, MCP.

**Spec:** DKT-247 `spec.md` v4 §3.4 and §4.7.4; `plan.md` v10 T6; `prototype-walkthrough.md` v2 failures E-H.

## Global Constraints

- Keep `DOCKET_ENGINE_WRITES` empty behavior identical; T6 transitions are in its `build` group.
- Status writes stay in `server/src/domain/workflow/`; no handler status gates.
- Reads are pure, indexed, batched per page and free of event-history walks; include query-count and `EXPLAIN QUERY PLAN` proof.
- Tool and instruction budgets are at cap; offset all additions.
- Undo, import and project deletion preserve every new result and count.
- In-flight items are grandfathered; owner status pins remain authoritative.
- Run lint, typecheck, full tests and format check before PR; record baseline, expected red, green and regression green.

## Review Focus

1. Repeated scope fail creates one question, and undo restores the prior state.
2. Creator and verifier use different labels in the same session, or the same label in different sessions: reject the same label.
3. A release finding Bug enters Ready without a scope result; a non-Bug finding still needs readiness and scope.
4. Owner answer with stale or foreign decision does not move a ticket or approve unrelated document versions.
5. Dense page reads with questions, runs, blockers and PRs have a bounded query count and indexed plans.

---

### Task 1: Scope contract and storage

**Files:** Create `shared/src/workflow/scope.ts`; modify shared exports, `shared/src/mcp/evidence.ts`, `server/src/db/schema.ts`, next migration and journal; test `server/tests/contract/dkt247-scope.test.ts`.

**Interfaces:** `ScopeReason = 'letter' | 'spirit' | 'clarity' | 'pain' | 'liberties'`; `add_note` accepts `scope?: 'pass' | 'fail'`, `scope_reasons?: ScopeReason[]`.

- [ ] Write contract and migration tests for accepted inputs, invalid combinations, exact guidance, undo and project delete; identify old-code failures.
- [ ] Run the targeted tests and record EXPECTED RED.
- [ ] Add schema, migration, structured scope guidance and exports; keep tool-list budgets green by trimming existing copy.
- [ ] Run the targeted tests and record GREEN; commit.

### Task 2: Bug triage and independent scope result

**Files:** Modify `server/src/domain/evidence.ts`, `midflight.ts`, `readiness.ts`, `workflow/facts.ts`, `workflow/transitions.ts`; test `dkt247-scope.test.ts`.

**Interfaces:** Scope result is stored on the named ticket at its current version and evaluated through `scope_passed`/`scope_failed`; `applyTransitions` owns triage and Ready moves in build mode.

- [ ] Write failing tests for flag-empty parity, Bug and finding Bug to Ready, non-Bug to `scope_check`, independent pass to Ready, Design/Exploration and release finding dual readiness, and `same_actor`.
- [ ] Run targeted tests; record EXPECTED RED.
- [ ] Implement validation, result write and build-group transitions; update only definition/facts for rules.
- [ ] Run targeted tests; record GREEN; commit.

### Task 3: Owner scope decision and answer effects

**Files:** Modify `server/src/domain/messages.ts`, `question-form.ts`, `workflow/planning-approval.ts`, `workflow/facts.ts`, `workflow/transitions.ts`, `needs-you-routing.ts`; test `dkt247-scope.test.ts`.

**Interfaces:** One `scope_decision` question belongs to the epic and identifies its ticket; owner-only answer handles `add`, `defer`, `drop` atomically; add creates an owner decision that next citing spec/plan versions can use.

- [ ] Write failing tests for one Needs You question after letter/spirit fail, Build continuing, all three owner choices, owner-only answer, idempotency, stale choice and undo.
- [ ] Run targeted tests; record EXPECTED RED.
- [ ] Add question form and answer handling; put item status effects in workflow transitions and preserve decision/document provenance.
- [ ] Run targeted tests; record GREEN; commit.

### Task 4: Mid-epic cause and postmortem

**Files:** Modify `server/src/domain/messages.ts`, `postmortem.ts`, shared postmortem types, schema/migration as needed; test `dkt247-scope.test.ts`.

**Interfaces:** `mid_epic_cause` is `planning_gap` or `execution_miss`, defaults to `planning_gap` for questions on an In progress epic, and appears in postmortem counts.

- [ ] Write failing tests for both causes, default, non-Build parity, undo/import/delete and current postmortem counts.
- [ ] Run targeted tests; record EXPECTED RED.
- [ ] Persist cause at question creation and count current rows without a read-time event walk.
- [ ] Run targeted tests; record GREEN; commit.

### Task 5: Bounded reads and delivery

**Files:** Modify read paths only as needed, `dkt247-scope.test.ts`, governing docs and PR body.

- [ ] Write a realistic page fixture with runs, questions, blockers and PRs; assert bounded query count, indexed `EXPLAIN QUERY PLAN`, pure reads and STR-300 timing near baseline.
- [ ] Run targeted tests; record EXPECTED RED for any missing guard, then GREEN after repair.
- [ ] Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format:check`, and affected e2e on a disposable free port; record REGRESSION GREEN and commit.
- [ ] Push, report commits, open and link PR; get independent migration review before queueing; queue through Mergify and verify merge/main CI, then close DKT-261 with evidence and hand off DKT-263.
