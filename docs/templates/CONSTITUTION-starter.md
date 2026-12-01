# `<Project>` Constitution

> Docket starter constitution 1.1.0 (2026-12-01: adds principle XIX). Sections marked **[Fill in]** are the project's to write at onboarding. Sections marked **[Adapt]** are defaults the project may reword or drop with a reason. Everything else is the owner's general practice and stays unless the owner amends it. Delete these marker notes once filled in.

## Mission [Fill in]

`<One or two sentences: who this project serves and what it lets them do.>`

Use the mission as the guiding star for product and feature decisions. `<Name the documents that own current goals and release scope, for example a product brief.>`

## Core Principles

### I. One Reviewable Outcome at a Time

Each epic MUST state a bounded user outcome and its acceptance checks. Split a broad goal into separately valuable epics when one would gather unrelated outcomes or decisions. An epic is delivered as Docket tickets, each a thin vertical slice owned end to end by one implementer and closing named acceptance criteria in its own pull request. Every merge MUST leave the main branch deployable; incomplete user-visible behavior stays hidden or switched off. Docket MUST show which tickets are ready, blocked, merged and awaiting an owner decision. Steps inside a ticket are its checklist, not tickets. A small change MAY be a single short PR when its outcome and checks are clear from the PR.

### II. Validate Uncertain Experiences Before Implementation

For a new or uncertain interaction, the epic MUST name the user task, the risky assumption and the intended outcome. Sketch or prototype when that answers a material question; observe representative use when feasible and record the finding before calling the flow validated. When representative users are unavailable, an owner walkthrough MAY pick a provisional flow, with the unvalidated assumption and its later review trigger kept visible. Include empty, failure and recovery states. A consequential choice that is costly to reverse needs an explicit owner decision before dependent work starts.

### III. One Owner for Each Decision

Every fact and decision has one home. Docket owns work status, priority, dependencies, owner decisions, checklists and review packets. The repository owns code, standards and shared architecture records. GitHub (or the project's code host) owns diffs, checks and deployment evidence. Each epic owns its outcome, decisions and ticket order; each PR owns only its own change and evidence. Do not keep a second live task list or merge a temporary plan file. A merged PR or closed ticket MAY remain as history without upkeep.

### IV. Private Data Requires Explicit Access Boundaries [Adapt]

Before storing users' private data, a design MUST define the account, tenant and membership boundaries and how every private read and write is authorized. Public links need their own access rule. Keep secrets out of source control and out of Docket. Test denial at the boundary where it is enforced. A project that stores no private data records that here instead.

### V. Test Behavior, Not Implementation

Every behavior change MUST have focused verification of its acceptance criteria, including failure paths that carry material risk. Add automated checks at the lowest boundary that can prove the behavior. A small low-risk change MAY rely on existing checks plus a focused observation, stated in the PR. A bug fix MUST include a regression check when the failure reproduces reliably. Tests MUST assert observable behavior and MUST NOT be weakened, bypassed or rewritten merely to make an implementation pass.

### VI. Write Clear, Safe Code

Code MUST use descriptive names, explicit contracts at boundaries and error handling that gives callers a defined result. Changes MUST pass the repository's formatting and static checks and MUST NOT suppress a warning or failure without a recorded reason. A reviewer MUST be able to trace the main path and the relevant failure paths through a few clearly responsible components.

### VII. Keep Changes Maintainable

Each module MUST have a clear responsibility and a deliberate interface. When a slice exposes duplication or a confusing boundary in code it touches, simplify it or record a bounded follow-up with a reason. New abstractions and dependencies MUST serve a current requirement and state their tradeoff. Update affected contracts and documentation in the same change. Keep reusable scripts, fixtures and tools in the repository with usage instructions.

### VIII. Bring the Pain Forward

When a defect or design problem is found, the change MUST identify its responsible cause and fix that cause durably rather than patch around symptoms. If a complete fix does not fit, record the remaining risk, its owner and a bounded next step in Docket before acceptance. Invest in the contract, migration or regression check now when deferring it would make later repair substantially harder, without expanding the change into unrelated work.

### IX. Maximize Liberties

Designs MUST identify choices that are costly to reverse, especially data contracts, public interfaces and dependencies between features. When several approaches meet the current need, prefer the one that keeps plausible future options open without adding speculative machinery. If a design closes a likely option, record the reason, the tradeoff and the migration path.

### X. Tests Must Prove Themselves [Adapt]

A new or changed test MUST be shown to fail for the intended reason before it is accepted. Follow and record BASELINE (relevant checks before the change), EXPECTED RED (the check fails against the old behavior or a controlled fault), GREEN (it passes after the fix) and REGRESSION GREEN (the relevant suite still passes). A failure caused by setup, an unrelated defect or a wrong assertion is not valid RED evidence.

### XI. Use Structured Page Objects for Web Tests [Adapt]

Each distinct web page SHOULD have its own page object, with independently meaningful parts as regions scoped to a root locator. Web tests SHOULD express user intent through these objects rather than raw selectors. A project without browser tests drops this principle or replaces it with its own test-structure rule.

### XII. Tests Must Be Deterministic and Independent

Tests MUST NOT depend on execution order, state left by other tests, fixed delays or uncontrolled assumptions. Synchronize on observable conditions. Failure output SHOULD distinguish product, test, environment and performance causes. Flaky tests are defects; retries MUST NOT hide instability.

### XIII. Tests Are Constraints, Not Obstacles

Investigate a failing test through Observe, Reproduce, Isolate, Hypothesize and Verify. Do not delete coverage, weaken assertions, raise timeouts, add retries or change unrelated behavior without evidence. Fix the smallest responsible cause durably. File unrelated problems found along the way as their own tickets instead of fixing them opportunistically.

### XIV. Automate Repeatable Work Deterministically

When work is likely to recur, agents MUST look for an existing deterministic tool and try to create or extend one if none fits, with explicit inputs, checkable outputs and defined failure behavior. Verify a new tool with a representative run and keep it in the repository. If a tool is not feasible, record why.

### XV. Carry Authorized Work Through Completion

When the owner authorizes a bounded outcome, agents MUST ask material questions early, record the durable answers in Docket, and continue through implementation, verification, review and delivery without a second document-approval round. Resolve routine choices from owner decisions, existing evidence, architecture and standards. A progress report is not a stopping point while authorized work remains. Ask only when a material gap, an irreversible decision or required human review blocks dependent work, and finish independent work while waiting. For external services, try a purpose-built integration first, then an authorized API or CLI, before driving a user interface; retry plausible transient failures within a bounded limit before declaring access unavailable. Never bypass access controls or handle a user's credentials.

### XVI. Match Evidence Gates to Readiness

Each epic MUST state the evidence it can achieve now: functional behavior, integrated behavior in a shared environment, or external validation and release. A later-stage study MAY stay open and linked. Do not turn a broad research target into a prerequisite for unrelated work; a study needs a named question, participant source, decision owner and trigger before it can be required. Unperformed outcomes remain unvalidated, never passed by walkthrough, automation or silence.

### XVII. Separate Asking, Building and Checking

Whoever adds scope does not approve it alone, and whoever builds does not certify their own readiness. The owner owns scope; a producer coordinates an epic and does not implement its tickets; an implementer owns one ticket; a read-only verifier checks work it did not write and reports to the person accountable for it. Rules that must never break are enforced by Docket, not left to memory.

### XVIII. Measure Before Adding Process

Add a rule, review round or receipt only when measured delivery shows the need: verified completions per day, claim-to-Done time, wait time and tokens per completion. Scale evidence and review to the stakes. Ceremony that repeats what Docket or CI already shows slows delivery and MUST NOT be added.

### XIX. Deterministic Tools Before Agent Instructions

When a flow or check needs no judgment, build it as deterministic, idempotent code or a tool that uses data Docket or the repository already has, and whose result says what to do next. Agent files MUST carry only a short pointer to call it; condition tables live in the specs and code, not in skills. Use agents only for real judgment. Every added direction makes agent files longer and mistakes more likely, while code gives the same answer every time.

## Constraints and Source Ownership [Fill in]

`<Stack, platforms, environments (for example a shared integration environment and production), and any hard external constraints.>` A ticket may propose a stack change with a reason and migration plan.

## Delivery and Review Gates

Follow the project's Workflow notes: frame a bounded outcome, ask material questions, settle shared changes and ticket order on the epic, then deliver ready tickets in parallel as PRs through the project's merge path. Review changes to data ownership, authorization, deployment and migrations with an independent verifier. A ticket is complete only when its checks pass and any declared human review has a recorded owner result. A Release needs owner review only for a stated reason. Production release needs its own verified environment, secrets, backup and rollback plan.

Before asking the owner to review, put a review packet on the owning Docket ticket: scope, steps and expected results, direct links the owner can open, known limits, the decision requested and what it blocks. Never link a local-only file. Agent-run evidence MUST NOT be presented as human review. An unperformed human review stays visibly pending; it is not deferred, waived or passed without an explicit owner decision. A waiver is not a passed check.

## Governance

This constitution governs how work is done in this project; the Workflow notes apply it day to day and must not contradict it. The owner's current instructions and recorded owner decisions govern any conflict; resolve drift before dependent work continues.

- **Amendments** are proposed by any agent or person as a reviewed change that states the reason and updates any conflicting Workflow notes, standards or architecture. Only the owner approves them. An owner instruction relayed by an agent is recorded as a decision before it is applied.
- **Versions** follow semantic versioning: MAJOR removes or redefines a governing rule, MINOR adds or materially expands one, PATCH clarifies. Each amendment adds a one-line entry below saying what changed and why.
- **Docket defaults:** this text starts from Docket starter constitution 1.1.0. When Docket publishes a new default, the project takes it through its own reviewed change, keeping its edits.
- **Lessons:** at each epic close, lessons that change how work should run are proposed as amendments here or to the Workflow notes.

**Version**: 1.0.0 | **Based on**: Docket starter 1.1.0 | **Ratified**: `<date>` | **Last Amended**: `<date>`
