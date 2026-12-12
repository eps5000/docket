# Docket (formerly Task Lite) Constitution

## Mission

Docket is the local, private work record that one owner and their AI agents work through: what work exists, what is eligible to start, who holds it, which decisions apply and what the owner must verify, enforced by the server so the owner can supervise many agents without wading.

Use the mission as the guiding star for product and feature decisions. `docs/BUILD_SPEC.md` §1 and `ROADMAP.md` own product scope; Docket's epics own current goals and release scope.

## Core Principles

Principles I-VIII are Docket's product principles.

### I. Coordinator, Not Dispatcher
Docket is the enforced source of truth that agents work through. Its host runner is a separate tool.
- The service MUST NOT call model APIs or run agent processes. Docket's host runner MAY run turns of the owner's chats (as before), and MAY start, wake, message and stop worker agents that Docket's dispatcher assigns, on machines the user has added, within the caps and budgets the user sets. The dispatcher is deterministic server code over Docket's own records. Every worker MUST be recorded with its dispatch reason, machine, agent tool, model and cost (when reported), and every start, stop and release MUST be an event.
- It MUST answer, authoritatively and at any moment: what work exists, what is eligible to start,
  who holds it, what it depends on, which decisions apply, and what the owner must verify.
- Features that would make the service start or steer agents need a constitution amendment.

Rationale: execution belongs to tools built for it. Coordination is valuable only if it is correct
and always available.

### II. The Server Enforces the Rules
Agents MUST NOT be trusted to remember workflow rules. The server enforces them on every call.
- Status transitions, blocking (including each link's `satisfied_when`), cycle rejection, lead
  claims and leases, the human-review gate on Done, owner-only actions, and the authority of owner
  decisions MUST be checked in the domain layer, inside the mutation's transaction.
- There is exactly one write path. MCP tools and UI API handlers MUST be thin adapters over the same
  domain services, so agents and the owner always see the same state (O04).
- Every mutation MUST be versioned, retry-safe (idempotency keys), and recorded as an append-only
  event with actor, time and old/new values (O03, A07).

Rationale: a rule that depends on an agent remembering it will eventually be broken by one.

### III. Provenance Is Never Blurred
Every statement shown to the owner or an agent MUST say who asserted it and how we know.
- Only an attributed owner decision records human approval. CI, merges, agent claims, observed child
  runs and relayed reports MUST be stored and displayed as distinct evidence, and MUST NOT look like
  approval (H06).
- Unknown is not done. A run with no recent signal is stale or interrupted, never finished. A deferred
  check is "not verified", never approved.
- Agent-reported facts that the service cannot observe (for example "PR merged" in V1) MUST be labelled
  as reported.

Rationale: the owner's trust in what they see is the product.

### IV. Agent-First, Token-Lean Contract
Agents are the primary users. The MCP contract is product surface, not plumbing.
- Tool descriptions and server instructions are product copy. They MUST match MCP_SPEC.md verbatim,
  enforced by a snapshot test.
- Reads MUST be bounded: pagination, `view`, `fields`, and budgeted context bundles. Writes MUST patch
  ("what you don't restate, you don't change").
- Every result MUST include a complete compact text rendering. Token budgets in the contract tests
  MUST hold, and a regression fails CI.
- Errors MUST be structured, with a code and a one-sentence next step.

Rationale: every token and every extra call an agent spends costs the owner time and money.

### V. Owner Attention Is Scarce
The UI exists so the owner can supervise without wading.
- Only things that need the owner may raise a red badge or appear in Needs you.
- One job per view. Prefer a count, a dot or a chip over explanatory text. No explanatory subtitles.
- Owner mutations MUST be undoable, or confirmed with focus on Cancel when they are destructive.
- The UI MUST meet WCAG 2.1 AA in light and dark themes, and state MUST never be shown by colour
  alone.

Rationale: a supervision UI that needs supervising has failed.

### VI. Local, Private and Safe by Default
- Published on `127.0.0.1` only, with Host and Origin allowlists (O02), so nothing off the machine and
  no website can reach it.
- **Local trust by default** (owner decision 32): processes on the owner's machine are trusted. There is
  no owner unlock and no agent token, and every owner action records what made it (browser or script),
  so tampering is visible. **Protected mode** (an opt-in setting) restores the owner session and the agent
  bearer token for anyone who wants a hard boundary between agents and owner actions.
- Secrets MUST NOT be stored in task content, events or logs, and writes containing secret-like text
  MUST be rejected.
- Data MUST survive container replacement. Deleting a project MUST remove its records and documents
  together. Backups MUST be restorable (O01, O03, O10).

Rationale: the tracker holds the owner's working context, and it runs where the owner's code runs.

### VII. Tested Against the Contract
- Every domain rule MUST have unit tests. Every MCP tool MUST have contract tests (happy path, each
  error code, idempotency, concurrency).
- The owner-facing scenarios MUST have end-to-end tests.
- Accessibility MUST be checked with axe on every screen.
- Tests for a rule or tool SHOULD be written before or with its implementation, and a milestone is
  not done until its tests pass in CI.

Rationale: agents will build and change this code. The tests are how we know they didn't break the
contract.

### VIII. Scope Discipline
- V1 scope is defined in BUILD_SPEC.md §1. Anything else goes to ROADMAP.md, with the trigger
  evidence that would justify it.
- New dependencies (libraries, services, formats) MUST be justified by a measured need. TERSL, for
  example, stays a reference until an experiment shows clear gains.
- Prefer one container, one process and one database until a measured limit says otherwise.

Rationale: the fastest way to never ship is to build the control plane before the tracker works.

## Delivery Principles

Principles IX-XXV are the delivery principles of Docket starter constitution 1.1.0, kept in the starter's wording so later starter versions apply cleanly. Starter numbering: IX-XI are starter I-III, XII-XVI are starter V-IX, XVII is starter X, and XVIII-XXV are starter XII-XIX. Starter IV and XI are left out (see the 2.0.0 entry under Governance).

### IX. One Reviewable Outcome at a Time

Each epic MUST state a bounded user outcome and its acceptance checks. Split a broad goal into separately valuable epics when one would gather unrelated outcomes or decisions. An epic is delivered as Docket tickets, each a thin vertical slice owned end to end by one implementer and closing named acceptance criteria in its own pull request. Every merge MUST leave the main branch deployable; incomplete user-visible behavior stays hidden or switched off. Docket MUST show which tickets are ready, blocked, merged and awaiting an owner decision. Steps inside a ticket are its checklist, not tickets. A small change MAY be a single short PR when its outcome and checks are clear from the PR.

### X. Validate Uncertain Experiences Before Implementation

For a new or uncertain interaction, the epic MUST name the user task, the risky assumption and the intended outcome. Sketch or prototype when that answers a material question; observe representative use when feasible and record the finding before calling the flow validated. When representative users are unavailable, an owner walkthrough MAY pick a provisional flow, with the unvalidated assumption and its later review trigger kept visible. Include empty, failure and recovery states. A consequential choice that is costly to reverse needs an explicit owner decision before dependent work starts.

### XI. One Owner for Each Decision

Every fact and decision has one home. Docket owns work status, priority, dependencies, owner decisions, checklists and review packets. The repository owns code, standards and shared architecture records. GitHub (or the project's code host) owns diffs, checks and deployment evidence. Each epic owns its outcome, decisions and ticket order; each PR owns only its own change and evidence. Do not keep a second live task list or merge a temporary plan file. A merged PR or closed ticket MAY remain as history without upkeep.

### XII. Test Behavior, Not Implementation

Every behavior change MUST have focused verification of its acceptance criteria, including failure paths that carry material risk. Add automated checks at the lowest boundary that can prove the behavior. A small low-risk change MAY rely on existing checks plus a focused observation, stated in the PR. A bug fix MUST include a regression check when the failure reproduces reliably. Tests MUST assert observable behavior and MUST NOT be weakened, bypassed or rewritten merely to make an implementation pass.

### XIII. Write Clear, Safe Code

Code MUST use descriptive names, explicit contracts at boundaries and error handling that gives callers a defined result. Changes MUST pass the repository's formatting and static checks and MUST NOT suppress a warning or failure without a recorded reason. A reviewer MUST be able to trace the main path and the relevant failure paths through a few clearly responsible components.

### XIV. Keep Changes Maintainable

Each module MUST have a clear responsibility and a deliberate interface. When a slice exposes duplication or a confusing boundary in code it touches, simplify it or record a bounded follow-up with a reason. New abstractions and dependencies MUST serve a current requirement and state their tradeoff. Update affected contracts and documentation in the same change. Keep reusable scripts, fixtures and tools in the repository with usage instructions.

### XV. Bring the Pain Forward

When a defect or design problem is found, the change MUST identify its responsible cause and fix that cause durably rather than patch around symptoms. If a complete fix does not fit, record the remaining risk, its owner and a bounded next step in Docket before acceptance. Invest in the contract, migration or regression check now when deferring it would make later repair substantially harder, without expanding the change into unrelated work.

### XVI. Maximize Liberties

Designs MUST identify choices that are costly to reverse, especially data contracts, public interfaces and dependencies between features. When several approaches meet the current need, prefer the one that keeps plausible future options open without adding speculative machinery. If a design closes a likely option, record the reason, the tradeoff and the migration path.

### XVII. Tests Must Prove Themselves

A new or changed test MUST be shown to fail for the intended reason before it is accepted. Follow and record BASELINE (relevant checks before the change), EXPECTED RED (the check fails against the old behavior or a controlled fault), GREEN (it passes after the fix) and REGRESSION GREEN (the relevant suite still passes). A failure caused by setup, an unrelated defect or a wrong assertion is not valid RED evidence.

### XVIII. Tests Must Be Deterministic and Independent

Tests MUST NOT depend on execution order, state left by other tests, fixed delays or uncontrolled assumptions. Synchronize on observable conditions. Failure output SHOULD distinguish product, test, environment and performance causes. Flaky tests are defects; retries MUST NOT hide instability.

### XIX. Tests Are Constraints, Not Obstacles

Investigate a failing test through Observe, Reproduce, Isolate, Hypothesize and Verify. Do not delete coverage, weaken assertions, raise timeouts, add retries or change unrelated behavior without evidence. Fix the smallest responsible cause durably. File unrelated problems found along the way as their own tickets instead of fixing them opportunistically.

### XX. Automate Repeatable Work Deterministically

When work is likely to recur, agents MUST look for an existing deterministic tool and try to create or extend one if none fits, with explicit inputs, checkable outputs and defined failure behavior. Verify a new tool with a representative run and keep it in the repository. If a tool is not feasible, record why.

### XXI. Carry Authorized Work Through Completion

When the owner authorizes a bounded outcome, agents MUST ask material questions early, record the durable answers in Docket, and continue through implementation, verification, review and delivery without a second document-approval round. Resolve routine choices from owner decisions, existing evidence, architecture and standards. A progress report is not a stopping point while authorized work remains. Ask only when a material gap, an irreversible decision or required human review blocks dependent work, and finish independent work while waiting. For external services, try a purpose-built integration first, then an authorized API or CLI, before driving a user interface; retry plausible transient failures within a bounded limit before declaring access unavailable. Never bypass access controls or handle a user's credentials.

### XXII. Match Evidence Gates to Readiness

Each epic MUST state the evidence it can achieve now: functional behavior, integrated behavior in a shared environment, or external validation and release. A later-stage study MAY stay open and linked. Do not turn a broad research target into a prerequisite for unrelated work; a study needs a named question, participant source, decision owner and trigger before it can be required. Unperformed outcomes remain unvalidated, never passed by walkthrough, automation or silence.

### XXIII. Separate Asking, Building and Checking

Whoever adds scope does not approve it alone, and whoever builds does not certify their own readiness. The owner owns scope; a producer coordinates an epic and does not implement its tickets; an implementer owns one ticket; a read-only verifier checks work it did not write and reports to the person accountable for it. Rules that must never break are enforced by Docket, not left to memory.

### XXIV. Measure Before Adding Process

Add a rule, review round or receipt only when measured delivery shows the need: verified completions per day, claim-to-Done time, wait time and tokens per completion. Scale evidence and review to the stakes. Ceremony that repeats what Docket or CI already shows slows delivery and MUST NOT be added.

### XXV. Deterministic Tools Before Agent Instructions

When a flow or check needs no judgment, build it as deterministic, idempotent code or a tool that uses data Docket or the repository already has, and whose result says what to do next. Agent files MUST carry only a short pointer to call it; condition tables live in the specs and code, not in skills. Use agents only for real judgment. Every added direction makes agent files longer and mistakes more likely, while code gives the same answer every time.

## Technology and Operational Constraints

- **Stack** (owner decision 14): Node 22 LTS with TypeScript (strict), a pnpm workspace with
  `server/`, `web/` and `shared/`. Hono, and the official `@modelcontextprotocol/sdk` over
  Streamable HTTP. SQLite via better-sqlite3 and Drizzle (WAL, FTS5). React 19 with Vite, React
  Router and TanStack Query. zod schemas shared by MCP, the API and the UI.
- **Deployment:** one Docker container (`node:22-bookworm-slim`, non-root), one named volume at
  `/data`, one port (7420) serving `/mcp`, `/api` and the UI, published only on `127.0.0.1`.
- **Identity** (owner decision 16): one agent bearer token, with client identity from the MCP
  `clientInfo` plus an optional `agent_label`, and an owner key and browser session for owner
  actions.
- **CI** (T20): GitHub Actions on hosted `ubuntu-latest` runners, with a single `ci.yml`.
- **Authoritative design documents,** in order of precedence:
  1. `docs/BUILD_SPEC.md` (rules);
  2. `docs/MCP_SPEC.md` (agent contract);
  3. `docs/UI_SPEC.md` (screens);
  4. the V1 artifacts in `specs/`, as history for V1 requirements only.

  `design/prototype.html` is the visual reference. The requirements of record are
  `specs/001-task-lite-v1/spec.md`. `docs/REQUIREMENTS_DRAFT.md` keeps the history of owner
  decisions.

## Delivery and Review Gates

Follow the project's Workflow notes: frame a bounded outcome, ask material questions, settle shared changes and ticket order on the epic, then deliver ready tickets in parallel as PRs through the project's merge path. Review changes to data ownership, authorization, deployment and migrations with an independent verifier. A ticket is complete only when its checks pass and any required human review has a recorded owner result. A Release keeps its owner accept-or-defer decision. Production release needs its own verified environment, secrets, backup and rollback plan.

Before asking the owner to review, put a review packet on the owning Docket ticket: scope, steps and expected results, direct links the owner can open, known limits, the decision requested and what it blocks. Never link a local-only file. Agent-run evidence MUST NOT be presented as human review. An unperformed human review stays visibly pending; it is not deferred, waived or passed without an explicit owner decision. A waiver is not a passed check.

- **Contracts first.** Shared contracts are changed before the slices that use them:
  - MCP tool schemas, descriptions and renderers;
  - API route schemas;
  - the database schema;
  - enums and events;
  - domain service signatures;
  - the typed client;
  - the UI kit and screen shells.

  Each shared contract file belongs to the one ticket that owns it in its epic's plan (the
  epic's shared-changes ticket, merged before the slices). A slice MUST NOT change a shared
  contract file it doesn't own. A needed change ships first as its own small "contract:" PR, or
  through the owning ticket, and updates the governing document, the shared code and the snapshot
  tests.
- A PR that changes a rule, a tool contract or a screen MUST update the governing document
  (BUILD_SPEC, MCP_SPEC or UI_SPEC) in the same PR. A PR that changes a decision MUST add one
  ticket-keyed file under `docs/decisions/`, following its README. BUILD_SPEC §14 links the
  historical table and the decision-file directory; do not append a row there.
- MCP description strings live in `shared/mcp-copy.ts`, and they change only together with
  MCP_SPEC.md.
- **Before a feature is called done,** its acceptance criteria pass with evidence on its Docket
  ticket (for the V1 features, the acceptance scenarios in `specs/001-task-lite-v1/spec.md`).
- **Before the pilot:** the checklist in ROADMAP.md §1 is complete.

## Governance

This constitution supersedes other practices in this repository. Where a design document conflicts
with a principle, the principle wins until the document is fixed or the constitution is amended.
The Workflow notes apply it day to day and must not contradict it. The owner's current
instructions and recorded owner decisions govern any conflict; resolve drift before dependent work
continues.

- **Amendments** are proposed by any agent or person as a PR that edits this file. It states the
  change, the reason and the version bump, and updates any conflicting Workflow notes, design
  documents and templates in the same PR. Only the owner approves them; changes to Principle I or
  VI need explicit owner approval in the PR. An owner instruction relayed by an agent is recorded
  as a decision before it is applied.
- **Versioning:** semantic versioning.
  - MAJOR: removing or redefining a principle or governing rule.
  - MINOR: adding a principle or section, or materially expanding guidance.
  - PATCH: wording and clarifications.

  Each amendment adds a one-line entry under "Amendments" below saying what changed and why.
- **Docket defaults:** this text is based on Docket starter 1.1.0. When Docket publishes a new
  starter, this project takes it through its own amendment PR, keeping its edits.
- **Lessons:** at each epic close, lessons that change how work should run are proposed as
  amendments here or to the Workflow notes.
- **Compliance:** every PR review checks the principles it touches. Complexity that bends a
  principle MUST be justified in the epic's plan (for V1 features, the plan's Complexity
  Tracking table).

### Amendments

- **2.3.0** (2026-12-12, DKT-440): expands Principle I to permit the separate host runner to execute workers assigned by Docket's deterministic dispatcher, within user-set machines, caps and budgets; owner approval dec_01M9MP0TVWCBY4Z5AF1V0P3DD3 pinned the exact wording in DKT-278 plan.md v4.
- **2.2.0** (2026-12-11, DKT-423): amends Principle I to permit the separate host runner to answer owner chat messages and wake epic leads, while the service still cannot run agents or call models; owner approval dec_01M9M53MJ0Z4X0N90521WAD839 pinned the exact text in DKT-307 plan.md v3.
- **2.1.0** (2026-12-01, DKT-160): adds XXV, deterministic tools before agent instructions (starter XIX, so Docket starter 1.1.0), because most rules and risk signals need no judgment and agent directions bloat agent files (decision dec_01M8SE8XQ02HKCAZ79TRKJHVC4).
- **2.0.1** (2026-11-30, DKT-96): moved the unchanged 2.0.0 principles to `docs/CONSTITUTION.md` and marked V1 artifacts as history when Docket retired its own Spec Kit install.
- **2.0.0** (2026-11-30, DKT-71): Docket now runs on Docket's default workflow, with its work
  tracked in Docket, so the V1 build rules are retired: one batch per agent session, branch and PR
  (with merging only after the owner's review), `tasks.md` check-offs and the `/speckit-analyze`
  gates (owner decision dec_01M8MQCFHR8N0446FSWGH1ZNBN). "Contracts first" and "governing documents
  in the same PR" stay, rewritten without `tasks.md`. Adds the mission, the starter's delivery
  principles (IX-XXIV) and its delivery and review gates, and its governance (amendment log,
  defaults, lessons). Starter IV (private data boundaries) is left out because Principle VI covers
  Docket's data; starter XI (page objects) is left out because Docket's browser specs don't use
  page objects, and adopting them is a separate decision.
- **1.2.0** (2026-11-18): Principle VI, local trust by default (owner decision 32).
- **1.1.0** (2026-11-15): the build runs contracts first, with the batch run plan.
- **1.0.0** (2026-11-14): ratified with the V1 Spec Kit build.

**Version**: 2.3.0 | **Based on**: Docket starter 1.1.0 | **Ratified**: 2026-11-14 | **Last Amended**: 2026-12-12
