# Docket: MCP spec

Status: ready to build, 2026-11-07. This is the complete agent-facing contract: connection, conventions, the server instructions, every tool's description text and schemas, errors, and worked flows. [BUILD_SPEC.md](BUILD_SPEC.md) §5 defines the rules these tools enforce. Where the two disagree on a schema, this file wins; on a rule, BUILD_SPEC wins.

**Agents are the primary users of Docket.** The tool descriptions and server instructions below are the only manual most agents will ever read, so treat them as product copy:
- **Implement them verbatim.**
- **Change them deliberately:** edit this file first, and keep the contract tests in §10 in step with it.

Companion template: [templates/AGENTS-docket.md](templates/AGENTS-docket.md) is the block each project pastes into its `AGENTS.md` or `CLAUDE.md`.

---

## 1. Connection

| | |
|---|---|
| Endpoint | `http://127.0.0.1:7420/mcp` |
| Transport | MCP Streamable HTTP, protocol version per the SDK's latest stable. Stateful sessions (`Mcp-Session-Id`). The server accepts `GET` for the server→client stream and `DELETE` to end a session. |
| Auth | Decision 32. **Local trust (default):** none; any process on this machine may connect (the Host and Origin guards still apply). **Protected mode:** `Authorization: Bearer <DOCKET_TOKEN>`, and a missing or wrong token gets HTTP 401 before any MCP handling. |
| Server info | `name: "docket"`, `version` = the app version |
| Capabilities | `tools` and `prompts`, each with `listChanged: false`. No resources. Everything an agent needs comes from tools, and the server instructions point to the tools. The one prompt, `onboard` (§5.11; decision 31), offers the onboarding guide to clients that support prompts; `onboard_project` returns the same guide to those that don't. |
| Client identity | `clientInfo.name` from `initialize`, normalised (BUILD_SPEC §3). Agents add `agent_label` on `claim_lead` and `start_run`. |
| Liveness | The server pings each session that has an open run every 60 s. Answering pings, or a fresh unique match from the local Orca presence collector, lets a run show as *live* (BUILD_SPEC §5.4). |

Client setup commands are in §11.

---

## 2. Server instructions

The server returns this text as `instructions` in the `initialize` result. Clients show it to the model as standing guidance. Implement it verbatim, substituting nothing.

```
Docket coordinates the owner's agent work. Use it to find work you may start, get its context, record your plan and progress, follow and record decisions, and hand finished work to the owner for review. It enforces claims, dependencies and review gates for you. The owner supervises in a web UI; keep entries short and factual.

Workflow: Inbox → Planning → Ready → In progress → Review → Done.
- Claim a Planning item only when it has no parent epic; this hosts its planning work. Other work starts when Ready (search_items filter "ready_to_start") or sent back ("resumable"). Claim it first; if held, pick another.
- Then call get_context: one call that gathers the item, the decisions you must follow, the epic and label briefs, blockers and planning docs. Start with budget "small" and widen only if needed.
- Follow active decision records. Owner decisions are authoritative; to challenge one, use ask_owner. Record decisions other agents must follow with publish_decision.
- Planning belongs to the owner. Draft planning documents (put_document). For standalone tickets, move to Ready only when the Workflow notes' Ready authority permits it and another agent's current check passes. Epic and child readiness is computed.
- To change your instructions for a project, propose it with propose_agent_file_change; don't edit installed files directly.
- To set up a new project or onboard a repo, call onboard_project and follow the guide it returns.
- Your plan is the item's checklist, not new tickets: set_plan with one-line steps, update_step as you go. Split work into a new ticket only when a step needs its own blocker, owner or review.
- Record what you verify yourself with set_checks. Record subagent work with log_subagent; say whether you observed it or are relaying it.
- If the owner must verify something by hand, declare it with declare_human_review, ideally during Planning. The item cannot close while any human review item is undecided.
- Report each commit for its item (report_commit). Submit a packet only for declared human review. Otherwise close a ticket with set_status "done"; an epic closes through the engine when review-environment checks pass. Production is never a close gate.
- Decide technical, reversible choices yourself. If only the owner can decide, ask_owner in plain words for someone who hasn't seen this work, then stop; the answer arrives in get_item.
- Pass run_id on every call while you are working; it keeps your claim alive and shows you as live. Call finish_run when you stop.
- Say where your work lives: pass workspace (worktree path, branch, base) to claim_lead, push work in progress at every checklist step, and report_commit with pushed true.
- If you must wait (on another item, the coordinator or a person), call park_run with what you are waiting on. Never just go quiet: a silent run looks stale and loses its claim; a parked run keeps it.
- Coordinators: get_digest replaces a round of reads. To wait, run the installed docket-wait script, which costs no tokens until something changes; never poll in a sleep loop.
- Declare long-lived things you start (dev servers, sessions, containers) with heartbeat resources_started, and release them before finish_run. Coordinators: after a crash or restart, start with recovery_report, and never prune a workspace it lists as in use or at risk.
- After any pause, call get_item: it delivers the owner's notes, answers and review decisions, each once.
- Send only what changes. update_item, set_plan and set_checks patch: whatever you leave out stays as it is. Use get_item view "summary" when you only need status.

Errors are structured (code: validation | conflict | not_found | forbidden | unavailable | internal | seam_conflict | not_declared | lease_held | design_review | project_paused | epic_not_ready | release_gates | producer_cannot_lead | review_item_protected | acceptance_protected | ready_owner_only | readiness_unchecked | clarify_incomplete | approved_document_protected | takeover_risky | takeover_needs_triage). On conflict, read the current state in the error and retry only if your change still makes sense.
```

---

## 3. Conventions

### IDs
| Object | Format | Example |
|---|---|---|
| Item | `<PROJECT>-<n>` | `RCP-14` |
| Project | 2–5 uppercase letters | `RCP` |
| Work step, check, human review item, run, question, link, document, document version, packet, agent file proposal, onboarding session, event cursor | Prefix + ULID: `wst_`, `chk_`, `hr_`, `run_`, `q_`, `lnk_`, `doc_`, `dv_`, `pkt_`, `afp_`, `onb_`. Cursors are opaque strings. | `hr_01JC9V…` |

### Types
- **Time:** ISO-8601 UTC strings. Dates (`planned_start`, `planned_end`) are `YYYY-MM-DD`.
- **Text:** plain text, except fields named `*_md`, which are Markdown. Trim whitespace. Length limits:

  | Field | Limit |
  |---|---|
  | `title` | 200 |
  | step, check and human review item text | 500 |
  | `note`, `outcome` (summary lines) | 4,000 |
  | `question` | 200 |
  | `context` | 700 |
  | `why_it_matters` | 400 |
  | option `label` | 80 |
  | option `description`, `consequences`; `recommendation_reason` | 300 |
  | `ask_owner.details` | 2,000 |
  | `ask_owner.rule.text`, each entry of `ask_owner.agreed` (at most 10) | 300 |
  | `description_md`, `outcome_md` | 20,000 |
  | `brief_md` | 10,000 |
  | check `evidence` (`set_checks`, `update_check`, `submit_packet.checked[].evidence`), `how[]` steps, `gaps[]`, `checked[].text` | 500 |
  | `estimate` | 40 |
  | `link_artifact.url` | 2,000 |
  | `branch` | 200 |
  | artifact `state` | 40 |

  Over the limit returns `validation`.
- **Enums** are lowercase snake_case strings:

  | Enum | Values |
  |---|---|
  | `status` | `inbox`, `planning`, `ready`, `progress`, `review`, `done`, `canceled` |
  | `type` | `Epic`, `Exploration`, `Design`, `Implementation`, `Bug`, `Release` |
  | `priority` | 1 (high), 2, 3 |
  | `run_state` (derived) | `live`, `reported`, `stale`, `parked`, `needs_input`, `failed`, `finished`, `interrupted` |
  | `end_reason` | `finished`, `failed`, `released`, `lease_expired`, `owner_released`, `service_restart`, `canceled` |
  | `workspace_state` (derived) | `in_use`, `parked`, `at_risk`, `safe_to_prune`, `unknown` |
  | `provenance` | `agent` (you assert it), `observed` (a child run you started produced it), `relayed` (you are passing on what a subagent told you), `ci` |

### Versions
Items and human review items carry `version`. Mutating tools that change an item accept `expected_version`.
- **When you pass it** and it doesn't match, the call returns `conflict`, with the current record in `current`.
- **When you omit it,** the change applies on top of the current state. Use this only for additive changes: notes, logs, commits, heartbeats.

### Idempotency
Every mutating tool accepts `idempotency_key` (≤ 100 characters, unique per logical operation, kept 24 h).
- **Same key, same arguments:** returns the original result, marked `"replayed": true`.
- **Same key, different arguments:** returns `validation`.
- **Use one** for anything you might retry after a timeout.

### Runs as signals
Pass `run_id` on every call you make while working. **Every tool accepts an optional `run_id`**, reads included. `idempotency_key` is accepted only by the 37 mutating tools (B3 resolution 1; 35 before decision 42 added `update_run_status`; 27 before decision 30 added `propose_agent_file_change`, 28 before decision 31 added `onboard_project` and `finish_onboarding`, 30 before decision 34 added `apply_batch`, 31 before decision 36 added `declare_shared_changes`, `take_lease` and `release_lease`, and 34 before decision 37 added `propose_resolution`).
- **What it does:** renews your lead lease and keeps you *live*.
- **Calls without it** are attributed to your client but don't touch any run.

### Strict inputs
Unknown input keys are rejected with `validation` (JSON Schema `additionalProperties: false`), so a typo such as `expected_verison` can't silently skip a check. The error names each unknown key and, when one is close, the valid field it probably meant, in both the message and `details.unknown` / `details.fields`. For example: `Unknown field "expected_verison"; did you mean "expected_version"?` (B3 resolution 4).

### Workspaces, briefs and resources (recovery)
Docket records **where work lives and what was started for it**, so a crashed orchestrator or worker can be restarted without guessing (owner decision 26). It never touches the host: it can't check a folder, stop a process or protect a worktree. The coordinator does those things using what Docket records.
- **Workspace:** passed to `claim_lead` or `start_run` and updated through `heartbeat`. It holds the host, repo, worktree path, branch, base ref and base SHA, plus `head_sha`, `pushed_sha` and `dirty` (uncommitted changes, as the agent reports them).
- **Orchestrator reference:** an optional `{ name, dispatch_id, task_id, run_id }`, for example Orca's IDs, so a coordinator can match its own records.
- **Brief:** the exact instructions the run was given. Pass it as text (stored as an immutable `brief` document on the item) or as a `document_version_id`. On a restart it is re-sent unchanged.
- **Resources:** long-lived things a run starts (a process, dev server, session, container, temp directory or port), each with a `locator` precise enough to find it again. Declared and released through `heartbeat`.
- **External:** a namespaced map (≤ 2 KB of JSON, for example `{"orca": {...}}`). Stored as it is and never interpreted. Returned only in `get_item` view `full` and in `recovery_report`.
- **Workspace state** (derived per worktree path):
  - `in_use`: an open run;
  - `parked`: a parked run;
  - `at_risk`: no open run, but there are unpushed commits (`head_sha` ≠ `pushed_sha`), `dirty` is true, or resources are unreleased. **Also** when a run ended unexpectedly (`lease_expired`, `service_restart` or `owner_released`) and its item is still open and not yet led by a newer run: that work is in flight, even if it's clean and pushed (B10 resolution);
  - `safe_to_prune`: every run ended, everything pushed, `dirty` false, every resource released, and no interrupted work waiting to be picked up again;
  - `unknown`: not enough data.
- **Limits** (B5 resolutions, PR #13). Over a limit returns `validation`.

  | Field | Limit |
  |---|---|
  | `workspace.host`, `branch`, `base_ref` | 200 |
  | `workspace.repo` | 2,000 |
  | `workspace.path` | 1,000 |
  | `base_sha`, `head_sha`, `pushed_sha` | 7–40 hex, like any SHA |
  | `orchestrator.name` | 40 |
  | `orchestrator.dispatch_id`, `task_id`, `run_id` | 100 |
  | `brief` | 20,000; mutually exclusive with `brief_document_version_id` |
  | resource `label` | 120 |
  | resource `locator` | `pid`: a non-negative integer; `port`: 1–65535; `session_id`, `container`, `host`: 200; `path`: 1,000 |
  | `resources_started` | 10 per call |
  | release `note` (`resources_released[].note`, and the owner's release body) | 500 |
  | `waiting_on.items` | 20 item IDs; `until` is an ISO time |
  | `external` | keys 1–40 characters; 2,048 bytes of UTF-8 JSON in total |
  | `recovery_report` `limit` | default 25, maximum 50 (the usual pagination) |

### Pagination
List tools return `{ items|events: [...], next_cursor: string|null }`. Pass `cursor` to continue. `limit` defaults to 25, and the maximum is 50 (200 for `get_changes`).

### Tool annotations
These are MCP hints:

| Tools | Hint |
|---|---|
| Read tools, including `get_context` and `list_decisions` | `readOnlyHint: true` |
| `get_item` | `readOnlyHint: false`, because it marks owner notes and answers as delivered |
| Retry-safe mutating tools: `heartbeat`, `report_commit`, `update_step`, `update_check` | `idempotentHint: true` (left out on every other tool, where MCP's default is `false`; decision 40) |
| All tools | `destructiveHint: false`, set explicitly, because MCP defaults it to true for tools that aren't read-only and agents can't delete |

`readOnlyHint` is set explicitly on every tool: `true` for the 14 read tools (10 before decision 30 added `get_agent_files`, 11 before decision 33 added `get_step`, 12 before decision 36 added `list_shared_parts`, and 13 before decision 40 added `get_digest`), `false` for `get_item` and all mutations. No tool sets `openWorldHint` (B3 resolution 6).

### Results
Every tool returns two things:
- `structuredContent`: JSON matching its output schema, for programs.
- One `text` content block: a **complete compact rendering** of the same result, for the model (§3.1). It is *not* a JSON dump, and *not* just a one-line summary. A client that forwards only the text loses nothing an agent needs.

**Result modes** (owner decision 28). Some clients give the model `structuredContent` rather than the text, which costs about 3.5 times the tokens (BUILD_SPEC §12, V6). So each session gets one of two modes, decided at `initialize` from `clientInfo.name`:
- **Text-only**, when the name is listed in `DOCKET_TEXT_ONLY_CLIENTS` (exact, ignoring case; BUILD_SPEC §2). The default lists `claude-code` and `codex-mcp-client` (decision 40; both measured, §11). `tools/list` has no `outputSchema`, and results carry the text block alone. Errors still set `isError: true`, and their text holds the full ToolError (§6). Everything else is the same: descriptions, input schemas, annotations and behaviour. Long text truncated in lists (§3.1) is in full in `get_item` view `full`.
- **Structured**, for every other client: both, as above.

The budgets (§3.2) measure the text block, which is all a text-only client's model sees.

**Prompts** (§5.11) are not affected by the result mode: `prompts/list` and `prompts/get` are the same for both modes, because a prompt's messages are text already (B29).

Results may carry `warnings: string[]` (§3.4). These are rendered as `! …` lines at the end of the text. Every mutating tool's output schema allows an optional `replayed: boolean` and `warnings: string[]` (B3 resolution 5).

**Output schemas** are `{ type: "object", anyOf: [<success result>, ToolError] }`. The official SDK client validates any `structuredContent` against the tool's `outputSchema`, even when `isError` is set, so a success-only schema would make every §6 error throw on the client side (B3 resolution 8).

**Compact definitions** (owner decision 40). Tool definitions are resent to the model on every call, so what a client receives is kept small, and a contract test holds a total budget and a per-tool cap (`server/tests/contract/token-budget.test.ts`):
- `outputSchema`, for structured sessions, names each result's top-level fields and their types, and that a ToolError has `code` and `message`. The full shapes are in §4, and the server still validates every result against them (`resultJsonSchema`, reviewed as the `tool-results.json` snapshot).
- `inputSchema` leaves out what validation already reports: `minLength: 1`, the item-ID and timestamp patterns, the event-type list on `get_changes` (§4 has it, and a wrong type gets a `validation` error), and the length limits of `run_id` and `idempotency_key`. Decision 61 (B78) adds the length limit of every other opaque ID (≤ 100: `step_id`, `dispatch_id`, …), the commit-SHA and base64 patterns, and turns a date's pattern into `format: "date"`: each comes from Docket, git or an encoder, and validation still refuses a bad one with a `validation` error that names the field. Every other limit, enum, default and required field stays.
- DKT-258's optional `ask_owner.form` is advertised as an object to keep the existing definition budget. The two exact form shapes are in §5.7; server validation still enforces their kinds, fields, limits and version IDs.
- DKT-647: `ask_owner.gap` is advertised only as the permission form, without the length limits of its fields; `agreed` as a list of strings without limits. Server validation still enforces all of it, and still takes the older plain `gap`.

| Tool definitions (characters ÷ 4) | Before | After |
|---|---|---|
| Claude Code (text-only) | 13.0k | 11.5k |
| Codex (text-only since decision 40) | 39.5k | 11.5k |
| Any other client (structured) | 39.5k | 14.9k |

**Descriptions point to skill references** (owner decision 66; B83). Each tool description says what the tool does, its key fields and, where a rule needs more words, a short pointer such as "Details: docket-worker reference status-moves.". The explanation lives in that skill reference (`skills/<skill>/references/<topic>.md`, installed with the skill), not in the definition every call resends. Validation is unchanged: the schemas and the server still refuse what they refused. Measured in B83: the text-only list went from 11,796 to 10,492 tokens (the budget stays 11,800, so later batches have room), and the structured list from 15,373 to 14,069.

### 3.1 Compact text format
The format is inspired by TERSL's identity-first, low-punctuation layout (ROADMAP.md), but it is our own and is output only; agents never write it.

**Rules:**
- The ID comes first on every line that names an object. Then the title, then the facts separated by `·`.
- Bare words for flags and states (`blocked`, `live`, `archived`). `key: value` only where the key isn't obvious.
- Nested facts are indented two spaces. Lists use one line per entry.
- Checklist markers: `[ ]` todo, `[>]` current, `[x]` done, `[!]` blocked, `[-]` skipped. Checks show `[pass]`, `[fail]`, `[todo]` or `[skip]`.
- **Empty sections are omitted,** except the safety facts, which always appear as `none` so their absence is explicit: `blocked_by`, `question`, `notes_unread`.
- **Times:** `HH:MMZ` for today (UTC), `MM-DD` otherwise.
- **Long text** is truncated at 200 characters in lists, with `…`. Full text is in `structuredContent` and in `get_item` view `full`.
- **Mutations** render one line: what changed and the new version, e.g. `Claimed RCP-14 · run run_01JA… · lease until 12:02Z · v8`.

**Example:** `get_item RCP-14`, standard view, from the seed data:
```
RCP-14 Generate shopping list from week plan
  implementation · P1 · progress · epic RCP-1 Meal planning MVP · labels mobile · v7
  lead claude·orca-w3 live · run run_01JA… · lease until 12:02Z
  blocked_by: none · blocks: RCP-24 planning (no reason given), RCP-27 planning (no reason given)
  outcome: When a week plan is saved, the user can produce one merged shopping list grouped by aisle and export it.
  acceptance:
  - Quantities for the same ingredient merge across recipes, with unit conversion
  - List is grouped by aisle and sorted
  - Export as a Markdown checklist
  work (plan v3 · 1/4 done):
  - [x] wst_a Define aggregation rules
  - [>] wst_b Implement unit merging (g/kg, ml/l, cups)
      observed units-worker: Added conversion table and 31 tests
      relayed explorer: Mapped 214 ingredient units in sample recipes
  - [ ] wst_c Export as a Markdown checklist · was: Export to Reminders app · why: Reminders API not reachable from the container
  - [ ] wst_d Group by aisle and sort
  checks (1/3 pass):
  - [pass] chk_a 31 unit-conversion tests pass · observed · child run r-77 test output
  - [todo] chk_b Aisle grouping snapshot tests
  - [todo] chk_c Export opens cleanly in a Markdown viewer
  human_review:
  - [declared] hr_a Export one week's list and check it reads well in your notes app. · by claude
  decisions: dec_1 Units are metric internally; convert on display (owner)
  question: none · notes_unread: none
  docs: aggregation-rules.md v1
```
**Search results** use one line per item: `RCP-17 Planner jumps back to the current week after reload · bug · P1 · ready · unblocks 2 · v4`.

### 3.2 Lean reads
- **Structured pending steps (DKT-350, revised by DKT-637):** `workflow_state.pending_steps` is an optional result array of `{ kind, label, satisfied_by, actor }` selected by the same workflow-definition action as `next_action`. The current default emits no production step; an advanced state reports `[]`. Older server results remain readable. No tool input changes.
- **DKT-383 additive result compatibility:** `workflow_state.owner_step?` is an optional declared owner step (`kind`, `target`, `text`, `source`, optional declaration attribution) only for a release-checks Epic whose selected `pending_steps.kind` matches that step's `target`. Its absence means Docket knows no declared prerequisite owner action; it does not infer one from project Workflow prose. Existing clients may ignore this field and continue to read `pending_steps.actor`. Definition version 18 makes older `known` state tokens return a full read. No tool input or description changes.
- **Workflow read contract (DKT-247):** `get_context`, `get_item` and `get_digest` accept optional `known: string`. Item tokens are `ws1.<definition version>.<item id>.<event seq>.d<decisions print>` (the print since DKT-571, below; a token without it, such as an older one, is accepted and counts its decisions as changed); digest tokens use the project key as the identity and end `.r<roadmap revision>` (DKT-301): the global roadmap is one order, so a reorder written under another project renumbers this project's ranks without an event of its own, and a digest token from another revision is never `unchanged` (it answers a quiet delta with the current `next_to_start`; a token without the suffix does the same and is not rejected). A project whose ranked epics are blocked by items in another project also carries `.b<newest event of those blockers>` after the revision (absent when it has none), compared for equality, so a blocker's status change under the other project, or the link going away, is never `unchanged`. The sequence is the newest indexed event on the item and its open children, with a closing transition retained after a child leaves the open set. A current token returns only `{ unchanged: true, token }`, rendered `unchanged since <token>` (under 20 tokens). A token followed only by changes to an item's parts returns only those parts (DKT-571, below); other changes return the full bundle and `token`. Malformed, foreign, old-definition, future and pruned tokens return the full bundle with `known_rejected` naming the reason, never `unchanged`. `get_digest` uses the token sequence as its existing section cursor. The read uses indexed, bounded event queries.
- **Changes only (DKT-571)** <a id="dkt571"></a>: with the token of its last read, an agent gets `{ workflow_state, changed_tickets, token }` and the parts that changed since, each whole, as a full read shows it; nothing within a part is diffed. The parts, and what changes them: **answers** (`question.*` events and an answer that became ready), **decisions** (the decisions the reader sees on the item, and `grant.*` events), **notes** (note events, and an owner note `get_item` hasn't given yet), **checks** (plan, step, check, subagent and human-review events), **links** (link, artifact, commit and branch events) and **status** (status, claim, run and resource events, which `workflow_state` and `changed_tickets` carry alone). `get_item` puts the parts in `item`, trimmed to their fields (`open_question` with `questions`, `decisions`, `unread_owner_notes`, `checklist`, and `links` with `artifacts` and `commits`), within the agent's `fields`, with `id`, `version` and, without `fields`, `title`. `get_context` puts them in `context` as `contextPartsSchema`: the item's header, its questions and unread note count, the decisions and grants, the current step, the blockers and dependents, and the cut markers that belong to them, under the same budget as the full read. An answer in the reply is given once, as in a full read, and only to the agent that may read it, after any takeover; a changed answer (DKT-668) is an answers change and says what it was before. A decision from an answer not yet given never appears (`agentStatus`). **The decisions part follows what the reader sees, not events:** the token ends `.d<print>`, eight hex characters of SHA-256 over every active decision record that applies to the item (its own, its epic's, its project's, every project's and its labels'), field for field, as `inScopeOf` gives them to that reader (`agentStatus` for agents) and an uncut `get_context` shows them. It is conservative rather than literally the part a reply shows: `get_item` shows only id, title and authority, and a budgeted `get_context` can cut the list, so a change to a field or record the reply leaves out still brings the decisions part. An extra decisions part is possible; a missed one isn't. For agents, the print counts every field in their decision view, including the agent version and source event sequence. The part comes back exactly when the print differs from the token's, so a decision recorded on the epic, the project or a label, an answer changed or withdrawn, and a build link or supersession of an answer's decision all count, with or without an event on the item. The print is taken again after the reply gives its answers, and the reply's `token` (and its `workflow_state.token`) carries it: giving an answer can change the decisions with no event (a rule answer replaces one, a changed answer replaces the one before; DKT-653, DKT-668), and a reply whose answers did so reads its decisions again and carries them, changes-only or full. The decision of an answer given in that reply travels as that answer and alone doesn't bring the decisions part, as long as it shows nothing more than the answer (version 1); a build link added before it was given does bring it, as does a token from before another reply gave it. The text starts `changed since <token>: answers, notes`, then `workflow <substatus>; token <new token>`, then the parts. A child's event other than a status change, an edit to the item, a document read, a summary view of more than a status change, or more than 100 events since the token return the full bundle. Nothing changed stays `unchanged since <token>`. A changes-only read is for an agent that reads again anyway; it is no reason to poll: wait with `docket-wait`, which costs nothing until something changes.
- **Known gaps (DKT-571):** A token's print belongs to its reader: the owner's and an agent's differ, and a token from another reader brings the decisions part. A `get_item` with `fields` that leaves out `decisions` gets a token covering decisions it didn't show, as with any part its fields leave out.
- **Roadmap is read-only here (DKT-292, BUILD_SPEC §5.65):** agents may only read the owner's global epic order (its read-only digest output is DKT-301's); no MCP tool reorders, promotes or sets a rank, and no tool input takes `rank`, `expected_revision` or `promoted_inbox`. Those gestures are the owner's browser routes (`POST /api/roadmap/reorder`, `POST /api/roadmap/promote`), which refuse an MCP session or agent credential.
- `get_item` takes `view`:
  - `summary`: the ItemSummary, checklist counts, and whether a question or unread notes exist, without delivering them;
  - `standard` (the default): everything an agent needs to work: the 5 latest events, the 3 latest commits, documents by name and version;
  - `full`: everything, including 20 events, all commits and every field.
  - Only `standard` and `full` deliver (and mark read) owner notes and answers.
- `get_item` and `search_items` take `fields: string[]`, which limits the output to those top-level fields. `id` and `version` are always included. For a planning or run brief document on that item, `get_item { id, view: 'summary', document_name, document_offset? }` reads up to 8,192 UTF-8 bytes from its latest version; `document_text.next_offset` continues it. The summary view leaves owner notes and answers unread.
- **Output shapes** (B3 resolution 3): in `get_item`, `item` has every `Item` field optional except `id` and `version`. The summary view adds `counts: { work_done, work_total, checks_pass, checks_total }`, `has_open_question` and `unread_owner_notes_count`. Any view may add `questions?` and `unread_answers?` ([DKT-649](#dkt649)); neither is a field to pick: `questions` comes with `open_question`. `search_items` rows are `ItemSummary` with `id` and `version` required.

**Catalog budgets (DKT-816).** Ordinary clients discover 59 tools. Only `docket-relay` lists all 60, including `record_question_relay_discard`. Discovery leaves invocation checks unchanged. Ordinary structured and text-only lists must fit 17,130 and 12,715 tokens respectively, measured as `Math.ceil(JSON.stringify(tools).length / 4)`.

**Token budgets** are measured on the text block, as characters ÷ 4, against the seed data. Contract tests fail at more than 120% of these:

| Call | Budget |
|---|---|
| `get_item` `RCP-14` standard | 1,200 |
| `get_item` any item, summary | 300 |
| `search_items` with 25 results | 1,000 |
| `get_context` `RCP-14` medium | 3,000 |
| `get_agent_files` `RCP`, listing (no `file`) | Each line ≤ 33 tokens (hard cap, without the usual 20% tolerance); the listed keys equal the shipped installed keys plus `workflow`. A 4,000-token whole-list safety ceiling catches runaway output. DKT-419 measured 27 tokens for the longest line and 1,080 tokens over 44 files with one extra reference (2,920 tokens of whole-list headroom). The prior total budget was 880 with a 1,056-token tolerance limit (DKT-399). |
| `onboard_project` with the bundled guide (header line, kit line and guide) | 10,000 |
| Any mutation result | 60 |
| `apply_batch` with n operations (decision 34) | 30 + 25 × n |
| `list_shared_parts` with 20 parts, 10 of them with an in-flight declaration (decision 36) | 1,100 |
| `ask_owner` tool definition: description plus input schema | 450 |

`onboard_project` is exempt from the mutation budget: its text block carries the whole onboarding guide, verbatim, because a text-only client's model sees nothing else. Its own row (B30) is measured on the bundled `docs/templates/ONBOARDING-guide.md`, set at the measured size plus 20% (1,164 → 1,400), so the guide can't grow unnoticed. DKT-77 added the mode and kit steps and Docket's three default texts (Workflow notes, starter constitution, paragraph), which the agent must read to fill in: measured at 8,309, so the row is 10,000. It is read once per onboarding. `finish_onboarding` is an ordinary mutation (≤ 60). `apply_batch` (§5.13) is exempt from the mutation budget too: its text block holds one line per operation, so its own row scales with n. Measured in B36 on 100 operations (an epic, 60 items, 39 documents) at 1,612 tokens, and on 60 (44 enrichments, 2 step details, 13 links, a failure) at 865. `declare_shared_changes`, `take_lease` and `release_lease` are ordinary mutations (≤ 60); `list_shared_parts` (§5.15) gets its own row, measured in B38 at 908 tokens and set at that plus 20% (908 → 1,100). `get_context`'s `shared` section (decision 36) counts against the `get_context` budget like every other section.

### 3.3 Patches: silence preserves
Writes change what you send and nothing else. This is the TERSL idea that "what you don't restate, you don't change".
- `update_item` changes only the fields present. `labels` replaces the set; `add_labels` and `remove_labels` adjust it.
- `set_plan` and `set_checks` default to `mode: "patch"`:
  - entries with an `id` are updated;
  - entries without one are added (at the end, or `after: <id>`);
  - nothing is removed unless it's listed in `remove: [ids]`.
- `mode: "replace"` restates the whole list, and agent entries you omit are removed. Owner-added entries are always kept.

### 3.4 Write checks
Checks on every write, inspired by tersl-memory's lint rules:
- **Secrets.** Text that looks like a secret is rejected with `validation` ("Looks like a secret (Bearer token); remove it and retry"). That covers:
  - the service's own tokens;
  - `Authorization:`/`Bearer` values;
  - PEM private keys;
  - common key prefixes such as `sk-`, `ghp_`, `github_pat_`, `xox`, `AKIA`.

  Nothing is stored or logged when a write is rejected.
- **References to items that don't exist.** Item IDs mentioned in text (`RCP-99`) that don't exist are accepted, with a warning: `! RCP-99 doesn't exist`. Rules (B11 resolutions):
  - only `<KEY>-<n>` where `KEY` is an existing project counts, so `UTF-8`, `SHA-256` or `XYZ-9` with no XYZ project never warn;
  - IDs inside inline code and fenced code blocks are skipped;
  - every text field is checked, except identifier and locator fields (`id`, `from`, `to`, `epic`, `blocked_by`, `link_id`, `run_id`, `url`, `branch`, `sha`, `path`, `workspace`, `locator`, `external`, `idempotency_key`);
  - the check runs inside the write's transaction after the change, so an item created by the same call counts as existing;
  - owner edits through the UI API get the same warnings, in `warnings` on the response, and the UI shows them in the save toast.

---

## 4. Shared types

TypeScript notation. The zod source of truth lives in `shared/`.

`workflow_state` is computed for `get_item`, `get_context`, paginated `search_items` rows, and capped `get_digest` rows. `Status` uses the stored API spellings (`progress` means In progress). `substatus` is never a client write. The definition ID and version identify which rules evaluated this state; `token` is the change cursor described in §3.2. The two template substitutions in `next_action` are `{id}` and `{blocking}`; blocking fact names are rendered through the shared plain-language label map. When Done or Canceled is fully settled, `next_owner` and `next_action` are null; pending postmortem, clean-up or an owner decision retains a real actor and action. Owner waits, problems, manual owner pins, and historical planning are flags alongside the substatus, not replacement steps. `grandfathered` identifies the migration cohort; `planning_historical` marks an epic past Planning unless the owner has moved it back to Planning; `planning_legacy` also covers epics that reached Build without a submitted set.

For an epic with no declared human review item or packet, the Release engine moves it to Done only after a Build ticket is Done, every remaining release gate settles, every passed check has evidence, and at least one review-environment or disposable-instance check has a recorded pass and evidence assertion after the last Build ticket finished. No production check, promotion or owner Update is required. Only the exact historical canonical Production smoke checks are excluded from the close gate; their true stored states remain unchanged. A declared human review item requires owner acceptance of a packet sent after the last Build ticket finished and completion of remaining checks; it does not wait for production. An open ticket, Bug, work step, owner question, or declared/ready review item prevents Done. In `release_checks`, `next_action` names the exact unfinished check or evidence and the producer who records it. When Build closes during an open epic packet, Needs you drops that stale round and names the producer. Once Build is finished again, `submit_packet` replaces the old round in the same transaction with a `replaced` withdrawal event and no owner note; without a Build change, a second packet is refused. After a decided round, approved items may enter a fresh packet after later Build work changes; moved items stay decided after Build changes, and an earlier bare deferral needs a named home through Move to later work. An epic already in Review never falls below Building. `submit_packet` without declared review names the engine close path; `set_status` refuses a premature close with a named hold. Definition version 22 invalidates earlier state tokens.

**Epic Done pending-step guard (DKT-360).** A direct `set_status done` for an Epic refuses with `release_gates` while `workflow_state.pending_steps` is nonempty, naming each step and its `satisfied_by` evidence, including when release engine writes are enabled. The owner item PATCH has the same pending-step refusal. An owner may instead send a nonblank `override_reason` with the Epic Done PATCH; its `item.status_changed` event stores the reason, and status-only Undo restores the prior status and pin. An agent cannot use this exception. The release engine uses the evidenced review-environment or disposable check rule above for a no-review Epic; historical Production smoke checks never gate it.

**Approved failed release checks (DKT-802).** On a new built-in Epic Release `submit_packet`, optional `failed_check_proposals: [{check_id, gap_index}]` names each proposed FAIL check and its specific gap. The server validates nonblank FAIL evidence and freezes exact check ID/text/version/evidence/gap in the packet hash and `packet_check_waivers`; an incidental ID or packet approval alone grants no consent. Owner review GET shows each proposal with an unchecked control. Ordinary `POST /api/review/:id/decisions` retains Undo and refuses consent fields. Separate non-undoable `POST /api/review/:id/decisions-with-failed-checks` accepts `accepted_failed_check_ids`, `waiver_token` and `expected_waiver_decision_version` with all approving human verdicts after a Cancel-focused owner confirmation. On a decided packet with stored proposals, `POST /api/review/:id/failed-check-waivers` accepts `{packet_id, token, expected_decision_version, check_ids, decision: confirm|decline|withdraw}` after the same confirmation. Both owner paths atomically revalidate the latest fully approved packet, hash, no later Build/commit, check version/evidence/gap and decision version. Decisions are append-only owner events; only the latest matching Confirm per check permits producer/engine Done, while Decline and withdrawal revoke it. A changed snapshot, replay, unrelated gap, unapproved failure or other release gate blocks. Packets without stored proposals gain no consent (DKT-805 owns their addendum). Checks remain `fail` with evidence and prior packet/review decisions unchanged. Agent `set_status done` remains engine-owned; the separate owner item PATCH with nonblank `override_reason` is owner-only and audited. Production Update is separate.

**DKT-805 legacy addendum.** For a fully approved decided built-in Epic Release packet that predates the `failed_check_proposals` submit field, review GET may return `failed_check_waivers.checks` with `source: legacy_candidate`, exact measured FAIL evidence and the packet gap whose final marker names that check ID. An open legacy packet has no candidates; `decisions-with-failed-checks` accepts only submitted typed proposals, before writing any review verdict. The same owner-only `POST /api/review/:id/failed-check-waivers` takes the displayed digest token and decision version; its first Confirm or Decline atomically freezes the exact candidates with `source: owner_addendum` and writes an attributed decision. It refuses agent bearer, stale token, changed evidence or gap, newer packet, later Build and replay. The original packet and review decisions remain unchanged. Explicit future packets with no proposals have no candidates. Ordinary review Undo remains available for ordinary review decisions.

```ts
type WorkflowState = {
  phase: 'inbox'|'planning'|'build'|'release'|'closed';
  status: Status;
  substatus: EpicSubstatus|TicketSubstatus;
  next_owner: 'owner'|'producer'|'planner'|'verifier'|'implementer'|'coordinator'|'promote_runner'|null;
  next_action: string|null;
  blocking: FactName[];
  flags: { owner_waits: number; problems: number; pinned: boolean; disagrees: boolean; grandfathered: boolean; planning_historical: boolean; planning_legacy: boolean };
  definition: { id: string; version: number };
  token: string;
};
```

```ts
type ItemSummary = {
  id: string; project: string; type: 'Epic'|'Exploration'|'Design'|'Implementation'|'Bug'|'Release'; title: string;
  status: Status; priority: 1|2|3; epic: string|null; epic_title: string|null; labels: string[];
  workflow_state?: WorkflowState;                      // DKT-247 read cut-over; computed, never set by clients
  unblocks: number;                                  // items this would unblock when finished (B3 resolution 9)
  blocked: boolean; blocked_by: string[];            // unresolved blockers only
  lead: { client: string; label: string|null; run_id: string; run_state: RunState } | null;
  human_review: { declared: number; ready: number; approved: number; deferred: number };
  planned_start: string|null; planned_end: string|null; effort: number|null;
  archived: boolean; jira_key: string|null; version: number; updated_at: string;
  type_inferred?: true; type_original?: string; rollout?: true; // decision 67
  // Decision 65: Inbox or Planning, an agent created it unshaped or the owner asked a planner,
  // and it still lacks something; absent otherwise. Not one of the fields `fields` can pick.
  needs_shaping?: { missing: ('outcome'|'acceptance'|'shared_changes')[]; asked_by: 'agent'|'owner';
    by: string; at: string; note: string|null };
};

type Item = ItemSummary & {
  description_md: string; outcome_md: string; acceptance: string[];
  links: { blocks: LinkRef[]; blocked_by: LinkRef[]; relates: LinkRef[] };
  checklist: {
    plan_version: number;
    work: WorkStep[]; checks: Check[]; human_review: HumanReviewItem[];
    reviewed_with_epic: string|null;                  // epic id when this item has none and its epic does
  };
  runs: Run[];                                        // open runs first, then the last 5 ended
  open_question: AgentQuestion|null;                // DKT-649: the most urgent open question, else an answer
  questions?: AgentQuestion[];                        // DKT-649: when more than one is present
  unread_answers?: number;                            // DKT-649: ready answers this reply left out; they stay unread
  resume: { workspace: Workspace|null; last_pushed_sha: string|null; brief_document_version_id: string|null;
            last_end_reason: EndReason|null; unreleased_resources: number } | null;   // set when the item is resumable or its last run was interrupted
  unread_owner_notes: { id: string; text: string; at: string }[];   // returned once, then marked read
  documents: { document_id: string; name: string; kind: DocKind; latest: DocVersionRef }[];
  packets: { packet_id: string; round: number; state: 'open'|'decided'|'withdrawn'; stale: boolean; built_from_commit: string; created_at: string }[];
  commits: { sha: string; branch: string|null; at: string }[];     // newest first, max 20
  artifacts: { kind: string; label: string; url: string|null; state: string|null }[];
  dates_set_by: string|null; closed_by: 'owner'|'agent'|'imported'|null;
  decisions: { id: string; title: string; authority: 'owner'|'agent' }[];   // active, in scope, owner first; titles only (B3 resolution 9)
  known_gaps?: KnownGaps;                             // decision 58: absent when the ticket names none
  recent_events: EventRow[];                          // 20 newest
};

// Decision 58 (BUILD_SPEC §5.41): what implementation will settle, and the owner's approval of them.
type KnownGaps = { gaps: { n: number; gap: string; settled: string|null }[]; open: number;
  approved: { decision_id: string; at: string } | null };

// Decision 61 (B78; BUILD_SPEC §5.42): how a run finished.
type ExitLeft = { text: string; why: string; needs: string; item: string|null };   // needs: what would finish it
type ExitReport = { outcome: 'complete'|'partial'; left: ExitLeft[];
  via: 'park'|'release'|'finish'|'done'; at: string;
  settled: { how: 'moved'|'linked'|'started'|'asked'|'noted'|'closed'; at: string; by: string } | null };   // partial only; null while it waits on the producer

type LinkRef = { link_id: string; id: string; title: string; status: Status; project: string;
  satisfied_when?: 'done'|'merged'|'verified';      // blocks links only: the effective rule
  cleared?: boolean;                                 // blocks links only: true when this blocker no longer blocks
  waiting_for?: 'done'|'merge'|'verification'|null; merge_detail?: string };

type DecisionRecord = { id: string; project: string;
  scope: { kind: 'project'|'epic'|'label'|'item'; id: string|null };
  title: string; decision_md: string; rationale_md: string|null;
  authority: 'owner'|'agent'; author: string; status: 'active'|'superseded'|'withdrawn';
  supersedes_id: string|null; superseded_by_id: string|null; created_at: string; confirmed_at: string|null; version: number; // agent_version for agents, stored version for owner
  source_event_seq?: number|null; // exact active owner publish/confirm event in that reader's version; null if absent, stale, undone or unverifiable
  provenance?: 'agent'|'relayed'; relayed_from?: string|null };   // DKT-60 FR-406 (§5.18): relayed shows "(relayed, unconfirmed)" until confirmed

type ContextBundle = {
  item: Pick<Item, 'id'|'title'|'type'|'status'|'priority'|'outcome_md'|'acceptance'|'open_question'|'questions'|'version'> & { unread_owner_notes: number };
  decisions: DecisionRecord[];                       // active, in scope; owner first
  epic: { id: string; title: string; outcome_md: string } | null;
  labels: { name: string; brief_md: string }[];
  blockers: { id: string; title: string; status: Status; cleared: boolean; waiting_for: string|null; merge_detail?: string; outcome_first_line: string }[];
  dependents: { id: string; title: string; status: Status }[];
  current_step?: { id: string; text: string; state: WorkStep['state']; source: string|null;
    details_md: string|null; details_version: number; truncated: boolean } | null;   // the step to work on, with its details (decision 33; B34)
  workflow: { project: string; version_no: number; content_md: string; truncated: boolean;
    source?: 'project'|'default'; default_version?: string|null } | null;   // the project's Workflow notes (decision 29); DKT-60 FR-202: Docket's default, labelled, when it has none
  shared?: ContextShared;                            // shared changes (decision 36; §5.15); absent until B39
  release_hold?: { epic: string; left: number; waiting_on: string[]; open_bugs: { id: string; title: string; status: Status }[] }; // decision 67: on a Release waiting for epic tickets
  midflight?: EpicMidflight;                         // DKT-60 FR-405: on a started epic, its mid-flight tickets with reasons; on such a ticket, its own
  postmortem?: EpicPostmortem | null;                // DKT-60 FR-405 (DKT-89): on an epic, its postmortem; null on a started epic before it's written
  planning_docs: { name: string; version_no: number; content_md: string|null; truncated: boolean }[];
  last_review: { round: number; items: { text: string; kind: 'approve'|'changes'|'defer'; note: string|null }[] } | null;
  budget: 'small'|'medium'|'large'; truncated_sections: string[];
};
type WorkStep = { id: string; text: string; state: 'todo'|'current'|'done'|'blocked'|'skipped';
  was_text: string|null; change_reason: string|null; added_by: 'owner'|'agent';
  from_review: { round: number; hr_item_id: string } | null;
  subagents: { name: string; outcome: string; evidence: string|null; provenance: 'observed'|'relayed'; child_run_id: string|null; at: string }[];
  state_by: string|null; state_at: string|null;
  source: string|null; has_details: boolean;            // decision 33
  details_md?: string|null; details_version?: number };  // only in get_step, get_item view 'full', and get_context's current step
type Check = { id: string; text: string; state: 'todo'|'pass'|'fail'|'skipped'; evidence: string|null;
  provenance: 'agent'|'observed'|'relayed'|'ci'; added_by: 'owner'|'agent' };
type HumanReviewItem = { id: string; text: string; state: 'declared'|'ready'|'approved'|'deferred';
  added_by: 'owner'|'agent'; added_by_client: string|null;   // the agent client that declared it; null for the owner. Rendered "by <client>" or "by owner" (B3 resolution 9)
  locked: boolean; version: number;
  last_decision: { kind: 'approve'|'changes'|'defer'; note: string|null; round: number; at: string; result_ref: string|null } | null;
  follow_up_item_id: string|null;
  move_proposal?: { reason: string; destination_item_id: string; proposed_by: string };
  moved_to?: { item_id: string; hr_item_id: string; reason: string };
  moved_from?: { item_id: string; hr_item_id: string; reason: string }[];
  kind?: 'release_accept' };   // DKT-60 FR-108: a Release's accept item, which agents can't edit, remove or move
type Run = { run_id: string; parent_run_id: string|null; client: string; label: string|null; is_lead: boolean;
  run_state: RunState; started_at: string; last_signal_at: string; lease_expires_at: string|null;
  current_step_id: string|null; summary: string|null; error: string|null;
  end_reason: EndReason|null;
  parked: { reason: string; waiting_on: WaitingOn; since: string; resume_ready: boolean } | null;
  workspace: Workspace|null; orchestrator: { name: string; dispatch_id: string|null; task_id: string|null; run_id: string|null } | null;
  brief_document_version_id: string|null;
  resources: Resource[];
  coordinator_park?: { by: string; at: string; until: string; ended_at?: string };   // decision 44: holding, or just run out
  current_activity?: CurrentActivity;                    // DKT-134: open runs only (BUILD_SPEC §5.51)
  exit?: ExitReport;                                     // decision 61: once the run said how it finished
  external?: Record<string, unknown> };                  // view 'full' and recovery_report only
// Decision 61: `summary` is never an earlier "doing" line once the run parks, is released or ends.
// A parked run's summary is "Parked: <reason>" (led by "Finished partly: N items left · " after a
// partial exit); an ended run's is how it ended: its finish_run summary, "Released: <reason>",
// "Closed RCP-14 as Done", "Lease expired: the run stopped reporting", and so on.

// DKT-134 (BUILD_SPEC §5.51): one current-activity reading, kept apart from liveness. `live` needs a
// fresh observation (a same-session MCP signal or matched Orca presence); a declaration, a claim, a
// report from another session or a pending CI run never earns it. `expected_wait`: a declared wait
// (ci, review, handoff) inside its check-in. `overdue`: the check-in passed with no own signal or
// Orca presence since. `on_hold`: parked or asking. `unknown`: no current evidence, or a failed or
// exited dispatch newer than the fresh observation or the declaration (`conflict: true`). When `live`,
// `source` is the observation and `phase` comes from `declared`: attribute it to `declared.source`.
// `own_session`: the declaration came from the run's own MCP session, not a report or a coordinator.
type ActivityPhase = 'implementing'|'checks'|'ci'|'review'|'handoff'|'investigating';
type ActivityDeclaration = { phase: ActivityPhase; source: 'worker'|'coordinator'; by: string; client: string|null;
  own_session: boolean; at: string; due_at: string|null; next_actor: 'worker'|'producer'|'reviewer' };
type CurrentActivity = { state: 'live'|'expected_wait'|'overdue'|'on_hold'|'unknown'; phase: ActivityPhase|null;
  source: 'session'|'orca'|'worker'|'coordinator'|null; at: string|null; due_at: string|null;
  next_actor: 'worker'|'producer'|'reviewer'|null; conflict: boolean; declared: ActivityDeclaration|null };

// Decision 45 (BUILD_SPEC §5.26): what a parked lead waits for. Advisory; it gates nothing.
type WaitCard = { run_id: string; item_id: string; label: string|null; client: string;
  orchestrator: { name: string; dispatch_id: string|null; task_id: string|null; run_id: string|null } | null;
  blockers: { id: string; status: Status; clears_when: 'done'|'merged'|'verified'; cleared: boolean;
    waited_since: string; lead: string|null; moves: string|null }[];   // at most 3, uncleared first
  more_blockers: number; person: boolean; coordinator: boolean; until: string|null;
  waited_since: string;                                 // when this run first parked on it
  next_owner: { kind: 'lead'|'orchestrator'|'coordinator'|'owner'; name: string; item_id: string|null; step: string };
  resumes_when: string; resume_ready: boolean;
  flags: { kind: 'wait_no_next_step'|'wait_owner_unasked'; on: string; since: string; step: string }[];
  scope_hint?: string };                                // a blocker linked after this run's claim: check it holds the whole story

type Workspace = { host: string|null; repo: string|null; path: string|null; branch: string|null;
  base_ref: string|null; base_sha: string|null; head_sha: string|null; pushed_sha: string|null; dirty: boolean|null;
  state: 'in_use'|'parked'|'at_risk'|'safe_to_prune'|'unknown'; updated_at: string };
type WaitingOn = { items?: string[]; orchestrator?: boolean; person?: boolean; until?: string;
  wake?: { actor: string; event: string; due_at: string; source_item?: string } };
type Resource = { id: string; kind: 'process'|'dev_server'|'session'|'container'|'temp_dir'|'port'|'other';
  label: string; locator: { pid?: number; port?: number; session_id?: string; container?: string; path?: string; host?: string };
  started_at: string; released_at: string|null; release_note: string|null };

// DKT-174 private REST register (not a new MCP tool). `rsc_` declarations above remain
// client assertions. `rrg_` intent/receipt rows have custody exact|declared|held.
// GET /api/resource-register?item_id=&run_id=&kind=&state=&cursor=&limit= (max 100)
// POST /api/resource-register/intents: request_key, item_id, live run_id, kind,
//   host_id, kind-fixed receipt_boundary (worktree/temp_dir/container:
//   before_use; worker/process/port: after_start), lease_seconds.
//   Exact worktree/worker identities require repo {repo_id,root,relative_path}
//   and worktree {root,relative_path}; root aliases resolve under host-approved
//   local roots. Repo-bound process/port/container/temp identities may include
//   the same repo location. Legacy claims never gain these by path inference.
// POST /api/resource-register/:id/receipt: same request_key, typed identity,
//   optional dispatch_id, observed_at and measure_bytes. This local-trust
//   client route records declared custody only. Exact requires a separately
//   authenticated host helper path; a client field cannot assert it.
// POST /api/resource-register/:id/outcome: unknown; failed requires the
//   authenticated host capability, not a local-trust client assertion.
// POST /api/resource-register/:id/renew: new request_key, lease_seconds,
//   observed_at?; each key has a durable renewal receipt for replay.
// POST /api/resource-register/:id/transfer: new request_key, target_run_id,
//   lease_seconds; returns the resource with pending_transfer_key. Host verification of the
//   old holder's release and the same incarnation is required to finish it.
// POST /api/resource-register/:id/release: request_key. Exact release requires
//   a verified host receipt. Expiry only requests fresh recheck, never cleanup.
// DKT-175 host capability routes (never MCP):
// GET /api/resource-register/host-list: the paged register read under the
//   host capability, including in protected mode, for exact reconciliation.
// POST /api/resource-register/host-intents: the same intent body, bound to a live run;
//   created=true only on the first durable request, so a lost local ledger cannot relaunch it.
// POST /api/resource-register/:id/host-receipt: request_key, typed identity,
//   dispatch_id?, observed_at, measure_bytes?, old_holder_released? for transfers.
// POST /api/resource-register/:id/host-outcome: request_key, failed|unknown;
//   failed can settle a stale pending transfer without changing exact ownership.
// POST /api/resource-register/:id/host-renew: request_key, lease_seconds, observed_at.
// POST /api/resource-register/:id/host-release: request_key.
// POST /api/resource-register/:id/host-settle: request_key, observed_at,
//   proof:{result:absent,identity:<the recorded typed incarnation>} or
//   proof:{result:never_created,ledger:action_not_started}. Only a held
//   unknown row with no pending transfer may settle; the observation must be
//   within 5m and after the row's hold update. Absence releases the recorded
//   exact incarnation; a keyed action that never started becomes failed.
//   Changed, partial, stale and client-supplied proof cannot settle it.
// POST /api/resource-register/:id/owner-disposition (owner browser session): action stop|keep,
//   triage_seq from the current computed owner action. Requires a Done ticket,
//   ended run, 24h hold, fresh host-verified presence, and a matching unresolved note
//   from the recorded epic producer. Stop records authorization only and keeps
//   the row held; after 24h still present, fresh triage can offer the choice again.
//   Keep records owner_kept and releases without host action.
// All host mutations require X-Docket-Host-Capability matching the configured
// DOCKET_HOST_RECEIPT_KEY (at least 32 characters); absent or invalid fails 403.
// The key is never a body, event, response or MCP field.
// DKT-177: resource-cleanup settings expose bounded register_targets for ended
// Done/canceled ticket runs. The helper rereads each exact row and host incarnation
// before action, then uses host-release. Held rows use read-only kind-specific
// inspectors and host-settle, never a host stop or remove. Other declared,
// unknown, protected or unmatched rows produce producer triage.
// The additive sync receipt is {key:rrg_id,item_id,run_id,kind,observed_at,
// state:clean|triage,reason?|action?:host_released}; a clean receipt is accepted
// only after the durable register row is released. Legacy run/path receipts
// remain held and cannot assert exact custody. No new MCP tool is added.
// GET /api/resource-register/coverage returns rows of {kind,source,observed_at|null,
//   complete,unmatched_count,next_actor,held}. Missing, incomplete, stale or
//   unmatched observations stay held and have no invented ticket/run identity.
// POST /api/resource-register/coverage/host-observation takes the same fields
//   without held; it requires the host capability and an observation within 5m.
type Question = { id: string; text: string; asked_at: string; answer: string|null; answered_at: string|null };
// DKT-649: what an agent's read shows. `reach` when recorded; `state` always in `questions`, and on
// `open_question` only when it can wait ('waiting') or the owner is discussing it ('discussion').
type AgentQuestion = Question & { choice?: { option: string; recommended: boolean; note: string|null };
                                  reach?: 'ticket'|'epic'|'project'|'all';
                                  state?: 'needed'|'waiting'|'discussion'|'answered'|'closed';
                                  // DKT-608: while the owner discusses it; text only for whoever may read it
                                  discussion?: { started_at: string; text: string|null } };
type DocKind = 'planning'|'packet_attachment'|'import_report'|'brief'|'other';   // 'brief' is written only by claim_lead/start_run; put_document accepts planning|packet_attachment|other
type DocVersionRef = { document_version_id: string; version_no: number; mime: string; size: number; sha256: string; created_at: string; created_by: string };
type EventRow = { cursor: string; at: string; actor: string; item_id: string|null; type: EventType; summary: string };
type EventType =
  | 'item.created' | 'item.updated' | 'item.status_changed' | 'item.regression_override' | 'item.archived' | 'item.unarchived' | 'item.split'
  | 'link.added' | 'link.removed' | 'label.upserted'
  | 'plan.updated' | 'step.updated' | 'subagent.logged' | 'checks.updated' | 'check.updated'
  | 'human_review.declared' | 'human_review.updated' | 'human_review.removed'
  | 'claim.granted' | 'claim.rejected' | 'claim.released' | 'run.started' | 'run.ended'
  | 'run.parked' | 'run.resumed' | 'run.unpushed_handled' | 'service.restarted' | 'resource.declared' | 'resource.released' | 'resource.register_changed'
  | 'packet.submitted' | 'packet.stale' | 'packet.withdrawn' | 'review.decided' | 'epic.release_accepted'
  | 'question.asked' | 'question.answered' | 'question.withdrawn' | 'question.relayed' | 'question.relay_joined' | 'question.relay_attempted' | 'question.relay_discarded' | 'question.relay_acknowledged' | 'question.successor_reviewed' | 'owner_note.added' | 'note.added'
  | 'document.added' | 'commit.reported' | 'artifact.linked'
  | 'link.updated' | 'project.updated'
  | 'decision.published' | 'decision.confirmed' | 'decision.superseded' | 'decision.withdrawn'
  | 'decision.acknowledged'   // decision 38 (B44): the owner kept an agent's project decision without confirming it
  | 'agent_file.updated' | 'agent_file.reverted' | 'workflow.updated' | 'install.recorded'    // decision 29
  | 'agent_file.proposed' | 'agent_file.proposal_decided' | 'drift.detected' | 'drift.resolved'   // decision 30
  | 'project.created' | 'onboarding.started' | 'onboarding.finished' | 'onboarding.reviewed'    // decision 31
  | 'shared_part.saved' | 'shared.declared' | 'overlap.raised' | 'overlap.decided' | 'lease.taken' | 'lease.ended'
  | 'undeclared.held' | 'undeclared.decided' | 'radar.found' | 'radar.cleared'   // decision 36
  | 'branch.reported' | 'branch.discovered'    // decision 36, B40
  | 'run.status_updated' | 'run.activity'      // decision 42
  | 'run.park_expired'                         // decision 44
  | 'run.wait_flagged' | 'run.wait_cleared' | 'run.resume_ready'    // decision 45
  | 'run.finished_partly'                       // decision 61: a run exited with items left
  | 'run.activity_declared'                     // DKT-134: a declared phase and check-in (quiet: wakes no waiter)
  | 'run.check_in_overdue'                      // DKT-136: a declared check-in passed, once per check-in (Docket's own)
  | 'grant.confirmed' | 'grant.withdrawn' | 'grant.reserved' | 'grant.reconciled' | 'grant.choice_recorded' // DKT-36
  | 'item.producer_recorded' | 'review_move.filed' | 'review_move.decided';   // DKT-60 slice 1 (§5.17)

// Decision 36 (§5.15; BUILD_SPEC §5.21).
type SharedPartKind = 'table'|'model'|'endpoint'|'file'|'other';
type SharedPart = { key: string; kind: SharedPartKind; paths: string[]; single_writer: boolean; append_only: boolean; note: string|null;
  created_by: string; archived: boolean };            // created_by: 'owner' or the agent, e.g. 'claude · orca-w3'
type InFlightChange = { id: string; title: string; status: Status; change: 'add'|'change'|'remove'; note: string|null };
type DeclaredChange = { part: string; kind: SharedPartKind; change: 'add'|'change'|'remove'; note: string|null };
type Declaration = { item_id: string; state: 'declared'|'none'|'not_declared'; changes: DeclaredChange[];
  declared_by: string|null; declared_at: string|null };
type ContextShared = {
  declaration: { state: Declaration['state']; changes: DeclaredChange[] };
  overlapping: (InFlightChange & { part: string })[];   // other in-flight items declaring the item's parts
  in_flight: (InFlightChange & { part: string })[];     // up to 30 other in-flight declarations in the project
  leases: { part: string; held_until: string }[];        // leases the item holds
  radar: { with: string|null; branch: string; own_branch: string; files: string[] }[];   // with: the other item, or null for the main branch; branch: its branch; own_branch: this item's (B41)
  truncated: boolean };

type ToolError = { code: 'validation'|'conflict'|'not_found'|'forbidden'|'unavailable'|'internal'
    | 'seam_conflict'|'not_declared'|'lease_held'   // decision 36
    | 'design_review';   // decision 39
  message: string; details?: Record<string, unknown>; current?: unknown };
```

---

## 5. Tools

The format for each tool below:
- **Description:** the exact `description` string to register;
- **Input:** fields, where `?` means optional; `run_id?` and `idempotency_key?` are accepted by every mutating tool and not repeated;
- **Output** and **Errors**;
- notes, where needed.

### 5.1 Orientation

#### `whoami`
**Description:** "Check server identity, limits and time once per session."
- **Input:** none.
- **Output:** `{ client, session_id, server_version, server_time, limits: { page_max: 50, changes_max: 200, document_mcp_bytes: 26214400, text_limits: {...} }, live_window_s, stale_after_s, lease_s }`.

#### `list_projects`
**Description:** "List projects with item counts and keys."
- **Input:** none.
- **Output:** `{ projects: [{ key, name, counts: { open, ready_to_start, in_progress, review, blocked } }] }`.

### 5.2 Finding work

#### `search_items`
**Description:** "Find paginated items by project, text or filter. ready_to_start finds claimable work; resumable finds yours."
- **Input:** `project?`, `text?` (matches ID, title, description, labels and Jira key), `filter?`, `status?: Status[]`, `type?: Type[]`, `label?`, `epic?`, `include_archived?: boolean = true`, `fields?: string[]`, `agent_label?` (≤ 40, narrows `mine`; B3 resolution 2), `cursor?`, `limit?`.
- **Output:** `{ items: ItemSummary[], next_cursor }`. See the sort-order note below.
- **Errors:** `validation` (unknown filter or value).
- **Note on sort order:** `ready_to_start` sorts by priority, then by the number of items it would unblock (most first), then by ID. Every other filter sorts by priority, then `updated_at` ascending.
- **Note on `resumable`** (B7 resolution, PR #19): In progress with no lead. An **Epic** counts only if it has ever had a lead run (it was claimed, for example for an epic-level packet, then sent back or interrupted). Epic status is set by hand, so an epic stays In progress while its children are worked, and a literal rule would offer every active epic as resumable work. `claim_lead` still accepts any In progress item with no lead, so the owner can hand an epic to an agent deliberately.
- **Roadmap (DKT-292):** finding work never reorders the owner's roadmap. The global epic order is read-only to agents (§3.2); an agent picks within it and asks the owner to change it.
- **DKT-228:** `ready_to_start` omits a child whose epic has no held lead claim. The child waits for that epic to be claimed, even when both are Ready.
- **Note on `mine`:** items where an open lead run belongs to the caller's client and `agent_label`. Pass `agent_label` to narrow it; otherwise every run from the client matches.

#### `get_item`
**Description:** "Read an item. known returns changes; document_name reads planning text. Standard/full deliver notes and answers once."
- **Input:** `id`, `known?`, `view?: 'summary'|'standard'|'full' = 'standard'`, `fields?: string[]`, `document_name?` (textual planning or run brief document on this item), `document_offset?` (byte offset, default 0), `agent_label?` (used to attribute delivery), `coordinator_dispatch_id?` (required with the original `run_id` and matching `agent_label` when a coordinator reads another run's answer). The shipped description still says "planning text" to preserve the tool-list budget; no field or authentication rule changes.
- **Output:** full `{ item: Item, document_text?: { name, document_version_id, version_no, offset, content, next_offset }, token, known_rejected? }`; unchanged `{ unchanged: true, token }`; status-only delta `{ workflow_state, changed_tickets, token }`. The optional document content is bounded to 8,192 UTF-8 bytes; `next_offset: null` ends the document.
- **Estimate (DKT-365):** `item.estimate { build, review, land, set_by, set_at, baseline }` when set; the text shows one line under the facts, `estimate: build 1 h · review 0.5 h · land 0.5 h (by <label>)`, or `(re-estimated by <label>: review 1 h)` when it differs from the baseline.
- **Step details** (decision 33; §5.12): `standard` shows each step's `source` and `has_details`, rendered as `· details`, and never the details text, so its budget (§3.2) is unchanged; `full` adds `details_md` and `details_version` to every step and prints the details under it.
- **Errors:** `not_found` (item or named document), `validation` (document other than planning or run brief, non-text document or invalid offset).

#### `get_context`
**Description:** "Read item context. known returns changes; budget controls size."
- **Merge details (DKT-618).** On ordinary Done merge links, `get_context` blockers and `get_item` link references may include `merge_detail`. It gives `cleared_no_merge` or names an outstanding PR and the producer action. The original link reason stays separate.
- **Input:** `id`, `known?`, `budget?: 'small'|'medium'|'large' = 'medium'` (about 1k, 3k and 8k tokens).
- **Output:** full `{ context: ContextBundle, token, known_rejected? }`; unchanged `{ unchanged: true, token }`; status-only delta `{ workflow_state, changed_tickets, token }`. Full text renders the bundle in the BUILD_SPEC §5.15 priority order, with `…truncated; …` lines where it was cut.
- **Estimate (DKT-365):** `context.item.estimate` when set, rendered as the same one line as `get_item`, right under the type and status line, never cut.
- **DKT-227 pending proposals:** `context.pending_proposals?` is `{ total, rows: [{ id, summary, target }] }` for up to five pending agent-file or Workflow changes made from this item's runs. Each summary is a one-line file/reason/line-count/net-size preview; `target` opens the exact Agent Files proposal and the compact text prints that target. The section is budgeted after the current step; omitted rows get a count marker. Full proposed content stays on Agent Files.
- **Note (decision 29):** the bundle includes the project's Workflow notes (`ContextBundle.workflow`, §4; BUILD_SPEC §5.15 section 5), rendered as a `workflow:` section after the blockers and dependents, before the planning documents (the §5.15 order), with a `…truncated` line when cut. Shipped in B21 (tasks T151): the description above names "the project's workflow notes", in `mcp-copy.ts` and the snapshot too. The server returns `workflow: null` until T157 fills it.
- **Note (decision 33; B34):** the bundle includes the step to work on (`ContextBundle.current_step`: the step in state `current`, else the first `todo`; null when none is open) with its details, rendered as a `step:` section after the blockers and dependents, before the workflow notes (BUILD_SPEC §5.15 section 4b): a header line `step: wst_… <text> · <state> · source GF-123 · details v2`, then the details indented. They count in the budget; when they don't fit they're cut inline, followed by `…truncated; read it with get_step RCP-14 wst_…`, and when not even the header fits, a `…truncated; current step wst_… and its details; read it with get_step RCP-14 wst_…` line takes its place. The description is unchanged; the output schema gains the optional field (snapshot, B34).
- **Note (decision 36; B38; DKT-238):** the bundle gains `shared` (`ContextBundle.shared`, §4; §5.15; BUILD_SPEC §5.21 Context): the item's declaration, other in-flight items' declarations of the same parts, up to 30 other in-flight declarations in the project, the leases it holds and radar findings, rendered as a `shared:` section after the Workflow notes, before the planning documents, and counted in the budget. An undeclared ticket reads `shared: not declared; next shaping step: declare_shared_changes GF-1 (or none)`; if that section is cut, its truncation marker still names the next step. Optional and absent until B39 (T183) fills it; the description is unchanged.
- **Note (decision 57; B73):** while the item has an open blocker the bundle gains `wait_kind: { kind, text }`, one line under `blocked_by:`: `wait_kind: queued · Starts after RCP-12`, or `wait_kind: blocked · RCP-9 has no next step: nobody has shaped or assigned it`, or Held with the decision. It's display only: any open blocker still refuses `claim_lead`, and `blocked`, `blocked_by` and `search_items` `blocked` keep meaning "has an open blocker". Never cut.
- **Note (decision 58; B74):** a ticket with known gaps gains `known_gaps: { gaps: [{ n, gap, settled }], open, approved: { decision_id, at } | null }`, rendered right under the acceptance criteria as `known gaps to shape (2 open · approved by the owner dec_…; record how each was settled with update_item known_gaps):` and one `  1. <gap> · open` or `  1. <gap> · settled: <how>` line each. Never cut. `get_item` shows the same list as `known gaps (2 open · not approved):`.
- **Note (decision 67; B84):** on an epic's Release while other tickets remain open, the bundle gains `release_hold: { epic, left, waiting_on, open_bugs }`, rendered right after known gaps as `release held: the Release of GF-1 waits for 3 tickets to finish: GF-20, GF-21, GF-22; Review and Done are refused until each is settled`, with the open bugs and ways forward named. Never cut. Absent on other types and when nothing in its epic remains open.
- **Note (DKT-60 FR-405; DKT-88):** on an epic In progress or in Review with tickets added after it started, the bundle gains `midflight` (`shared/src/midflight.ts` `EpicMidflight`: each ticket's `reason`, `note`, `reason_default` and `self_readied`, and `unclassified`), rendered after the release hold as `mid-flight: 3 tickets added since it started · 1 without a reason, holding the Release:` and one `- GF-9 ready · planning_miss: <note>` line each (at most 10, then `+N more`); a default reads `known_gap (default; confirm or change it): <note>`, a ticket without one `no reason yet; set it with update_item midflight_reason and midflight_note`, and a self-readied one adds `· readied by its creator <label>, not yet acknowledged by the owner`. On a ticket added mid-flight, the one line `mid-flight: added after its epic started · <reason>: <note>`. Never cut.
- **Note (DKT-60 FR-405; DKT-89):** on an epic, the bundle gains `postmortem` (`shared/src/postmortem.ts` `EpicPostmortem`), rendered after the mid-flight lines and never cut: while the epic is started and it isn't written, `postmortem: not written yet; record it after Done (update_item { id: GF-1, postmortem } in the Release run; {} when there is nothing to report)`; once written, `postmortem by <who> · mid-flight: 2 planning miss, 1 known gap · coverage gaps 1 · signals: partial exits 2, parked hours 3.5`, one `- lesson 1 [plan; seams, sizing] note: <text> (evidence GF-9) · recurring, also in GF-1` line per lesson (a project lesson reads `project afp_… pending`, its proposal's current state), `answers: GF-9 lesson 1; GF-10: <reason>`, and while any planning miss is neither named in a lesson's evidence nor answered, `not answered after Done: GF-11 (…)`. A lesson recurs when its evidence names an earlier epic of the project that kept lessons. The mid-flight counts and planning misses are the live record's while the epic is started, else as stored.
- **Note (DKT-153; BUILD_SPEC §5.52):** on an Inbox or Planning epic whose planning the owner requested, the bundle gains `planning_request` (`shared/src/epic-planning.ts` `PlanningRequest`: `{ by: 'owner', at, note, picked_up_by, picked_up_at }`), rendered after the postmortem and never cut: `planning request: the owner asked 2h ago; waiting for a producer to claim_lead GF-3 · note: <note>` while it waits, `planning request: picked up by gf-3-producer 1h ago` once a producer claimed the epic. A withdrawn request is left out.
- **Planning after DKT-265:** `planning_steps` carries the four evidence milestones and incomplete reasons; `workflow_state` carries the Planning phase, substatus, next owner and next action. `get_item`, `get_context`, paginated `search_items` and capped `get_digest` use that one computed state. The separate `planning_substatus` output is retired.
- **Note (decision 61; B78):** while the last lead's partial exit waits on the producer, the bundle gains `finished_partly: { run_id, label, via, at, left: ExitLeft[] }`, rendered after the known gaps as `finished partly: 1 item left by w3 (finish 10:40Z); settle each before closing as Done:` and one `  1. <text> · why: <why> · needs: <needs> · GF-14` line each. Never cut.
- **Note (decision 45; B54):** the bundle gains `wait` (the parked lead's `WaitCard`) and `waiting_runs` (`{ total, rows: [{ item_id, run_id, label, waited_since, via }] }`, at most 5: the parked runs this item would free, directly or through a chain). Both travel with the unresolved blockers and are never cut.
- **Questions (DKT-649):** `context.item.open_question` and, when more than one is present, `context.item.questions`, as in `get_item` ([DKT-649](#dkt649)). The answers it shows are given, as in `get_item`. On a small budget, questions without an answer for this agent go first (the last first, never the most urgent), then outcome and acceptance, then the newest answers; an answer is never cut in half. What is cut stays unread and `truncated_sections` says so: `2 ready answers and 1 more question; read them with get_item GF-14`. `known` never hides a ready answer: it comes in the changes-only reply, in full (DKT-571).
- **Answers on an epic's tickets (DKT-570):** an epic's context adds the decisions from answers on its tickets as the last section, filled only while there is room; what doesn't fit says `N decisions from answers on its tickets…; read them with list_decisions in_scope_of GF-1`. Ten of them take about 550 tokens (55 each); a small budget shows what fits after every other section.
- **Errors:** `not_found`.

#### `dependency_subgraph`
**Description:** "Show what blocks an item and what it blocks, with status and planned dates. delay_days shows what a slip would push."
- **Input:** `id`, `depth?: 1–5 = 2`, `direction?: 'up'|'down'|'both' = 'both'`, `delay_days?: number`.
- **Output:** `{ nodes: [{ id, title, status, blocked, planned_start, planned_end, date_source: 'entered'|'none', effort }], edges: [{ from, to, type: 'blocks' }], cycles: string[][], at_risk: [{ id, reason }] }`. `at_risk` lists items whose `planned_start` falls before a blocker's `planned_end`, after applying `delay_days` to the root.

#### `deferred_reviews`
**Description:** "List human review checks the owner deferred, with any follow-up ticket. For cleanup."
- **Input:** `project?`, `cursor?`, `limit?`.
- **Output:** `{ items: [{ item_id, title, hr_item_id, text, note, deferred_at, follow_up: { id, status }|null, moved_to?: { item_id, hr_item_id, reason } }], next_cursor }`. A moved item is not verified at its source. An old bare deferral has neither a transfer nor a follow-up; the producer can propose a home and the owner places it.

#### `get_changes`
**Description:** "Read changes or wait: until production:sha[:seen] or decision:item[:ref]. wait_s holds briefly."
- **Input:** `cursor?`, `project?`, `item_id?`, `types?: EventType[]`, `limit?: ≤200 = 100`, `wait_s?: 1–45`, `until?: 'production:<40-hex-sha>[:<seen-server-commit>]'|'decision:<item-id>[:<decision-ref>]'` (DKT-390). A condition cannot also filter change events.
- **Output:** `{ events: EventRow[], next_cursor, wait_result? }`. With no cursor or condition: `{ events: [], next_cursor: <latest> }`. A condition returns empty events and `wait_result: 'changed|timeout server_commit=<sha> linear_main=yes|no|unknown'` or `wait_result: 'changed|timeout decision_ref=<id>'`.
- **Prospective Orca audit detail (DKT-191):** the first post-cutover ingest stores a durable `cutover_seq`. Current freshness comes from `runs.resource_observation`, not the event feed. Category changes retain full bounded detail for at least 14 days, then one per-run summary anchor remains; quiet renewals append no event. Pre-cutover events never change. An unfiltered page omits the quiet types in `QUIET_EVENT_TYPES` (`sync.ingested`, `update.requested`, `update.canceled`, `update.finished`, `run.activity_declared`); explicit `types` subscriptions receive retained matching events. A supplied cursor at or below the global `pruned_through_seq` returns no page and `validation` with `details: { kind: 'cursor_gap', cursor, pruned_through_seq, cutover_seq, latest_cursor }`. A complete replay is impossible: reread current item/run state and begin without a cursor. The conservative gap applies regardless of filters. A summary row is historical attribution, never current custody evidence.
- **Waiting** (decision 40): with `cursor` and `wait_s`, the call holds until a matching event exists or `wait_s` passes, then answers as usual (no events at the timeout). Without a cursor it answers at once. The cap of 45 s is below the shortest client limit measured: Claude Code 2.1.326 drops an HTTP tool call at 60 s (§11). Agents that can run a shell use `docket-wait` instead, which has no such limit.
- **`GET /agent/changes/wait`** (decision 40): the long-poll behind `docket-wait`, with the same Host and Origin guards and trust-mode auth as `/mcp`. Query: `cursor?`, `project?`, `item_id?`, `types?` (comma-separated), `timeout_s?: 0–300 = 60`, `limit?: ≤200 = 20`, `format?: json|text = json`. It answers as soon as a matching event exists, or at the timeout with no events and the same cursor. A commit wakes all waiters with one query, matched in memory, and one shared timer catches writes from another process. A client that disconnects is released; during shutdown waiters get 503. JSON: `{ status: 'changed'|'timeout', next_cursor, events: EventRow[] }`. Text: `changed cursor=813 events=2`, then one `<cursor> <item|-> <type> <summary>` line per event.
- **Conditional waits (DKT-390, DKT-747):** the same route also accepts exactly one of `until_production=<40-hex-sha>` with optional `since_commit=<40-hex-sha>`, or `until_decision=<item-id>` with optional `decision_ref=<pinned-id>` and `run=<run-id>`. Cursor and event filters cannot be combined with a condition. `run` requires a decision wait, a live MCP session ID in the request header, and a stored run bound to that session, client and item; a mismatch returns 403 without revealing another run's answer. Production returns the running `release.json` commit immediately on the first request, on an exact target match, or when it differs from `since_commit`; otherwise it holds until timeout or restart. This server result is a version change, not ancestry proof. It also returns `linear_main=yes|no|unknown` from synced merged PR positions for the explicitly labelled fallback. A decision wait pins the current open question or packet (or the latest decided one), returns its reference even on timeout, and returns `changed` only when that reference is answered or decided; a question counts as answered once its answer is ready for the agent ([DKT-650](#dkt650)). With a run, an item reference `<item-id>_<seq>` changes when an unread answer that caller may receive becomes ready, even if another run's needed question stays open. The run also wakes for its own discussion or when the owner puts off its last needed question after the pinned sequence. Without a run, the legacy item-wide reference changes once every needed question is answered and its answers are ready, or the owner sent answers or started a discussion after its sequence. A withdrawn reference conflicts. Both predicates recheck state after waking; a reconnect sends the prior commit or reference and cannot miss a completed condition. Text returns `changed|timeout server_commit=<sha> linear_main=<value>` or `changed|timeout decision_ref=<id>`; JSON carries the equivalent fields. Closed requests get 503 and disconnected clients release their waiters.
- **`docket-wait --decision <item> [--decision-ref <ref>] [--run <run-id>]` (DKT-390, DKT-747):** the installed shell helpers use the conditional route until their total timeout. `--run` or `DOCKET_RUN_ID` identifies the authenticated caller for an item wait; the helpers recover its private session and send only the session ID, not its run credential. Without a run, item-wide behavior remains. Transient MCP recovery failures, including HTTP 5xx, retry within the original deadline with the same cursor or reference. Authorization denials stop the helper with exit 1. Decision waits keep the pinned reference across reconnects, and `--decision-ref` resumes a separate invocation. Exit codes remain 0 proved, 2 total timeout, 1 error. The legacy production ancestry wait remains available for deployment operations, never as a ticket or epic close gate.
- **Host promotion routes (DKT-262, DKT-270, revised by DKT-637):** `GET /agent/promote-config?epic=<id>&event_cursor=<seq>` resolves the exact owner `epic.release_accepted` event to its accept decision. It serves a new command only when that acceptance has a promotion row from an explicit `Production updates: agents` choice, the accepted packet is current, and the epic is not canceled or pinned. Owner mode, including a missing notes line, creates no row and serves no command. It returns the reviewed full `accepted_commit` for code releases; a legacy short SHA resolves only when exactly one recorded full epic or child commit matches. New opted-in code-release packets require a full SHA before acceptance. A stale acceptance returns `state: 'stale'` and null commands. `POST /agent/promote-result` accepts only a `promote` receipt; a `smoke` receipt is refused. A started deployment's receipt is accepted despite a later status, packet, pin or project-switch change. Both routes require the configured `x-docket-host-capability` of at least 32 characters, even in local trust; agent credentials are refused. The host capability also authorizes the runner's `/agent/changes/wait` long poll in protected mode. The POST is run-less and system-attributed; exact settled receipt replay is a no-op, and a failed attempt cannot be retried automatically. `epic.release_accepted` is still emitted once by the owner review decision transaction so other consumers can wake. A failed deploy opens one separate Bug without reopening or holding the epic.
- **Named review environment sync (DKT-373):** A GitHub source setting lists each connected project's non-`merge` Review environment. A collector with `github_deployments: true` in `/api/bootstrap.sync_capabilities` may post a `kind: deployment` record with `key: deployment:<repo>#<id>`, `repo`, `environment`, positive `deployment_id`, exact 40-character `sha`, and `status_at` from the latest successful GitHub deployment status. Older helpers omit it; updated helpers omit it for older servers. The server accepts a receipt only for the project's configured environment and a resulting-main PR on the same default branch; it stores an observed deploy artifact on each included ticket and reconciles its status. Agent-linked artifacts do not satisfy `reached_review_env`. The exact Gameflow Workflow line is `- Review environment: gameflow-dev`.
- **Retention preflight/postflight:** `get_changes { wait_s }` and `/agent/changes/wait` check the original cursor before waiting and again after wake or timeout. A pruned cursor returns the same structured `validation`/`cursor_gap` error; the HTTP route uses status 400 and, with `format=text`, a `validation kind=cursor_gap ...` line. It never reports a timeout for a cursor compacted during the wait. `docket-wait` exits 1 on that HTTP error.
- **Damaged lifecycle marker:** retention and new cutover fail closed. Change reads recover the largest pruning watermark and cutover sequence from retained audit maintenance events once per process. Cursors at or below that watermark still return `cursor_gap`; later cursors continue normally over retained events. If no committed maintenance event exists, no pruning is proven and the feed remains readable. A no-marker read caches cutover presence per database handle to avoid repeated historical scans; a marker created or observed by that handle invalidates the cached absence.
- **`docket-wait`** (`.sh` and `.ps1`, BUILD_SPEC §5.17): `--cursor N --project KEY --item ID --types a,b --timeout SECONDS --url URL`. It blocks, retries through a Docket restart, prints the text above, and exits 0 (changed), 2 (timed out) or 1 (error).

For a built-in code-release Epic, a resolved review with at least one current approval refuses acceptance if that approval packet has no unique full SHA. The transaction writes no decision, `epic.release_accepted` event or promotion row and asks for a fresh full-SHA packet. A valid legacy short SHA is resolved at approval and included in the acceptance event, so later commit reports cannot change `accepted_commit` for that approval.

#### `get_digest`
**Description:** "Project digest. known or cursor returns changes."
- **Input:** `project`, `cursor?`, `known?`, plus `run_id?`.
- **DKT-227 owner targets:** routed `owner.rows[]` and `problems.rows[]` carry optional `target` routes to the full content. Compact owner lines print the target, and agent-file/governance proposals retain a longer bounded summary before it. The text stays within the digest's 4,000-character budget; full Markdown remains on Agent Files.
- **Owner agreement (DKT-296):** `owner` uses the same computed global owner actions as Needs You, including an open owner form in another project scope. Producer-session claims are run custody (`runs.rows[].producer_session?`), never extra owner rows. The optional run annotation names the recorded producer-session claim without granting owner authority.
- **While the owner has the project paused (decision 53):** `paused` is one plain line, `next_work`, `bottlenecks` and `ready` are empty, and problems whose fix is to start or resume work are left out.
- **`agent_files_update?`** (decision 56): on a full snapshot only, while the project's installed files are behind. A coordinator takes the update first, as one small PR.
- **`admission?`, `workflow?`, `workflow_default_update?`** (DKT-60 FR-408, FR-202, FR-209; §5.18): one line each, at the top of the text. `admission` names each run limit's source and the epic's active runs (`admission: 4 per epic (Workflow notes) · 4 global (config) · DKT-3 2 active`), on every digest once DKT-91 lands. `workflow` (full snapshots) says the project works from Docket's default notes, with owner-only switches until the owner approves the kit (`RCP has no Workflow notes; agents use Docket's default 1.0, with owner-only switches until the owner approves the kit (Problems)`), or that its notes aren't based on the default (`GF's notes aren't based on Docket's default; reconciliation GF-12`, or `no reconciliation ticket yet`) (DKT-75). `workflow_default_update` (full snapshots) tells the producer the default notes are newer than the ones the project's notes were based on (`Docket default 1.1 is out; RCP's notes are based on 1.0: propose only its change (propose_agent_file_change file workflow)`), or the starter constitution is newer than the one its constitution on main names (`starter 1.1.0 is out; RCP's constitution (docs/CONSTITUTION.md) is based on 1.0.0: take it in by an amendment PR`), joined by ` · ` (DKT-75). Owner rows (`owner` section) add `self_readied` (a ticket added mid-flight and readied by its creator; DKT-88). DKT-340 removes the `relayed_decision` owner row: relayed instructions remain decision records, while explicit governance proposals still route as owner actions.
- **`next_to_start`** (DKT-301 FR-005; BUILD_SPEC §5.65): `{ id, rank, reason } | null`, on every digest, the one advisory suggestion of the roadmap selector for this project's filtered view of the global order: the first ranked epic that is open, unarchived, in an unpaused project, not held by an owner pin, with no recorded producer or lead, no unresolved blocker and no open owner question, whose workflow next actor is the producer in Planning or Build. `rank` is the global rank, never renumbered by the project filter; `reason` is `needs a producer`; `null` is an explicit none. It is the value Needs You carries for the same scope (`GET /api/needs-you` `next_to_start`), read from the same selector, never a second algorithm. Read-only: nothing is dispatched, the agent cannot change the rank, and it is never an owner row or count. Text: one line after `admission`, `next to start: DKT-3 · rank 5 · needs a producer` or `next to start: none`.
- **`unshaped_epics?`** (decision 58; B74): epics already In progress or in Review with Inbox or Planning tickets, `{ total, rows: [{ id, title, unshaped: string[] }] }`, at most 3 rows, after `bottlenecks`: a quiet flag for the producer, never a refusal. With `cursor`, only epics whose own events or those of their unshaped tickets came after it. Text: `started unshaped 1:` then `- GF-1 started with 2 unshaped: GF-3, GF-5 · <title>`. Absent when none.
- **`release_bugs?`** (decision 67): open epics with open bugs, `{ total, rows: [{ epic, release, bugs: string[] }] }`, at most 3 rows, by priority, after `bottlenecks`. `release` is the epic's closing ticket. With `cursor`, only epics whose own events, Release or bugs came after it. Absent when no epic has an open bug.
- **`finished_partly?`** (decision 61; B78): lead runs whose partial exit nobody has acted on yet, newest first, `{ total, rows: [{ item_id, title, run_id, label, producer?, via, at, left: ExitLeft[] }] }`, at most 4 rows, first in the text. On every digest, with or without `cursor`, until someone acts on the ticket after the exit: edits its acceptance criteria or splits it, links it, claims it, asks the owner on it or its epic, adds a note, or the owner closes it. Text: `finished partly 1:` then `- GF-12 1 left · w3 · producer orca · <text> (why: <why>; needs: <needs> GF-14)`, two items a row and `+N more`. Absent when none.
- **`untriaged_epics?`** (decision 62; B79; BUILD_SPEC §5.45): epics In progress or in Review holding tickets added after they started that are still in Inbox, `{ total, rows: [{ id, title, untriaged: [{ id, type }] }] }`, at most 3 rows, after `finished_partly`: the producer triages them (a bug to Ready in this epic or to the epic it belongs in, after a read-only reproduction; a story to the owner: add, defer or drop). With `cursor`, only epics whose own events or those of their untriaged tickets came after it. Text: `added mid-flight 1:` then `- GF-1 added since this epic started: 2 untriaged: GF-9 bug, GF-10 story · <title>`. Absent when none.
- **`needs_shaping?`** (decision 65; B82): tickets in Inbox or Planning that an agent created unshaped, or that the owner asked a planner to shape, and that still lack an outcome, acceptance or their shared changes declaration, `{ total, rows: [{ id, title, epic, missing, asked_by, note }] }`, at most 5 rows, highest priority first, after `unshaped_epics` and `finished_partly`. The producer gives each to a planner. It is listed while the project is paused too: shaping isn't starting work. With `cursor`, only tickets whose events came after it. Text: `needs shaping 2:` then `- GF-12 in GF-3 · no outcome and shared changes not declared · the owner asked: Check the export story · <title>`. Absent when none.
- **`planning_requested?`** (DKT-153; BUILD_SPEC §5.52): Inbox or Planning epics whose planning the owner requested with *Start planning*, `{ total, rows: [{ id, title, at, note, picked_up_by? }] }`, at most 3 rows, waiting ones first, then by priority, after `finished_partly`. A producer claims the epic with `claim_lead`, which picks the request up; `picked_up_by` then names it. Docket starts no agent: coordinators act on it. Listed while the project is paused too. With `cursor`, only epics whose events came after it. Text: `planning requested 1:` then `- GF-3 waits for a producer since 2h ago: claim_lead GF-3 · note: Start with the import · <title>`, or `- GF-3 picked up by gf-3-producer · <title>`. Absent when none.
- **`cross_epic_links?`** (DKT-235): existing `blocks` links between tickets in different epics, `{ total, rows: [{ link_id, from, to, from_epic, to_epic }] }`, at most 3 rows. With `cursor`, only links touching a changed ticket or epic appear. Text names both tickets and epics, then says to link the epics or move the tickets into the same epic. This is producer-facing information, not an owner action. Absent when none.
- **`producer_notes?`** (DKT-114 FR-004; DKT-121): only notes explicitly sent with `add_note { to: 'producer' }`, `{ total, rows: [{ item_id, title, text, at }] }`, newest first, at most 4 rows. `item_id` is the ticket route; title and text are each bounded to 44 characters. With a cursor, only notes added after it appear; unrelated changes on the same ticket do not repeat old notes. These notes emit `producer_note.added`, so `get_changes` and `docket-wait --types producer_note.added` exclude ordinary `note.added` events. Absent when none.
- **Output:** `{ unchanged?, project?, token, known_rejected?, paused?, agent_files_update?, admission?, workflow?, workflow_default_update?, unshaped_epics?, finished_partly?, untriaged_epics?, release_bugs?, needs_shaping?, inferred_types?, resource_inventory?, producer_notes?, planning_requested?, cross_epic_links?, workflow_state?, cursor, since, next_to_start, next_work, bottlenecks, ready, runs, blocked, owner, problems, leases, conflicts, changed }`. `inferred_types` counts open tickets still marked as inferred from Story or Task. `cursor` is the current change cursor; `since` is the cursor passed, or null. Each section is `{ total, rows }`, with at most `next_work` 5, `bottlenecks` 3, `ready` 8, `runs` 8, `blocked` 5, `owner` 6, `problems` 4, `leases` 4, `conflicts` 4, `producer_notes` 4, `planning_requested` 3, `changed` 6 rows: `next_work` `{ id, title, priority, unlocks, reason }` (Startable tickets by priority, tickets transitively unlocked, then age); `bottlenecks` `{ id, title, status, unlocks, next }` (unowned Inbox or Planning tickets holding up real work; decision 48, BUILD_SPEC §5.30); `ready` `{ id, title, priority, unblocks }`; `runs` `{ item_id, run_id, state, label, resume_ready, waiting }` (open runs, stale and parked first); `blocked` `{ id, title, priority, unblocks, blocked_by, wait, why? }` (decision 57: every open ticket with an open blocker; `wait` is `queued`, `blocked` or `held`, Blocked first, then Held, then Queued; `why` is the plain reason for Blocked or Held, absent for Queued, and its text line reads `RCP-22 p2 blocked unblocks 0 by RCP-12 · RCP-12 was canceled, so it never clears · Export`); `owner` `{ kind, item_id, text }`; `problems` `{ id, kind, item_id, fix }` (those an agent can act on); `leases` `{ part, item_id, until }`; `conflicts` `{ items, parts, outcome }`; `changed` `{ cursor, item_id, type }`, newest first.
- **Known response:** `{ unchanged: true, token }` is the one-line current-token result. Older tokens reuse `cursor` filtering; an invalid token yields the full output with `known_rejected`.
- **Parked rows (decision 45):** `wait: { since, next, flags, held_by?, relay? }`, the card's short form. `held_by` (`{ decision_id, title }`, decision 48) names the active owner decision the park reason cites; such a run doesn't escalate and resumes when the owner lifts it. `relay` appears once it can resume and names the same run and dispatch. A row with `resume_ready` sorts first. Docket can't deliver it: the coordinator relays it.
- **With `cursor`:** each section keeps only items that events after it touched, and `changed` lists those events.
- **Text rendering:** a header (`Digest GF · cursor 812`), then each non-empty section as `ready 42:` with one `- ` line per row and `  +34 more` when it holds more. The text never exceeds 4,000 characters (1,000 tokens): past that, rows drop from the last section, and `+N more` still counts them. Run IDs are in `structuredContent` only.
- **Read-only.**
- **Errors:** `not_found` (project), `validation` (a cursor that isn't a change cursor).

### 5.3 Creating and editing items

#### `create_item`
**Description:** "Create an Inbox or Planning item. Pass outcome_md, acceptance and shared or it Needs shaping. Implementation and Bug need estimate before Ready. split_from uses 1-based acceptance positions. A late epic ticket lands in Inbox."
- **Input:** `project`, `type`, `title`, `description_md?`, `outcome_md?`, `acceptance?: string[]`, `priority?: 1|2|3` (default 2, or the original's in a split), `epic?` (an Epic in the same project), `labels?: string[]` (created if missing), `status?: 'inbox'|'planning' = 'inbox'`, `planned_start?`, `planned_end?`, `effort?: number ≥ 0`, `estimate?: { build, review, land }` (DKT-365, below), `blocked_by?: string[]` (creates `blocks` links; cycle-checked), `split_from?` (decision 48, below), `shared?: string[] | 'none'` (decision 65, below), `rollout?` (Implementation only, for a shared-environment rollout).
- **Output:** `{ item: ItemSummary }`.
- **Mid-flight** (DKT-60 FR-307; §5.18): an agent's ticket created in an epic that has started is stored in Inbox for triage, whatever `status` says, and the reply says "added mid-flight: stored in Inbox for triage". The owner's create isn't changed.
- **Errors:** `validation` (bad epic, wrong project, cycle, limits, or `blocked_by` crossing two ticket epics as in `link_items`), `not_found` (project).
- **Splitting a ticket** (decision 48; BUILD_SPEC §5.33): `split_from: { id, expected_version, move: number[], copy?: number[], relation: 'after_original'|'before_original'|'none', also?: [{ kind: 'blocker'|'part'|'step', id, copy? }], coordinator? }`.
  - A legacy blocker from a ticket in another epic stays on the original ticket; a split never copies or moves that link onto the new ticket. If it was the only selected part, the split is refused. The result warns when other parts split without it.
  - The rest of the call describes the new ticket, in the original's project. It keeps the original's epic, labels and priority unless `priority` is given. `labels`, `blocked_by` and `acceptance` can't be combined with it.
  - `move` and `copy` are 1-based positions in `get_item`'s `acceptance`. Anything not moved stays, and the original must keep at least one.
  - `after_original`: the new ticket depends on the original. `before_original`: the original depends on it.
  - `also[].id` is the blocker's item ID, the part's key or the step's ID.
  - A claimed ticket: only its lead's run, its coordinator (name it in `coordinator`) or the owner, else `forbidden`. A stale `expected_version` is `conflict`. The step a live run is on can't move.
  - A parked run stops waiting on a blocker that moved off its ticket; if none is left, it can resume.
  - An open packet is marked out of date if criteria moved. `get_item` then shows `split_from` and `split_into`.
- **Arriving shaped** (decision 65; BUILD_SPEC §5.44): `shared` declares the ticket's shared changes in the same call: up to 50 part keys, each declared as a `change` (a key that isn't registered is registered with it, as `new_parts` would), or `'none'`. It is `declare_shared_changes` with defaults; members, `add` or `remove`, notes and design impact go through that tool. In a split, the keys join the parts `also` carries, and `'none'` with carried parts is `validation`.
  - **Needs shaping.** A non-Epic ticket an agent creates (or splits) without an outcome, at least one acceptance criterion and its shared changes declared is marked **Needs shaping**: the result's `item.needs_shaping` is `{ missing: ('outcome'|'acceptance'|'shared_changes')[], asked_by: 'agent', by, at, note: null }`, and the text adds `  needs shaping: no outcome and shared changes not declared · shape it: …`. It shows on the ticket, the epic, the map and the producer's `get_digest`, until it is shaped or Ready. The owner's tickets aren't marked on creation.
  - It adds no gate: Ready needs the declaration (decision 36), approved known gaps (decision 58), a Bug regression declaration (DKT-328) and, for Implementation and Bug, an estimate (DKT-365).
- **Estimate (DKT-365; BUILD_SPEC §5.69):** `estimate?: { build, review, land }`, elapsed hours per phase, each 0 to 40 in 0.25 steps (the schema is lean: other values return `validation` naming the rule). Docket records who set it and when. A gated Implementation or Bug ticket cannot move to Ready without one.

#### `update_item`
**Description:** "Edit with expected_version. known_gaps: append in progress/review with reason and settlement_plan; earlier gaps only settle. Other fields patch."
- **Same-call epic move (DKT-356):** `epic` and `midflight_reason` with `midflight_note` may be sent together. The reason is checked against the target epic after the move and its join event, in the same transaction; an ineligible target refuses the whole update.
- **Input:** `id`, `expected_version`, and any of `title`, `description_md`, `outcome_md`, `acceptance`, `owner_steps`, `owner_steps_reason`, `priority`, `epic` (`null` clears it), `labels` (replaces the set), `add_labels`, `remove_labels`, `planned_start`, `planned_end` (`null` clears), `effort` (`null` clears), `estimate` (DKT-365: replaces all three phases), `known_gaps` (decision 58: up to 6 of `{ gap, reason?, settlement_plan?, settled? }`; see below), `type` (clears an inferred mark), `rollout` (Implementation only), `producer` (Epic only, ≤ 40; DKT-60, §5.17; the owner clears it on the epic page), `move_acceptance: { lines: number[], to }` (DKT-60, §5.17), `midflight_reason` and `midflight_note` (≤ 500; DKT-60, §5.18), `postmortem` (Epic only; DKT-60, §5.18). Fields you leave out are unchanged (§3.3).
- **Output:** `{ item: ItemSummary }`.
- **`known_gaps`** (decision 58; BUILD_SPEC §5.41): up to 6 of `{ gap (≤ 200), reason? (≤ 500), settlement_plan? (≤ 500), settled? (≤ 500) }`. Inbox or Planning replaces the list; changing a gap clears approval. Ready permits settlement only. In progress or Review, the active lead or its child run may append one or more open gaps in one call, each with nonblank `reason` and `settlement_plan` and no `settled`; send all earlier gaps unchanged and in order. Earlier entries may only gain `settled`. Each append is attributed in activity and is not owner-approved. Historical list approval normalizes to each original gap; appending preserves those approvals but the whole list is no longer approved. New gaps cannot inherit a Bug no-test exception. `[]` clears gaps only in Inbox or Planning.
- **Bug regression exception (DKT-328; BUILD_SPEC §5.66):** a Bug with no feasible automated test records one open known gap exactly as `no automated test: <reason>; process fix: <fix>`. The existing owner approval for open gaps accepts this exception. A settled or unapproved gap does not replace the regression test at Ready or Done.
- **Types and rollout** (decision 67; BUILD_SPEC §5.47): `type` chooses Epic, Exploration, Design, Implementation, Bug or Release; an Epic, and a legacy Release ticket while its epic is open, cannot be retyped. Since DKT-151 an epic gets no Release ticket and releases on itself: `create_item` with type Release, or `update_item` retyping a ticket to Release, is refused with `validation` (`details: { fields: { type }, ways_forward: ['epic_release_tab', 'rollout_implementation'] }`), naming the epic's Release tab and an Implementation ticket with `rollout: true`. `rollout` marks an Implementation ticket that changes a shared environment other tickets depend on. Story and Task inputs are accepted temporarily, stored as inferred Implementation, and named in the reply.
- **Acceptance set at Ready** (DKT-60 FR-109, FR-110; §5.17): an agent's `acceptance` that drops or rewords a line stored when the ticket moved to Ready is refused with `acceptance_protected`; adding and reordering lines pass. `move_acceptance` moves those lines (1-based positions, as `get_item` shows them) and their snapshot to another open ticket in the project.
- **`producer`** (DKT-60 FR-112; §5.17): on an Epic, records you as its producer, with the time and your session.
- **Mid-flight reason and postmortem** (DKT-60 FR-401, FR-403; §5.18): `midflight_reason` (`known_gap`, `new_scope`, `external`, `planning_miss` or `defect`) with a required `midflight_note` says why a ticket joined its epic after it started. `postmortem: { lessons?, answers? }` is the epic's record, set by the producer in the Release run. A reason is refused with `validation` when the ticket wasn't added to its epic after it started, without a note, for `known_gap` when the note cites no other ticket key, decision ID or known-gap text in the epic, and for an agent's `new_scope` without the owner on record (the owner created the ticket, an answered question on it or its epic, or an active owner decision cited in the note). Its own event, `item.midflight_reason_set`; sending only these fields writes no `item.updated`. `postmortem` (DKT-89) replaces the epic's whole postmortem with its own event, `item.postmortem_set` (undoable by the owner), and doesn't change the epic's version. It is refused with `validation` on anything but an Epic, for more than 5 lessons ("An epic keeps at most 5 lessons; merge or drop one."), a `cause_step` or tag outside its list (or a tag twice), `other` whose text gives no reason (a sentence such as "because none of the steps covers …"), a `project` lesson without `proposal_id` or whose proposal is not an agent-file proposal (`afp_…`) or ticket in the epic's project, a `note` with a `proposal_id`, evidence keys not in the project, and an answer whose `item` isn't one of the epic's `planning_miss` tickets, that is repeated, that has both or neither of `lesson` and `reason`, or whose `lesson` doesn't exist. While the epic is Done/`postmortem_pending`, its producer may record or complete the postmortem through its live epic run; Docket applies the resulting workflow transition to `released`. After `released` or Canceled, agent edits are refused with `forbidden`; the owner's (`PATCH /api/items/:id`) remains allowed. The same applies in `apply_batch`.
- **Errors:** `conflict` (version; or another producer is recorded and live), `validation` (including an `epic` move that would make existing ticket blockers cross epics, with `details.links` listing each link and the two ways forward), `acceptance_protected`.

**Estimate (DKT-365; BUILD_SPEC §5.69):** `estimate: { build, review, land }` replaces the estimate, with the same rule as `create_item`, and records who changed it and when. The estimate in force at the first Ready stays as the baseline; reads show a later change beside it as a re-estimate. It is not a readiness or scope field: changing it never makes a readiness or scope pass stale.

**Upcoming owner steps (DKT-206; BUILD_SPEC §5.68):** `owner_steps` contains up to 12 future owner actions with a kind (`host_install`, `release_review`, `owner_decision`, `epic_ready`), target and text. Inbox and Planning may replace the list. After Planning, an update must keep earlier entries unchanged and append only with `owner_steps_reason`; closed items refuse changes. The server stores actor and time on each declaration. Reads also derive a release review from a declared human review item, an owner decision from an open question, and Epic Ready from a Planning Epic. A registered change under `tools/docket-sync`, `tools/docket-relay`, or `tools/docket-promote` must have a matching `host_install` declaration before independent readiness passes or Ready. `get_item` returns the full current list; `get_context` shows a bounded preview and total. Upcoming steps do not enter Needs You until they become real asks.

**Owner-step grant (DKT-352):** The owner-only `POST /api/items/:id/owner-steps/preapprove` takes only `kind: host_install`, one of the three Docket helper-root targets and `declared_at` from the current Overview row. It rejects all other client grant fields. The server verifies that the row is an explicit, current declaration on a Ready or In progress DKT item backed by its registered shared change, then records an `owner_step.preapproved` owner event and confirms a typed grant with `source_kind: owner_step`, item scope, exact `host_install` operation, target, `docket-host` environment, `agent` role, one use and expiry at owner time plus seven days. The full Overview row exposes `preapproval: eligible|approved|used` only for such a declaration. Source validation refuses a changed or withdrawn declaration, a permanent Done or Canceled closure (even after reopen) and undone owner approval. `reserve_grant_action` additionally refuses until item blockers clear and a GitHub-synced merged primary PR is linked to the item; an agent-reported merged artifact is insufficient; withdrawal, expiry, use limit and exact action matching retain the existing grant rules. No new MCP tool is added and no agent note counts as owner approval.

#### `set_status`
**Description:** "Move an item through its gates. For done, pass changed_files and branch; for owner review, use submit_packet. Details: docket-worker status-moves."
- **Workflow-owned moves (DKT-260, DKT-266, DKT-267; revised by DKT-637):** when the corresponding `DOCKET_ENGINE_WRITES` group is enabled, an agent request to set a status owned by the workflow engine is refused with `engine_owned` (409). Planning and Build moves retain their existing authority. With `release` enabled, a built-in epic moves to Review on a fresh packet, reaches Done after owner acceptance and remaining review-environment checks, remains in Review while bug findings are fixed, and returns to In progress for new-scope findings. A Bug closed after the current packet requires a new packet and owner review of the fixed build. No production promotion or smoke receipt is a Done fact. Legacy Release tickets retain their completion path, with canonical Production smoke checks nonblocking. The refusal names `workflow_state.next_action`. Owner status pins, Build ticket claimability, mid-flight triage, the merged primary PR gate and evidenced agent checks remain enforced. An explicit empty flag disables engine-owned moves.
- **Open linked PRs (DKT-410; BUILD_SPEC §5.61):** Agent `done` is refused while a PR explicitly linked with `link_artifact`, or a fresh primary synced PR, is open. The refusal is `conflict` for a manually settable move. An engine-owned move retains `engine_owned` and names the open PR in the workflow next action. Use the displayed PR number or URL to merge or close it. The latest case-insensitive state for that PR applies, including closed without merging. A sync-only related PR does not block Done. An eligible owner Done through `PATCH /api/items/:id` may proceed under the existing override rules and returns the open PR in `warnings`.
- **Input:** `id`, `status`, `expected_version?`, `reason?` (required for canceled and reopen), `override_reason?` (owner-only Bug gate override at Ready or Done), `changed_files?: string[]` and `branch?` (decision 36: read only when moving to `done`; §5.15).
- **Output:** `{ item: ItemSummary, warnings?: (string | { code, text, items })[] }`. Besides the write-check strings (§3.4), a coded warning names what to do and the tickets it concerns, and the text shows its `text` as a `! …` line: `merged_pr_missing` (DKT-111, DKT-618) names waiting tickets and the producer action or reports clearance without merge evidence and suggests `link_artifact`. A warning never stops the move.
- **Ready** (DKT-265; §5.18): an Epic or child ticket's engine-owned move returns `engine_owned` when Planning writes are enabled. The Workflow `Ready authority` switch applies only to standalone tickets. For those tickets, an agent move is refused with `ready_owner_only` when authority is `owner` (or the project has no notes), and with `readiness_unchecked` when authority is `producer` or `planners` and the newest readiness result lacks a current independent pass. The owner's manual moves remain available; only overrides pin.
- **Bug gate (DKT-328; BUILD_SPEC §5.66):** Ready requires the same `Regression test: <test path or name>` line in acceptance criteria and an agent check or the owner-approved typed known gap above. Done requires that check to be `pass` with evidence `RED <failing commit SHA>; GREEN <passing commit SHA>` using distinct 7–40 character hexadecimal SHAs, or the approved gap. Missing or malformed evidence returns `validation`; manual and workflow transitions use the same gate. Only an owner may pass `override_reason` with `PATCH /api/items/:id` at Ready or Done, or with review approval; Docket records an `item.regression_override` event with the reason in history. Migration 0059 applies it to existing Inbox and Planning Bugs and grandfathers Bugs already Ready or later. Bugs created from review findings enter Planning for declaration. `set_status` gains optional owner-only `override_reason`; no new tool is added.
- **Estimate gate (DKT-365; BUILD_SPEC §5.69):** a gated Implementation or Bug ticket's first move from Inbox or Planning to Ready without an estimate returns `validation` with `details: { reason: 'estimate_missing', tickets }` and the message "Set estimate {build, review, land} in hours on <ids> with update_item, then move to Ready." The same refusal comes from the owner's Ready and the engine's epic Ready, which names every unestimated gated ticket the epic would move. Tickets past Planning at migration 0062 are exempt. A ticket the engine would move to Ready shows `workflow_state.blocking: ['estimate_missing']` with that next action instead (definition 13). `apply_batch` has no status operation; its `create_item` and `update_item` operations carry `estimate`. No new error code.
- **Bug evidence feedback (DKT-342):** `update_check` and `set_checks` return `validation` when passing a gated Bug's `Regression test:` check with evidence outside `RED <sha>; GREEN <sha>` or with identical SHAs. The error includes a correction hint and example; grandfathered Bugs are exempt. If a merged Bug has older malformed evidence, `workflow_state.blocking` names `bug_regression_incomplete` and `next_action` asks for that format on the regression check, after any undecided owner checkpoint. No tool description or tool-list budget changes.
- **Cross-epic legacy link (DKT-235):** an agent's Planning-to-Ready move first refuses a ticket with an existing cross-epic ticket blocker, naming both epics and the ways forward, even when the ticket also needs other Ready paperwork.
- **Errors:**
  - `validation`, with `details.allowed: Status[]` and `details.reason`, for example "2 human review items are undecided: hr_…, hr_…";
  - `conflict`;
  - `not_declared` (decision 36; §5.15): moving to `ready` before the item has declared its shared changes, or closing as `done` with changed files that map to parts it didn't declare. Decision 65: moving to `ready`, `details.missing` lists everything the ticket lacks (`outcome`, `acceptance`, `shared_changes`), and the message adds "It also has no outcome and no acceptance criteria." when it lacks more than the declaration.
  - `design_review` (decision 39; §5.15): starting or closing an item whose change to an approved design the owner hasn't approved. Other items aren't affected.
  - `forbidden` (decision 58; BUILD_SPEC §5.41) with `details: { known_gaps, asked, question_id?, ask: 'the owner' }`: moving a Planning ticket with open, unapproved known gaps to `ready`. The refusal asks the owner for you, in a write of its own, through the question form: "Approve moving GF-1 to Ready with these gaps?", with *Approve with these gaps* (recommended) and *Keep it in Planning*. It asks once: while a question is open or an unread answer is deliverable to this caller, it says so and asks nothing. Another agent's unread answer does not stop the known-gaps question. The answer arrives in `get_item` as usual; on approval Docket records an owner decision on the ticket listing the gaps and moves it to Ready itself. A ticket with no open gaps moves as before.
  - `epic_not_ready` (DKT-265): starting a child ticket outside its computed Build or Release phase; the refusal names the phase and next action.
  - `release_gates` (decision 67, revised by DKT-265 and DKT-802; BUILD_SPEC §5.47): `details: { epic, release, gates: [{ gate, label, items }], ways_forward? }` names open tickets and bugs, unsettled gaps or partial exits, its own checklist, and unclassified mid-flight reasons before Review or Done. A failed built-in Epic check counts as settled only with active owner Confirm on its exact frozen packet/check/evidence snapshot. Postmortem and resource clean-up run after Done and never appear as refusal gates. Existing Release tickets complete in the Release phase; epics without one release on themselves.
  - `validation`: canceling a bug that is in an epic without a `reason` (decision 64: shipping without a bug is deliberate).
  - `validation` (decision 61; BUILD_SPEC §5.42) with `details: { reason: 'items_left', run_id, left: ExitLeft[], ways_forward: ['move_acceptance', 'split', 'link', 'ask_owner'] }`: an agent moving to `done` while the ticket's last partial exit still has items left and nobody has acted on it. Move them to the ticket that will do them (`move_acceptance` or a split), link that ticket, or ask the owner, then close (DKT-60 FR-111: never removal). The run that reported them may close it itself; the owner may always close it.
  - `validation` (decision 62; BUILD_SPEC §5.45) with `details: { reason, untriaged: [{ id, title, type }] }`: moving an epic to `done` while tickets added after it started are still in Inbox (untriaged). The message lists them and how to triage each: "Can't close epic GF-1: 2 tickets were added after it started and haven't been triaged: GF-9 (bug), GF-10 (story). Triage each one: …". It comes before the open-children check.
- **Notes:** Moving to `done` ends your open lead run as `finished` if you haven't, and records a complete exit (`via: 'done'`, decision 61). Moving to `progress` doesn't claim the item; use `claim_lead`.

#### `link_items`
**Description:** "Link as blocks or relates (reason required for relates). satisfied_when: done, merged or verified. Repeat to update. Cycles fail."
- **Input:** `from`, `to`, `type: 'blocks'|'relates'`, `reason?` (trimmed, 1–200 characters; required for relates), `satisfied_when?: 'done'|'merged'|'verified'` (blocks only; omit to use the project default).
- **Output:** `{ link_id, from, to, type, reason: string|null, satisfied_when, updated: boolean }`. Older links return `reason: null`.
- **Errors:** `validation`:
  - a cycle (`details.cycle: string[]`), or a self-link;
  - a `blocks` link between tickets in different epics (`details.from_epic`, `details.to_epic`, and two ways forward); epic links, same-epic tickets, standalone tickets and `relates` are allowed;
  - `verified` on a blocker with no human review items ("Declare human review on X, or use done.");
  - `not_found`.

#### `unlink_items`
**Description:** "Remove a link between two items."
- **Input:** `link_id` or (`from`, `to`, `type`).
- **Output:** `{ removed: true }`.
- **Errors:** `not_found`.

#### `upsert_label`
**Description:** "Create a label or update its brief: an initiative across epics, with its shared decisions."
- **Input:** `project`, `name` (lowercase, `a-z0-9-`, ≤ 40), `brief_md?`.
- **Output:** `{ project, name, brief_md }`.

### 5.4 Claiming and runs

**Narrow task value contract (DKT-280; BUILD_SPEC §5.62).** `shared/src/task-contract.ts` exports the strict, versioned `taskContractSchema` and complete start-component measurement schema. It validates task/parent IDs, FR IDs, outcome and 2–6 criteria, exact allowed files/part/owner, versioned input and output interfaces, focused tests and integration owner, governing spec sections, branch/base, model tier, cumulative fresh/cached input, output and active-time budgets, stop action and handoff recipients. Duplicate or non-exact file paths and missing required fields fail validation. This is a shared value for later task-session and usage consumers; `claim_lead` and `start_run` have **no new input or output field** in DKT-280, and their existing behavior is unchanged. Actual live all-in prompt cost requires system, catalog, brief, loaded skills, context and other counts; the helper refuses an incomplete record. No tool definition, description, result renderer or tool-list cap changes in this slice.

**Fresh task dispatch (DKT-281; BUILD_SPEC §5.63).** The existing optional `external` map may contain `docket_task: { contract_document_version_id, phase: 'implementation'|'fix', head_sha, changed_files, focused_tests, unresolved_facts, next_action, evidence }`. `contract_document_version_id` names a `dv_…` version on this item, kind `other`, latest for its document, valid under `taskContractSchema`, and no larger than 16 KB. The contract must also be the highest valid version for the same task across the ticket's documents. `head_sha` is 40 lowercase hex; `changed_files` is at most 12 unique exact repository paths, all in the contract's `allowed_files`; focused tests are 1–6 short result lines, unresolved facts at most 3, next action one short line, and evidence at most 4 URLs. The whole `external` map remains capped at 2 KB. The server uses the contract's task, parent slice, branch/base, output interface and governing sections to make one immutable brief (≤ 1,800 characters), stored under the run as for an ordinary brief. Pass no separate `brief` or `brief_document_version_id`. The caller starts a new MCP session for each task, including a task on another ticket, verifies the branch/head source and provides `workspace.branch` and exact `workspace.base_sha`; `claim_lead.branch`, when present, agrees. A reported latest pushed commit for that item and branch must equal the handoff head. The new run records that head in its workspace. Both task-bound `claim_lead` and `start_run` refuse while a task-bound lead or child on that ticket remains live; a parked run holds custody, including a child whose lead ended. A task child additionally needs a live non-task lead. A reused session, stale contract/head, wrong item/branch/base, overlapping custody, off-contract file or oversized brief is refused before a run is written, with a corrective next step. `heartbeat.external` cannot replace `docket_task`. Ordinary claims and children without this namespace keep their existing behavior. `get_context` for a task run in its own session skips whole planning documents; the dispatch brief names only the sections to read. The existing `recover_run_session` path may rebind an interrupted MCP session to the same run with the prior private ID, without creating a new task or bypassing the claim. No tool schema, description, renderer or catalog cap changes.

**Budget stop (DKT-283; BUILD_SPEC §5.64).** Task-bound dispatch requires an `Implementation` or `Bug` Build ticket and its exact parent epic. A host-capability `GET /api/runs/:runId/task-budget` returns the exact Build task run's budget state (`within_budget`, `warning`, `stop`, `unknown`, `ended` or `stopped`), reason, run/item/Dispatch/worktree and contract identity (including Orca `run_id`, `task_id` and `worker_session_id`), source sample and limits, including warning and hard multipliers. Epic/producer, owner-pinned and other non-Build runs are ineligible. The host-facing budget observe/stop routes require `name: "orca"`, exact Dispatch, Orca Run and task IDs, and `worker_session_id` equal to Orca's `processIncarnation`; missing or partial identity returns `unknown` there. Each completed `POST /api/sync/usage` pass checks at most 128 indexed pending task runs, touched by ingested or newly relinked turns or seeded from live runs by migration 0055, and ends those above a fresh complete hard threshold as the system actor, without a host watcher or Orca identity. Incomplete passes retain pending rows; complete decisions release them with a reason, and clearing an owner pin requeues any live task released for `owner_pin`. Collector log session IDs are unrelated to MCP session IDs. A turn at the exact run-start timestamp counts unless an earlier terminal run on that ticket and workspace ended in the same millisecond. Only a complete attributed current sample may establish a token threshold; other unattributed workspace turns do not suppress its total, while stale, missing, no attributed turn and incomplete coverage remain `unknown`. Contract warning and hard multipliers default to 0.8× and 1.5×; nondefault values require `task_class` and a paired-evidence owner or provenance-verified producer or pilot-ticket lead agent `budget_calibration_pilot` decision with exact multipliers (BUILD_SPEC §5.64). A written zero cached allowance stops on any cached input. Wall time at or above the active cap with no independent active counter is unknown. The separate host adapter verifies Orca's own task tree: the target is a leaf worker task named for this Docket ticket under a different parent Dispatch, with exact Run, task, Dispatch and worker-session custody. Root coordinators, producer tasks and tasks with children hold. It reads target Run ancestry and the complete global nonreleased terminal inventory across Runs twice, requiring stable identical custody without owned helpers or another worker on the worktree or terminal. It fences the exact Dispatch, verifies the settled result, then re-inventories Orca; an added, missing or changed worker returns held collateral evidence without a successful handoff. Only an unchanged planned set calls host-capability `POST /api/runs/:runId/budget-stop` with `{dispatch_id, contract_document_version_id, observed_at, stop_request_id, stop_latency_ms}`. Ambiguous identity or inventory holds before the fence. The server recomputes that exact fresh hard-stop decision inside the mutation, ends one run with a partial exit, records exact counters and coverage in a producer note, and leaves the worktree in custody. A replay returns `stopped`; a concurrent finish, stale source, changed contract or wrong dispatch is `conflict` with a re-read action. A server-authored stop ends only its exact run and records the contract ID and task ID. On that ticket, the stopped contract ID cannot claim again even through a new document version, and the recorded Orca task ID cannot be reused. A distinct contract and task may claim the same ticket in a fresh session, including a replacement for unfinished work. The ticket follows its ordinary workflow and owner override rules. Docket retains the branch and worktree and records a producer-routed partial handoff with exact counters and coverage. Docket cannot assert that an Orca host session stopped; the existing host adapter may stop that session when its custody proof succeeds. Every task contract above the economy policy tier requires `task_class`. A nonpilot contract names an active paired-result `model_escalation_pilot` decision from the owner or a verified producer or pilot lead run. A pilot contract with no server-authored budget stop anywhere in its split ancestry instead sets `trial_arm: "B"` without a decision ID. After that immutable document is written, an owner or source-run-verified agent publishes `model_pilot_pairing` with `arm: "B"`, `pilot_task_id` and exact `contract_document_version_id`. Higher-tier claim and start require an active pairing for that current version; a revised document needs a new pairing. Economy tier may run without pairing. A split with a system-authored `run.ended` budget stop anywhere in its ancestry requires the measured paired result; missing, cyclic or overlong ancestry holds the pairing. Agent pairing, paired-result and budget-calibration records are scoped to the epic and published by the recorded producer’s lead run on the epic (matching its producer label) or the named pilot ticket’s lead run, with a source-run event. A child run is refused, and a pilot lead names its `building_ticket_id`. Owner decisions remain available (BUILD_SPEC §5.64). No new MCP tool is added. The optional `claim_lead`/`start_run` orchestrator `worker_session_id` field adds 27 text-only and 27 structured catalog tokens: 12,605 / 17,000, within unchanged 12,719 / 17,038 caps; skills are unchanged.

#### `claim_lead`
**Description:** "Claim lead; pass workspace, brief, then use run_id. Errors: seam_conflict, design_review. Details: docket-worker."
- **Missing workspace (DKT-540).** For a parked, silent epic outside Review with no open packet, no workspace and no branch on its claim, the producer can claim from a proven connection without a worktree check. The same continuity proof as a Review claim is required here and when relying on an epic triage report. A matching name alone is insufficient. When no producer is recorded, the host coordinator can release that parked epic through `node tools/docket-lead-release.mjs ITEM-ID` before a new claim. Host release checks any recorded worktree or branch. Review remains excluded.
- **Parked epic recovery (DKT-333):** when the epic is held by a parked run and the claimant matches its recorded producer by normalized label or recorded session, `claim_lead` applies the Takeover checks below before ending that holder and granting the new epic lead. This gives a replacement producer its first run when every item in the epic is held. A different claimant or live holder still receives the ordinary claim conflict. Unsafe parked holders return `takeover_risky` or `takeover_needs_triage` with the same failed conditions and rejection event as `release_lead { take_over: true }`. The new claim and old run release are atomic; the `claim.released` event has no `by_run_id` because the new run does not yet exist when the checks run. No new input or output field, description or tool-list cap changes.
- **Input:** `id`, `agent_label?` (≤ 40, for example `orca-w3`), `resume_capability?: true`, `workspace?: { host?, repo?, path?, branch?, base_ref?, base_sha? }`, `orchestrator?: { name, dispatch_id?, task_id?, run_id?, session_id }` (the coordinator's server-issued `whoami` ID; its GET stream must be open), `brief?` (text, ≤ 20,000) or `brief_document_version_id?`, `external?` (≤ 2 KB JSON), `instructions?: { install_id?, files: [{ key, sha256, content? }] }` (decision 30: the output of the installed `docket-check` script; `content` ≤ 50,000 only for files that differ from the manifest), `branch?` (decision 36: ≤ 200, the branch the conflict radar trial-merges; defaults to `workspace.branch`), `producer?` (decision 42: ≤ 40, the stable owner of the story across worker handoffs).
- **DKT-396 opt-in:** `resume_capability?: true` requests a private per-run resume credential. Omission retains legacy session behavior. The repo-shipped bridge sends this flag and saves the credential; older clients omit it.
- **`instructions` limits** (B26 resolutions): strict; `files` holds 0–60 entries (0–20 until decision 66 made each skill reference a file of its own; empty, with `install_id`, means every installed file is missing); `key` is `agents_block`, `skill:<name>`, or `skill:<name>--<topic>` for a skill reference (decision 66); `sha256` is 64 hex characters, either case (compared lowercased); `content` is 0–50,000 characters, not trimmed. `start_run` doesn't take it.
- **`agent_files_update?`** (decision 56; BUILD_SPEC §5.39): one line, only when the install named in `instructions` is behind and the project's main install isn't already current. It says who takes the update and gives the exact command. Workers tell their coordinator.
- **Output:** `{ run_id, item: ItemSummary, lease_expires_at, branch_hint?, agent_files_update? }`. The new run's private `_meta` carries `docket/run_id` and, only with `resume_capability: true`, `docket/run_resume_token` for the installed bridge; neither appears in tool text or structured output. `branch_hint` (decision 49; BUILD_SPEC §5.35) is the branch to use, such as `<owner>/GF-243-fix-login`, given only when the claim named no branch and the project's naming rule is Warn. Its last segment names the worktree folder. The compact result adds one line: `branch <owner>/GF-243-fix-login · worktree GF-243-fix-login`.
- **Claim versus start after DKT-265:** A Planning or Ready epic, or a standalone Planning or Ready ticket, may hold a lead claim without changing status. A child ticket needs a held parent epic claim and a computed Build or Release phase before it starts; `epic_not_ready` reports the parent and the workflow next action otherwise. The definition moves a Ready epic and its child from a Build claim in one transaction once the planning exit holds. The separate epic start check is retired; owner manual status overrides remain pinned and visible as disagreements; agreeing and definition-permitted moves stay unpinned. A producer's epic run does not consume a ticket run slot, and solo mode still controls producer ticket claims.
- **Naming warning:** a reported branch (`branch` or `workspace.branch` here, or `branch` on `set_status` or `submit_packet`) that lacks the ticket's key adds one `!` warning under Warn, unless it's exempt. It never refuses the call.
- **Errors:**
  - `conflict` with `current: { lead_client, lead_label, run_id, last_signal_at, lease_expires_at }`, recorded as a rejected claim the owner can see. Between workers, the hold follows the epic's current recorded producer. Workers omit `producer` to use that record. Without a record they must name the producer on the held run. A missing required name or a different name after trimming, lowercasing and removing dashes and underscores gets `conflict` with `current: { producer, hold_until, last_worker }` (decision 42);
  - `validation`: the status is outside Planning, Ready or In progress for a senior-most item, or Ready or In progress for a child; the child lacks its parent's held claim (`details: { epic, epic_status, parent_claim_required: true }`); or the item is blocked (`details.blocked_by`);
  - For `external.docket_task`, `validation` covers stale, missing, oversized, invalid or wrong-task contracts; a branch/base mismatch; off-contract changed files; missing session; or an oversized brief. `conflict` covers a reused task session or a known pushed-head mismatch. The message names the corrective next step.
  - `design_review` (decision 39; §5.15) with `details: { review_id, state, parts }`: the item changes an approved design and the owner hasn't approved it. Pause this item and take other work.
  - `project_paused` (decision 53; BUILD_SPEC §5.37) with `details: { project, reason, decision_id, paused_by, paused_at, ask }`: the owner paused this project, including for resuming a claim on an In progress item with no lead. Ask the owner, or take work from another project.
  - `epic_not_ready` (DKT-265; BUILD_SPEC §5.61): a child ticket cannot start outside its computed Build or Release phase; details name the epic, stored epic status, ticket type, phase and workflow next action. The old explicit epic start gate is retired.
  - `producer_cannot_lead` (DKT-60 FR-113; §5.17) with `details: { epic, producer, matched_by: 'label'|'self_named', ways_forward: ['dispatch', 'ask_owner_solo_mode'] }`: you are the producer of an open epic in this project and the ticket isn't an Epic or Release. Start a separate implementer without the producer field. Docket reads the epic's record. Alternatively, ask the owner to turn on solo mode.
  - `seam_conflict` (decisions 36 and 39; §5.15) with `details: { with: string[], parts: string[], outcome?: 'sequence' }`: the item's declared parts collide with another item in flight. The item stays Ready. With `outcome: 'sequence'`, Docket queued it behind those items with a `merged` blocker; without it, the owner is asked once per pair. Overlaps that can safely run together don't refuse the claim.

#### `release_lead`
**Description:** "Release lead; return item to Ready. Producers may take_over. Details: docket-worker exit-reports."
- **Input:** `id`, `run_id`, `reason`, `release_story?` (decision 42: under a producer, give the story up so it returns to Ready), `exit?` (decision 61; as on `finish_run`), `take_over?` (DKT-158: as the epic's recorded producer, end another stale lead on the epic itself or its ticket `id`; `run_id` is your own live run, from this session; `exit` and `release_story` are refused with it).
- **Note (decision 61):** the run's summary becomes `Released: <reason>`.
- **Output:** `{ item: ItemSummary }`.
- **Errors:** `forbidden` (not your run), `not_found`; with `take_over`, `takeover_risky` or `takeover_needs_triage` below, and `conflict` with `current` when the ticket has no other lead.
- **Takeover (DKT-158; decisions dec_01M8SDQ4H995NCV5AVSBDG1QKP and dec_01M8SDZKYJECK8N419FGH967YE; BUILD_SPEC §5.48).** Docket decides from its own record; the producer does what the result says.
  - **Use when:** you produce the epic and it or a ticket you need moving is held by another run that looks stale (parked, or no signal).
  - **Don't use when:** the holder is your own run (use plain `release_lead`), the target is in another epic (its producer acts), or you want to stop a live worker (ask the owner).
  - **Safe, all must hold:** `run_id` is your open, unexpired run, started by this client and MCP session (a borrowed run is `forbidden`), and that run matches the target epic's recorded producer (the item itself when `id` is an epic, otherwise its parent epic) by label, ignoring case, `-` and `_`, or by the recorded session; the holder is parked or its lease ran out; it has been silent (no signal, park or event of its own) for `DOCKET_TAKEOVER_AFTER` (default 2h), or a fresh Orca audit (≤ 5 min) says its worker is lost; the target isn't in Review and has no open packet; its worktree is clean with its head pushed. The worktree is read from the host helper's fresh facts (`git status` and unpushed commits, 2 minutes between passes); only when there are none, from the run's workspace record (`dirty: false` and the head pushed), and only if a triage agent's `report_commit { clean: true }` stamped it (`clean_verified_at`) after the holder's last signal. The holder's own earlier report, or a plain `report_commit` moving the record, never counts, so without host facts the result is `takeover_needs_triage`.
  - **Then:** the holder's run ends (`interrupted`, end reason `released`, summary `Ended: taken over by <you>: <reason>`), `claim.released` carries `takeover: true`, the target returns to Ready for a new lead, and a note records the checks.
  - **Tie-break:** every failed condition is listed in `details.failed`, in the order `not_epic_producer`, `live_holder`, `in_review`, `open_packet`, `recent_activity`, `dirty_worktree`, `unpushed_worktree`, `unknown_worktree`. If the only failures are the worktree's, the code is `takeover_needs_triage`; any other failure makes it `takeover_risky`. Both refusals are recorded as `claim.rejected`.
  - **`takeover_needs_triage`:** except for Review or a missing branch (`next: ask_owner`, §6), dispatch a triage agent to the worktree path and branch in `details.worktree`. It commits and pushes the target's work to that branch, then either a fresh host pass shows it clean, or it records `report_commit { id, sha, branch, pushed: true, clean: true, run_id }` with a run of its own. Only for unknown state with a recorded branch outside Review, `start_run { id, parent_run_id: details.run_id, triage: true }` opens only the bounded triage child described below. Retry the takeover. Escalate to the owner, with the triage report, only when triage can't place the changes, finds apparent secrets, conflicts with the branch, or the branch isn't the target's.
  - **Replacement producer (DKT-314, DKT-333):** the recorded coordinator of a held lead on the epic or its tickets re-records the replacement on the epic with `update_item { id: <epic>, producer }` after the existing producer grace; the owner may re-record it at any time. If the epic is parked and you have no run, claim it as the recorded producer using the parked epic recovery rule above. Then use that live lead run to take over held tickets. Escalate only `takeover_risky`; `takeover_needs_triage` goes to triage as above.
  - **`takeover_risky`:** stop and pass its message to the owner (`ask_owner`); it names the holder, since when, its last signal and every failed condition.
  - **Host ticket recovery (DKT-226, DKT-374):** an agent cannot use `take_over` without an epic producer. For a standalone ticket or an epic child with a stale lead, a coordinator on the Docket host with the existing host capability runs `node tools/docket-lead-release.mjs ITEM-ID [REASON]`, which calls host-only `POST /agent/standalone-lead-release`. The route refuses a live stream or recent holder activity, Review, open packets and unclean or unpushed work under the DKT-158 checks; a closed stream does not waive the silence window. On success it interrupts the old lead; an In progress ticket projects to its computed status, while a Done child remains Done. A lead on a Done child ends when the child closes (DKT-783), and its own later `finish_run` is still recorded (`finish_run`); new claims and child runs retain the start gate. No MCP input, output, copy or tool-list change; legacy `recover_run_session` still requires its old private session ID; opted-in runs require their token.

#### `start_run`
**Description:** "Start child run; dispatch requests a worker, reviewer needs head_sha; triage:true allows a clean report on stale work. Details: docket-worker."
- **Worker dispatch contract (DKT-278):** A lead's optional `dispatch` names `verifier`, `reviewer`, `planner` or `investigator` for its item; an epic producer may also request on an open ticket of its epic, including one with no lead. When the caller names a run, it must be that parent lead. `head_sha` is required for an exact-head reviewer. Docket admits the request under holds and active-worker caps, then creates the child run and queued worker dispatch together, composes the role brief and records its version under BUILD_SPEC §5.75. If admission waits, neither run nor dispatch is written. The dispatch then waits, starts and counts like one of a Ready ticket, and its worker works on that child run: it gets the `run_id` in its brief and calls neither `claim_lead` nor `release_lead` (DKT-531). `add_note { to: 'worker' }` goes to the worker of this ticket that has waited longest for the coordinator without an answer. When none waits, it goes to the implementer, then to the latest requested worker. The result names that worker's role and label. DKT-446 adds the two inputs and concise tool copy.
- **Input:** `id`, `parent_run_id`, `agent_label?`, `resume_capability?: true` (as on `claim_lead`), `workspace?`, `orchestrator?`, `brief?` or `brief_document_version_id?`, `external?` (shapes and live coordinator session rule as for `claim_lead`), `triage?: boolean`, `dispatch?: 'verifier'|'reviewer'|'planner'|'investigator'`, `head_sha?` (40 lowercase hex, reviewer only).
- **Stale triage (DKT-372):** `triage: true` requires the current parked, lease-expired or disconnected lead of a ticket or an epic with a recorded branch, silence past the takeover window unless a fresh exact Orca loss waives it, no Review/open packet, and unknown worktree state. Dirty and unpushed host facts refuse admission. For epic triage and host epic release, fresh positive counts from a successful read still block recovery when merge status is unknown. The triage child accepts only a clean pushed `report_commit` on its item and the lead's branch, a bare heartbeat or finish; normal starts still require an open unexpired lead. The verified report does not release the holder: producer takeover or host release rechecks all conditions.
- A child verifier omits `orchestrator`; `parent_run_id` is sufficient. Only a coordinator attaches its own live `whoami` session. The refusal states both paths.
- **Output:** `{ run_id }`. The new run's private `_meta` carries the same run ID and, when opted in, resume credential as `claim_lead`.
- **Errors:** `validation` (the parent isn't an open lead run on this item; for task dispatch, the session is not fresh or its contract/brief facts fail) or `conflict` (a task-bound lead or another live task child retains custody, the session was used for a prior task, or the known pushed head differs). The error names the correction; see Fresh task dispatch above.

#### `recover_run_session`
**Description:** "Rebind an open run with private proof."
- **Input:** `target_run_id`, exactly one of `previous_session_id?` or `resume_token?`, optional `next_resume_token?` with the token proof for a rotation, `role: 'implementer'|'coordinator'`, `agent_label?`, `dispatch_id?`. There is deliberately no `run_id` or idempotency key: recovery must not signal or resume a parked run before checking proof. The former private session ID remains a compatibility proof; never put either proof in a public report.
- **Output:** `{ target_run_id, role, recovered: true }`. Token recovery uses a client-persisted `next_resume_token`; the server returns no credential. Neither credential nor old or new session ID is logged, exposed in the run view, or placed in the audit event.
- **Rules:** The caller needs a server-authenticated new MCP session with an open GET stream. With `resume_token`, the run must remain open and unexpired, and the token must match this run's persisted digest. A valid token supersedes a still-registered former session only after its GET stream closes; a live stream cannot be displaced. The changed binding refuses the former session's later run-bound writes. The digest is atomically replaced with the supplied next token's digest on success, so the old token cannot rebind again; terminal run transitions erase it. A same-session retry with the new token and no next token confirms a recovery whose response was lost. A valid holder blocked by the former open GET stream receives retryable `conflict`; a wrong, old, expired or another run's token returns `forbidden`. With `previous_session_id`, an implementer run must have no credential digest, the former stream must be closed and the ID must exactly match the persisted session, preserving the older recovery path only for legacy runs. Implementers must match the recorded client and label; named coordinators still use the previous-session proof and must match name, dispatch and pinned client. The call changes only the private session binding; it does not renew the lease, signal, or resume a parked run. A subsequent `get_item` with the new session and exact run/label/dispatch can consume the one-time answer.

#### `heartbeat`
**Description:** "Signal step, workspace, resources or phase; check_in_minutes marks a wait but not live work. Details: docket-worker waiting."
- **Input:** `run_id`, `current_step_id?`, `note?` (short; shown as the run's "doing" line), `workspace?` (a patch: `head_sha?`, `pushed_sha?`, `dirty?`, `path?`, `branch?`), `resources_started?: [{ kind, label (≤ 120), locator }]` (≤ 10 per call), `resources_released?: [{ resource_id, note? }]`, `external?`, `phase?: ActivityPhase`, `check_in_minutes?` (1–60; with `phase`, and required with a wait phase: `ci`, `review`, `handoff`).
- **Declared activity (DKT-134; BUILD_SPEC §5.51):** `phase` and `check_in_minutes` record the run's own declaration (`source: 'worker'`) as `run.activity_declared` and as the run's latest `current_activity.declared`, in the same write as any resource changes and only after the heartbeat's step and `external` checks pass. The next actor follows the phase: `handoff` → producer, `review` → reviewer, otherwise worker. A declaration never parks the run, extends its lease or counts as an observation: only the heartbeat call itself is the run's signal, as before. The check-in must fall before the lease ends (`validation` otherwise). An `idempotency_key` replay records nothing twice.
- **Output:** `{ run_state, lease_expires_at, resources: [{ id, label }] }`, where the new resources have IDs `rsc_…`.
- **Note:** A heartbeat on a parked run resumes it, unless the owner has its project paused (decision 53) or stopped its worker (DKT-687): then any write records its work, adds a warning, and the run stays parked. A stopped worker's `park_run` keeps the stop's reason and empty wait; its `release_lead`, its `finish_run` and a `claim_lead` for a dispatch stopped before its claim are `conflict`.
- **Errors:** `not_found`, `conflict` (the run has ended: lease expired or released; `current` holds the item's lead).

#### `finish_run`
**Description:** "Hand off or close first. End run as 'finished' or 'failed' with error. Exit complete or partial with remaining work. See docket-worker exit-reports."
- **Input:** `run_id`, `result: 'finished'|'failed'`, `summary` (≤ 500), `error?` (≤ 4,000; shown monospaced), `exit?: { outcome: 'complete'|'partial', left?: [{ text, why, needs, item? }] }` (decision 61; each text ≤ 300, at most 10 items). `complete`: everything in the acceptance criteria is done, and `left` is empty. `partial`: `left` lists each item still to do, `why` it couldn't be done here, `needs`, what would finish it (another ticket, a flag, an environment, an owner decision), and `item`, that ticket, when there is one (`not_found` if it doesn't exist).
- **Exit reports (decision 61; BUILD_SPEC §5.42):** `park_run`, `release_lead` and `finish_run` take the same `exit`. A partial exit appends `run.finished_partly`, shows in `get_digest` `finished_partly` until someone acts on the ticket, and holds an agent's `set_status done` until then. The relay tells the producer that dispatched the work where it can. The run's `summary` leads with "Finished partly: N items left".
- **Output:** `{ run_state, ended_by? }`. `ended_by: 'ticket_closed'` only when the ticket's close had already ended the run (below).
- **Note:** A failed lead run leaves the item In progress with no lead. The owner sees it under Problems and can *Return to Ready*.
- **After the ticket closed (DKT-783):** when a ticket closes, Docket ends its leftover lead runs (`run.ended` with `reason: 'ticket_closed'`). The engine's Done usually comes before the implementer's own `finish_run`, so that call works as it would have: its `summary`, `error` and `exit` are recorded (a partial still reaches the producer as `finished_partly`), with the same warnings, and the answer is `{ run_state, ended_by: 'ticket_closed' }`: the run's stored end (`finished` on Done, `interrupted` on Canceled), nothing to fix. A run still stored open on a closed ticket whose lease ran out ends the same way first. They are recorded once; a repeat changes nothing. A run that ended any other way (for example `lease_expired` before the close, or `set_status` by its lead) keeps the `conflict`, and so do `heartbeat` and `release_lead` on a run the close ended.
- **Warnings:** finishing with unreleased resources, or with `head_sha` ≠ `pushed_sha`, succeeds but warns (`! 1 resource still declared: dev server :5173`; `! 2 commits not pushed`). The workspace then shows as `at_risk`. A lead run finishing without `exit` is warned too (`! No exit report: pass exit, complete or partial with what is left, so your producer knows how this ended`).

#### `park_run`
**Description:** "Park stopped work and name waiting_on; a run_id write resumes. Details: docket-worker waiting."
- **Input:** `run_id`, `reason` (≤ 500), `waiting_on?: { items?: string[], orchestrator?: boolean, person?: boolean, until? }`, `exit?` (decision 61; as on `finish_run`: pass it when your session ends while parked).
- **Summary (decision 61):** a parked run's summary is `Parked: <reason>`, never the line from before it parked, and a resume clears both it and the park's exit report.
- **Output:** `{ run_state: 'parked', resume_ready: boolean, wait?: WaitCard }` (decision 45; §4). `wait` is left out only on an idempotent replay stored before B54.
- **Errors:** `conflict` (the run has ended), `validation` (unknown item in `waiting_on.items`, or a person wait without a Needs You owner action for its item or epic; the refusal names the workflow next step).
- **Rules:**
  - A parked run doesn't go stale, and its lease is suspended. After `DOCKET_PARK_MAX` (default 24 h) it shows under the owner's Problems but keeps its claim.
  - Unless the owner holds the run, `resume_ready` becomes true when all awaited items clear (cancellation ends the wait without satisfying a dependency), `until` passes, the awaited answers become readable or the review is decided, or the named coordinator posts the matching event type or exact note on the wake source item (defaulting to the parked item).
  - **The wait card (decision 45; BUILD_SPEC §5.26):** the result carries `wait`, and its text adds a `wait:` line, the next action's owner, and the sentence that says how the same run resumes.
  - **Only work resumes it (decision 42):** `heartbeat` or any other mutating tool with its `run_id`. A read tool, `get_item` included, leaves its state, lease and park unchanged and writes no event.

#### `update_run_status`
**Description:** "Coordinators: set a lead run's status, phase or wait, or report a verified Orca dispatch (dispatch_observation). No run_id; coordinator is your name. Never signals, resumes or releases the run. Details: docket-coordinator reference parked-workers."
- **Input:** `id`, `coordinator` (≤ 40), `current_action?` (≤ 2,000), `phase?`, `check_in_minutes?` (as on `heartbeat`; DKT-134), `park_reason?` (≤ 500), `waiting_on?`, `park_minutes?` (1–240; decision 44), `resume?` (`true`), `dispatch_observation?`. At least one optional field is required; `resume` not with `park_reason`, `waiting_on` or `park_minutes`; `dispatch_observation` alone. A new park needs `park_minutes`, `park_reason` and `waiting_on`.
- **Coordinator activity (DKT-134):** `phase` records the coordinator's own declaration (`source: 'coordinator'`, `by` its name, plus the calling client) as `run.activity_declared`. It is attributed to the coordinator and never shown as the worker's observation; it doesn't touch the run's signal or lease, and its check-in must fall before the lease ends.
- **Output:** `{ id, run_state, updated_by, resume_ready, parked_until? }`.
- **Errors:** `forbidden` (not the run's recorded orchestrator or a coordinator registered for the project), `validation` (no active lead; a park change or resume on a run that isn't parked; `park_minutes` over 240, past 24 hours since the run's last own signal, or on a run that parked itself; a new park without a reason or waiting-on; unknown item in `waiting_on.items`), `conflict` (the run's lease has run out).
- **Rules:** names the item and takes no `run_id`, so it never counts as the run's signal and renews no lease. It grants no claim, close, review or owner power. Recorded as `run.status_updated` (or `run.parked`, `run.resumed`) naming the coordinator and the calling client. Runs show it as `status_update`, and the run's own next note replaces it.
- **Time-limited park (decision 44; BUILD_SPEC §5.25):** `park_minutes` parks an open lead, or renews a coordinator's park. A limit is never clamped. `resume` ends it early on the short lease. At the deadline the sweeper returns the run to `open` on a restart-grace lease and appends `run.park_expired`, and a run that stays silent ends by `lease_expired`. The run's own `park_run` replaces the limit, its next write resumes it, and reads don't. Runs and digest rows show `coordinator_park`.
- **B86 external evidence:** `dispatch_observation?: { claimed_run, dispatch_id, state }`, where `state` is `live`, `failed`, `exited`, `supervisor_unavailable`, `supervisor_disabled`, or `supervisor_missing_target`. Send it alone, without status or resume fields. The bearer-authenticated coordinator names the current lead run and its recorded dispatch. A verified `live` handoff may supply a replacement dispatch ID. Docket stores only the state, dispatch ID, coordinator, and server time, never raw Orca output. This call does not signal or resume the claimed run. The coordinator or scoped watchdog must query Orca before reporting; no report is unknown, not a liveness finding. A coordinator-only `waiting_on` should include `wake: { actor, event, due_at, source_item? }`; `source_item` is optional and enables cycle detection through another parked item. Docket shows an advisory problem for missing, cyclic or overdue wakes and a distinct custody problem for a reported failed/exited dispatch or unavailable supervisor. Neither permits claim release, replacement dispatch, project unfreeze, or protected host work.

### 5.5 Checklist

#### `set_plan`
**Description:** "Plan one-line steps with optional details and source. Patch by id, omit id to add, list deletions in remove. Mode 'replace' rewrites the plan."
- **Input:**
  - `id`, `reason` (required unless this is the first plan);
  - `mode?: 'patch'|'replace' = 'patch'`;
  - `steps?: [{ id?, text?, state?: StepState, change_reason?, after?: step_id, details?, source? }]`, where `details` is Markdown (≤ 10,000; `null` clears it) and `source` is ≤ 100 (`null` clears it); both patch (§5.12);
  - `remove?: step_id[]`;
  - at most 30 steps on the plan in total.
- **Output:** `{ plan_version, work: WorkStep[] }`.
- **Errors:** `validation` (limits, unknown step id).

#### `update_step`
**Description:** "Update a step's state: current, done, or blocked or skipped with a note. details replaces its details (expected_details_version from get_step); on a Jira step, only add."
- **Input:** `id`, `step_id`, `state`, `note?` (required for blocked and skipped), `details?` (≤ 10,000; replaces them, and `null` clears them), `expected_details_version?` (the `details_version` you read; §5.12).
- **Output:** `{ step: WorkStep }`.
- **Errors:** `not_found` (step), `conflict` (`expected_details_version` is stale; `current` is the step with its details), `forbidden` (an owner step's details; an imported step's details rewritten or cleared).

**Imported steps** (decision 34; B36, T178): a step the Jira import wrote (it has a `source`, and its item was imported; owner-typed steps never have a source) takes details from agents through `set_plan` and `update_step`: they may set details where there are none, or extend them, keeping the current text (less trailing whitespace) at the start. Rewriting or clearing them is `forbidden` ("GF-12's step wst_… was imported from Jira; you may add to its details, keeping the current text at the start, but only the owner can rewrite or clear them. You may change its state."). Its text and source stay the owner's, and its state is open to agents as on every owner step. Owner-typed steps stay fully protected. The events carry `details_added: true`; the step's history entry has `note: "details added by <agent>"`, and `update_step`'s event reads "Details added by <agent> to “<step>” (v2)". Nothing new is stored: "imported" is read from `added_by`, `source` and the item's `imported` flag.


#### `log_subagent`
**Description:** "Record what a subagent contributed, as a line under its step: provenance 'observed' or 'relayed'. Never creates a ticket."
- **Input:** `id`, `step_id?`, `name` (≤ 60), `outcome` (≤ 500), `evidence?` (≤ 500), `provenance`, `child_run_id?`.
- **Output:** `{ logged: true }`.

#### `set_checks`
**Description:** "Publish checks; after_review marks release work for after owner review. Patches like set_plan; owner checks stay."
- **Input:** `id`, `mode?: 'patch'|'replace' = 'patch'`, `checks?: [{ id?, text?, state?: 'todo'|'pass'|'fail'|'skipped', evidence?, provenance?: Provenance = 'agent', after_review?: boolean }]`, `remove?: check_id[]` (at most 30 checks in total). `after_review` defaults to false on a new check and patches only when given on an existing check. The check read carries the boolean.
- **Output:** `{ checks: Check[] }`.

#### `update_check`
**Description:** "Update one check's state and evidence."
- **Input:** `id`, `check_id`, `state`, `evidence?`, `provenance?`.
- **Output:** `{ check: Check }`.

For `set_checks` and `update_check`, skipping an `after_review` check requires a reason in `evidence` in the same write; marking an already-skipped check `after_review` has the same requirement. Without that reason, the write returns `validation`.

For a Bug, name the regression test in acceptance criteria and publish a matching check with `set_checks` before Ready and update it to `pass` with the RED/GREEN commit evidence before Done (DKT-328). The existing `known_gaps` field carries the owner-approved no-test exception.

#### `declare_human_review`
**Description:** "Declare owner checks; Must pass needs a reason. See docket-review-packet."
- **Input:** `id`, `items: (string | { text, must_pass_reason })[]` (1–10, each text and reason ≤ 500). A reason marks that item **Must pass before release**; declare it early, before the owner packet.
- **Output:** `{ human_review: HumanReviewItem[] }`.

#### `update_human_review`
**Description:** "Edit review or propose a move. Locked items stay locked."
- **Input:** `id`, `hr_item_id`, `expected_version`, and one of `text?`, `remove?: true`, `move_to_check?: { check, reason }`, or `propose_later_work?: { reason, destination_item_id }` (reason ≤ 500; DKT-549).
- **Output:** `{ human_review: HumanReviewItem[], review_move? }`. `review_move: { id, hr_item_id, state }` is the pending move `move_to_check` filed.
- **`move_to_check`** (DKT-60 FR-107; §5.17): proposes moving the item to the agent check `check`, for the owner to approve on Needs you. Approval removes the item and adds the check as a pending agent check, as the owner, in one undoable write. Refused for a Release's accept item or an item marked Must pass before release. An agent cannot remove, reword or unmark a Must pass item.
- **`propose_later_work`** (DKT-549): on a historical deferred item with no destination, suggests why and an active same-project ticket or epic. It changes no verdict or close gate. The owner sees the proposal in the source review section and confirms or changes it with Move to later work; the resulting transfer links both review items and leaves the source unverified.
- **Chained review homes (DKT-720):** `HumanReviewItem.moved_to` names the current terminal review copy; a superseded generated copy has optional `superseded: { current_home_id, no_live_reason }` and cannot be moved again. The existing owner `deferred.followUp` response optionally includes `moved_live_copy: { from_item_id, to_item_id }`, naming the actual old and new homes after a rehome. An old client trying to move a superseded copy receives an actionable conflict. Existing fields stay valid for one-hop moves and older clients.
- **Errors:** `forbidden` (owner-added or locked), `review_item_protected` (set at Ready, owner-added, Release accept, or Must pass), `conflict`.

### 5.6 Evidence

#### `add_note`
**Description:** "Note an item. to: producer wakes epic chat; worker queues message. readiness: pass/gaps (epic tickets). scope: pass/fail with scope_reasons on mid-build ticket."
- **Worker message contract (DKT-278):** `to: 'worker'` queues a producer's reply on its worker's ticket, for the worker that the dispatch contract above names, and the runner delivers it as the worker's next ACP prompt, after the current turn or on a parked wake. The note stays on the ticket and its queued/delivered state is recorded under BUILD_SPEC §5.75. The owner uses the corresponding Message route. This enum and behavior land in DKT-445. DKT-440 changes no live tool schema, description, renderer or snapshot.
- **Input:** `id`, `text` (≤ 4,000), `to?: 'producer'|'worker'` (DKT-114 FR-004; DKT-445 FR-013), `readiness?: 'pass'|'gaps'` and `tickets?: string[]` (≤ 100; DKT-60 FR-305, §5.18), `scope?: 'pass'|'fail'` and `scope_reasons?: ('letter'|'spirit'|'clarity'|'pain'|'liberties')[]` (DKT-261).
- **Output:** `{ event: EventRow }`.
- **Receipt-only notes (DKT-192):** only trimmed one-line `Receipt: <kind> <identity>` with optional ` — <label>` is a receipt. Exact kinds, canonical identities and normalization are in BUILD_SPEC §5.59. An exact same-ticket receipt key returns the first compact note event without appending another, including across recipients and retry keys; a changed check version, PR state or action attempt is new. The compact event keeps its key and target in private event data, `summary` and `data.text` hold the short display line, and the returned `EventRow` shape stays unchanged. If no structured record exists yet, the pointer remains. Narrative, malformed receipt text and readiness notes remain full attributed notes; old notes are untouched. A note never proves a structured check, merge, CI or owner decision.
- **A readiness result** (DKT-60 FR-305; DKT-238; §5.18): `readiness` records this note as a readiness check, `pass` or `gaps` with the findings in `text`. It needs a label (your run's, or `agent_label` in your session), or it is `validation`. A named run must belong to the calling MCP session; a verifier child run on an epic must use a session distinct from its producer lead. On an epic, `tickets` names the tickets the check covered; Docket stores one result per ticket at its current version, and the note stays the readable summary. A `pass` is `validation` if any named ticket has no shared-changes declaration, naming all such tickets in `details.undeclared_tickets`; explicit `none` counts, and `gaps` remains available.
- An ordinary planner handoff note omits `tickets`; only the read-only readiness verifier sends `tickets` with `readiness: pass` or `gaps`. A refusal tells the planner to omit it.
- **Rule changes in a readiness check (DKT-661; DKT-306 FR-027)** <a id="dkt661"></a>: a ticket the note covers that declares a change to workflow rules or agent instructions (a `workflow:` or `agent_file:` part, `other:workflow-notes-<project>`, or a `file:` part whose paths reach a registered one it didn't declare) needs an answer in the note's text, one line per ticket: `Rule for <ticket>: <rule ID>` or `Rule for <ticket>: none needed, <why>`. A `none needed` line is read first, so a decision ID in its reason is only text; the reason must not be empty. Only a line that starts with a decision ID names rules. A rule is an owner decision agents see in force (`agentStatus`) for the project or every project. Docket works out the list: a `gaps` note's reply lists, as warnings, each such ticket with what it changes and up to three rules that could cover it (those mentioning the part first, then how many more `list_decisions` has). A `pass` without a line for one is `validation`, naming each and repeating its line (`details.rule_changes`); so is a line naming any other decision ID (superseded, an agent's, an epic's, one agents can't see yet, or none: the same words for all) or giving neither an ID nor a reason. Nothing is stored then. An accepted pass stores on its note event the answers (`rule_changes: [{ ticket, parts, rules? | reason? }]`) and the rule parts it saw for every ticket it covered, exempt ones too, each with its declared change (`rule_parts: [{ ticket, parts: [{ key, change }] }]`); its reply says what was recorded. **Epics that already passed are not checked again:** once the epic is out of Inbox and Planning, a ticket is exempt only if every rule part and change it has now was in the set stored with the epic's last pass, found through its readiness results, so a pass sent with `to: 'producer'` counts too. A new ticket, a new declaration, a changed kind (such as change to remove), a removal that exposes a file part or a registry edit lists it again; a part that leaves needs nothing. A pass recorded before this check stored no set: it stays valid and nothing re-checks it, but a new pass on its epic answers every listed ticket. Back in Planning, nothing is exempt. No field is added (SC-006). Decision: [DKT-661](decisions/DKT-661.md).
- **Mid-build scope (DKT-261):** a verifier uses the same `add_note` tool on a non-Bug ticket added after the epic started, once its triage reason and note are recorded. The scope result stores the current ticket version and note. The ticket creator's agent label or session is refused with `validation`, `details.fields.scope: 'same_actor'`. A fail requires `letter` or `spirit` among its reasons and opens one owner scope question on the epic when the Build writer is enabled. A pass moves the ticket to Ready when its other gates pass. `shared/src/workflow/scope.ts` defines when to use each reason and the ordered tie-break.

#### `put_document`
**Description:** "Version an item or project document. Inline up to 25 MB; larger: POST /agent-upload."
- **Input:** `item_id?` or `project`, `name` (a file name, ≤ 120), `kind: 'planning'|'packet_attachment'|'other'`, `content_text?` or `content_base64?`, `mime?` (guessed from the name if omitted), `reopen_approval?: boolean`, `reason?` (required with `reopen_approval: true`). Planning `workplan.md` is an unpinned agent work plan; `spec.md`, `plan.md` and planning prototypes are owner-approved design versions.
- **Output:** `{ document_id, version_no, document_version_id, sha256, size }`.
- **Errors:** `validation` (size, missing content or reopen reason); `approved_document_protected` for an agent edit to a currently pinned design version. Use `workplan.md` for breakdown corrections or reopen approval with a reason for a real design change; the reason appears in the next approval request.
- **Large files:** `POST /agent-upload` (multipart, bearer auth; fields `item_id` or `project`, `name`, `kind`, `file`) returns the same output. 500 MB maximum.

#### `link_artifact`
**Description:** "Link external evidence: a PR, CI run, deployment, test report or URL. A link is evidence, never approval."
- **Input:** `id`, `kind: 'pr'|'ci'|'deploy'|'test'|'url'`, `label` (≤ 120), `url?`, `state?` (for example `passed`, `merged`).
- **Output:** `{ artifact }`.

#### `report_commit`
**Description:** "Record each commit and whether pushed. Older packet commits become stale; clean confirms worktree triage."
- **Input:** `id`, `sha` (7–40 hex), `branch?`, `message?` (first line, ≤ 200), `pr_url?`, `pushed?: boolean = false` (true once the commit is on the remote; it updates the run's `pushed_sha`), `clean?` (DKT-158: a triage agent verified the ticket's worktree clean with this commit pushed as its head; needs your own `run_id`, `pushed: true` and `branch`, which must be the lead's branch (its workspace record, else the branch its claim named; with neither, it's refused), else `validation`. It sets the item's lead run's workspace `head_sha`, `pushed_sha`, `branch`, `dirty: false` and `clean_verified_at`, for a retried takeover).
- **Output:** `{ recorded: true, stale_packets: [{ item_id, packet_id, round }] }`.
- **Note:** Reporting the same SHA for the same item again is a no-op.

### 5.7 Review and the owner

#### `submit_packet`
**Description:** "Send checked work with its branch, changed_files and commit to the owner. No code: built_from_documents. Details: docket-review-packet."
- **Input:**
  - `id`, `built_from_commit` (recorded with `report_commit` if not already) or `built_from_documents: [{ name, version }]` (DKT-60 FR-115, §5.17: document versions on the item, for a Design or Exploration ticket or a Release ticket or epic release whose epic changed no code), `estimate` (for example `"10 min"`);
  - `hr_item_ids?` (defaults to every declared item; a moved item stays decided and is never added automatically after Build changes);
  - `how: string[]` (1–15 steps). The first starts `Verify target:` and names a URL or `document <name> vN`; it cannot point to the production URL derived from server configuration. A Release ticket or epic release first step names the project's configured Workflow `Review environment`, its URL and candidate version. If that switch is unset, unreadable or explicitly `merge`, packet validation retains the legacy `docket-dev` name requirement. Names match as whole tokens with whitespace normalized, anywhere outside the URL. This packet compatibility fallback does not change the workflow engine's `merge` default for an unset switch;
  - `checked: [{ text, provenance, evidence }]`;
  - `gaps?: string[]`;
  - `failed_check_proposals?: [{ check_id, gap_index }]` on an Epic Release: freeze each named FAIL check, nonblank evidence and selected gap in the packet hash; owner consent is separate;
  - `attachments?: [{ document_version_id, caption? }]`;
  - `changed_files?: string[]` (decision 36: every file the work changed, repo-relative, ≤ 2,000) and `branch?` (§5.15);
  - `agreed?: string[]` (DKT-657): after the owner chose *Let's discuss* on the open packet, what you agreed, one plain sentence each (≤ 300 characters, ≤ 10). Required then, refused otherwise. The lengths of `how`, `checked`, `gaps`, `attachments` and `built_from_documents` (§3 Types) are checked on receipt and not repeated in the tool list.
- **Output:** `{ packet_id, round, display_id: 'pkt-9c0e', item: ItemSummary, held_undeclared?: string[], held_design?: DesignHold }`. `held_design` (decision 39; §5.15) is present while an unapproved change to an approved design keeps the packet's review gate closed. `held_undeclared` (decision 36) lists the parts the changed files touch that the item didn't declare; it is present only when the packet is held for the owner.
- **Errors:** `validation`:
  - no declared human review items, so close with `set_status` instead;
  - no first-step verify target, or a production URL;
  - a packet is already open and no Build ticket has closed since it was sent, or Build is still open (unless the owner is discussing it, below);
  - `agreed` missing while the owner discusses the open packet, given without such a talk, or not in plain words (`details.fields.agreed`);
  - a failed agent check exists without a gap explaining it; this submission rule only permits owner review and is never itself a Done waiver (DKT-802 requires a typed proposal and explicit owner Confirm);
  - the item is blocked.
- **`release_gates`** (decision 67, DKT-155, DKT-802): the item is its epic's Release, or an epic releasing on itself (DKT-151), and one or more gates remain open; as on `set_status`, with "can't move to Review". Review allows checks marked `after_review` and work steps to remain open. Done requires them settled except an evidenced failed built-in Epic check with active typed owner consent bound to the current reviewed packet and unchanged check snapshot.
- **Notes:**
  - Submitting doesn't end your run. Usually you call `finish_run` next and stop.
  - On an epic releasing on itself, this submits an epic-level Release packet. The item read exposes each check's `after_review` and the open packet's `verify_target` for the Release tab.
  - After the owner discussed the open packet ([DKT-657](#dkt608)), a new packet with `agreed` replaces it from Review: the old round is withdrawn with reason `replaced`, the item stays in Review, and the owner sees what was agreed first. Only the run that answers for the review (the item's lead, or its epic's lead when the item has none) may send it; anyone else gets `forbidden`.
  - When an epic Build ticket closes after an open round was sent and Build is finished again, the producer's `submit_packet` atomically withdraws that round with reason `replaced` and sends the next round. The new round says which one it replaces. The owner need not withdraw the old round; a decision on it made first still stands. Checks marked `after_review` may remain open until the owner accepts.

#### `get_review`
**Description:** "Read owner decisions by round. 'changes' became steps or Bugs (result_ref); moved items are not verified."
- **Input:** `id`.
- **Output:** `{ rounds: [{ packet_id, round, state, stale, built_from_commit, submitted_at, decided_at, discussion?: { started_at, text }, agreed?: string[], items: [{ hr_item_id, text, decision: { kind, note, into, follow, result_ref }|null }] }] }`. `discussion` (DKT-657) is on the open round the owner is discussing; `text` is what they wrote, only for the run that answers for the review (else null), and that read counts as told. `agreed` is what the round's agent listed after a talk.

#### `ask_owner`
**Description:** "Ask owner; read get_item. reach project/all needs rule; can_wait: ticket or later; gap: permission, role=agent."

Ask one question per distinct decision, name its `reach`, and use `can_wait` only when that answer can wait for a later ticket.
- **Input:** (decision 47, DKT-36) `id`, `question` (one plain sentence ending in `?`), `context` (what is going on, for someone who has not seen this work), `why_it_matters` (what is affected and why it needs the owner), `options` (2 to 4 of `{ label, description, consequences, recommended? }`, with `recommended: true` on exactly one and labels that differ), `recommendation_reason`, `details?` (technical notes, IDs and links), `reach?: 'ticket'|'epic'|'project'|'all'`, `rule?: { text, replaces? }`, `can_wait?` (a ticket ID or `later`), `replaces?`, `agreed?`, optional `form`, optional `gap`, optional `proposed_grant`, and `mid_epic_cause?: 'planning_gap'|'execution_miss'`. `gap` is only for a question that asks permission for an action: it names exact `operation`, `target`, `environment`, `role`, and the server-evaluated `uncovered_field`. Its older plain form (`kind: 'non_action'` with `category`, `choice` and `boundary`) is still accepted, and ignored. An answer to a question without an action gap never creates protected-action authority. During an epic's Build, omitted `mid_epic_cause` defaults to `planning_gap`; the postmortem counts both causes. Limits are in §3 Types.
- **Proposed grant (DKT-334):** On an action gap, `proposed_grant` is `{ approve_option, grant }`. `approve_option` is an exact label from `options`; `grant` contains the typed confirmation fields `project`, `scope`, `descendants`, `operation`, `target`, `environment`, `role`, `required_outcome`, `red_lines`, `delegated_choices`, `owner_only_choices`, `max_uses`, `expires_at`, and optional `supersedes_id`. The project must match the asked item, and the four exact action fields must match the gap. An agent's proposal must use item scope for the asked item, no descendants or supersession, one use, and an expiry after now and within 30 days. The tools/list input advertises this as an object to stay within its budget; the server checks the complete strict shape and these bounds before storing it. The owner sees every field in the answer dialog and may edit all except role; wider scope, more uses or longer expiry show a warning and remain the owner's choice. Only a choice of `approve_option` with the reviewed `grant` in that same answer confirms it; another choice or free text creates no grant. Agents should include this proposal when asking for an exact protected operation, so the owner need not type the fields later.
- **How far the answer reaches (DKT-647)** <a id="dkt647"></a>
  - `reach` says where the owner's answer applies: `ticket` (only the ticket the question is on), `epic` (its epic with all tickets), `project`, or `all` (every project). A new question without it is refused, and the message names the field and the values that fit this item. `ticket` doesn't fit an epic, nor `epic` a ticket without one.
  - `project` and `all` set a rule. They need `rule: { text }`, the rule in one sentence, in plain words like the other fields. `rule.replaces` names the active decision, or the rule question that is still open, that it replaces: one of this project, or of any project with reach `all`. A rule with a smaller reach is refused.
  - A planning request and a permission are only about the item they are on: `epic` on an epic, `ticket` on a ticket, and no `rule`. Anything wider is a question of its own.
  - `can_wait` says that the answer isn't needed yet: the ID of the ticket in the same epic that needs it, or `later` while the epic is in planning and has no such ticket yet. It is refused for a planning request, for the ticket the question is on, and for a ticket that is in another epic, done, canceled or archived. Leave it out when the answer is needed now.
  - No option may be named "None of these", in any case, spacing or punctuation: the owner always has that answer.
- **Replacing a question and asking again (DKT-666)** <a id="dkt666"></a>
  - `replaces` names an open question of the same item that the caller may withdraw (`withdraw_decision`): the run that asked it, or the item's current lead once that run has ended. The new question is stored and the old one closed in one write; if the new one is refused for any reason, the old one stays open. The old one leaves Needs you, its history says what replaced it ("… replaced a question: “old” with “new”", with `replaced_by` in the event), and the new one stores what it replaces. A replaced question can no longer be answered or approved, also from a page that is still open; a replaced permission question grants nothing, and the new question carries only its own limits.
  - Refused, with what to do instead (`validation`, `details.fields.replaces`): an ID that names no question, a question of another item, one that was answered or withdrawn already, and one that Docket asked itself. A caller that may not withdraw it gets `forbidden`, with the coordinator's call to use instead.
  - `agreed` lists what was agreed in a talk about the replaced question, one plain sentence each. After the owner chose *Let's discuss* it is required; without `replaces` it is refused.
  - The same question asked again by the same run or session returns the open one and stores nothing. A ticket in `can_wait` on the second call ties the open question to that ticket, also one that waited for `later` (event `question.wait_set`). Another `reach`, `rule`, a `can_wait` of `later`, or other words the owner reads (`question`, as for a permission asked again for the same action, `context`, `why_it_matters`, `options`, `recommendation_reason`, `details`, or a permission's limits) make it another question: it is refused with the open question's ID and how to replace it (`replaces`), so an open question is never returned for something else.
  - "Already decided" (see Output) leaves out decisions written by the owner's answer to a question on the same epic, or on the item itself without an epic, so a follow-up question reaches the owner. A question that names what it replaces, in `replaces` or `rule.replaces`, isn't checked at all.
- **The answer becomes a decision (DKT-570)** <a id="dkt570"></a>
  - **One per answer.** In the same change as the owner's answer, Docket writes one owner decision linked to the question: its title is the question (clipped to 120), its text `Question: …`, `Rule: …` (when there is one) and `Answer: …` (the readable answer, so "None of these" stays the owner's own words). It goes where the reach says: the ticket, its epic, the project, or every project (`scope.kind: 'all'`). Without a recorded reach it goes on the item that asked (an epic on the epic). This happens with several questions switched on or off.
  - **No second record.** Planning forms, scope choices, known gaps and permissions keep the record they had; a permission grants exactly what the owner confirmed. An agent that publishes the same answer again (`relayed_from` names the question, or the same text) after the answer was given gets the answer's decision back, and nothing new is written; before that it is an ordinary publish.
  - **A rule that replaces a decision (DKT-653).** When the rule names a decision it replaces (`rule.replaces`) and that decision is still active when the owner answers, the answer's decision supersedes it in the same change: `list_decisions include_inactive` shows it `superseded`. Until the answer is given, agents still read the old decision as active, with no `superseded_by_id`, everywhere they read decisions, and withdrawing, superseding or linking it gets `conflict`; then they see only the new one. An answer limited to the epic sets no rule and supersedes nothing; a decision withdrawn first stays as it is. No rule replaces a project pause: `ask_owner` refuses a `rule.replaces` that names one, for every reach ("A pause is lifted with Resume, not replaced by a rule.").
  - **Undo and withdraw.** The owner's Undo of the answer removes its decision (withdrawn, "Its answer was undone."); a decision it superseded is active again; an undo of that undo is refused and changes nothing; answering again writes one new decision. The owner withdrawing an answered question withdraws its decision in the same event, and Undo restores both.
  - **Who sees it.** An agent sees an answer's decision only once that answer was given to its agent (DKT-649): until then the answer is given once, to its own agent, and other agents learn only that it exists; naming the decision gets the refusal an ID that doesn't exist gets (`withdraw_decision`, `set_decision_build`, `supersedes`, `rule.replaces`, a mid-flight citation). From then on it is an ordinary owner decision for every agent in its scope. A moot or withdrawn answer is never given, so its decision never shows. The owner sees it at once. A ticket's answer decisions also show from its epic. A decision for every project shows to every project's agents in `get_context` and `list_decisions`.
  - **Not a request.** It never shows in Needs you. "Already decided" leaves out answers on the same epic ([DKT-666](#dkt666)); one from another epic counts like any decision.
  - **A changed answer (DKT-668).** When the owner changes an answer before an agent has it, the agent only ever gets the new one, and the old decision never reaches it. A rule's reach changed between *Only this epic* and the project decides the decision it names: agents read it as the last answer they were given leaves it (replaced by a rule, in force otherwise), and it switches when the new answer is given. After an agent had it, the next agent to read it (also after another agent took over the item) gets it once, as a new answer, with "The owner changed this answer after you had it. Before: …" after it; the old decision is then `superseded` by the new one and stays readable with `include_inactive`. Until the new answer is given, agents read the old decision as in force, as for a rule that replaces one. No tool field changes.
- **Grant role (DKT-338):** `proposed_grant` and `grants.confirm` accept only `role: 'agent'`, matching `reserve_grant_action`. Validation names `agent` as the allowed role. Owner grant forms offer only Agent; previously confirmed grants are unchanged.
- **Planning forms (DKT-258, DKT-290):** optional `form` is `{kind: 'confirm_outcomes', outcomes}` or `{kind: 'approve_planning_set', documents: [{name, document_version_id}]}` on an epic. Use the exact two option labels `Confirm outcomes` or `Approve planning set`, then `Request changes`. Submission pins current design versions (`spec.md`, `plan.md` and every planning prototype); `workplan.md` is never in the set and a stale design set is refused. The set form gets a server-computed changed-lines `diff` (≤4,000 characters), the reason supplied on a design reopen, and links to full versions on re-approval. The owner answer route records the owner decision and pins; an agent cannot answer it.
- **Outcomes and how far each reaches (DKT-648)** <a id="dkt648"></a>
  - `outcomes` can be a list of 1 to 20 entries `{ text, reach, ticket?, question? }` (`text` at most 1,000 characters): `reach: "epic"` for the epic, or `reach: "ticket"` with `ticket` naming one of its tickets. The owner sees where each applies. One text, the old form, still works and applies to the epic.
  - **Nothing wider.** An entry with `reach: "project"` or `"all"` is refused with "ask this as its own question" (`validation`, `details.fields["form.outcomes[1].reach"]`), unless `question` names a rule question the owner answered for that reach and that you have read; it is then shown apart, below the outcomes, as a rule already agreed on the way, and confirming the outcomes doesn't change it. A question that isn't one (made up, unanswered, answer not given yet, limited to the epic, no rule, another reach or project) is refused the same way (`details.fields["form.outcomes[1].question"]`). A ticket that isn't one of the epic's, `ticket` without `reach: "ticket"`, `question` without a wider reach, and a list of rules only are refused, naming the field. Nothing is written when a call is refused.
  - **The record** the owner's confirmation writes on the epic lists each outcome with where it applies, and the agreed rules apart with their reach and question.
  - **Checked again at confirmation.** If an outcome's reach has changed since you asked (the owner narrowed or changed the cited rule's answer, or the ticket left the epic), the owner's confirmation is refused and nothing is written; the owner sees what changed and Confirm is unavailable. The form keeps your options and recommendation; an answer of *Request changes* is the owner's own choice, and its note starts with "These outcomes changed since the agent asked." and what changed at each outcome. Ask again with the outcomes as they are now.
- **Planning decision length (DKT-437):** the full outcomes remain on the question and the full document version list remains pinned in the planning approval row. The owner decision cites the question ID and includes outcomes or document names and versions until the 4,000-character limit; truncated outcomes end with an ellipsis and a pointer to the question, and a truncated set ends with `+N more`. `ask_owner` validates the resulting decision text before storing the question; an oversized form is refused with a validation error while the owner can still submit 4,000 outcome characters or 50 document versions.
- **Plain-language guard:** every field except `details` is refused if it contains a Docket or tool ID (`dec_…`, `dv_…`, `run_…`, `q_…`, `ctx_…` and the other prefixes), a commit hash of 7 to 40 hex characters, a code path or a link. Ticket keys such as GF-243 are allowed. The check is deterministic and never judges reading level.
- **Output:** `{ question_id }` for an uncovered choice, `{ covered: { grant_id, version } }` when an exact active grant covers the action, or `{ settled: { matches: [{ kind: 'decision'|'approved_design', id, title, excerpt }], next } }` for a preflight match before storing a question (DKT-114 FR-003; DKT-121). Matches use active project/epic/ticket decisions except unconfirmed relayed instructions, plus the planning document versions current at the ticket's or epic's last Ready transition. `id` cites a decision or immutable document version, and the document title names its file and version. At most 3 matches, each title ≤120 and privacy-safe excerpt ≤240 characters, and `next` ≤160 characters; an agent may retry with a narrower question.
- **Errors:** `validation` (a field about how far the answer reaches, or what the question replaces, is missing, doesn't fit or isn't available yet, named in `details.fields` with what to change; a second planning request is already open on the epic; the message says the owner can answer it, its asking run can withdraw it by naming `run_id`, or replace it with `replaces`, or another agent can ask its coordinator to withdraw it; a field breaks the contract, named with what to fix), `forbidden` (`replaces` names a question the caller may not withdraw), `clarify_incomplete` (a planning set lacks owner-confirmed outcomes), or `conflict` (submitted document versions are stale). An unread answer never refuses another question, including one asked by the answer's own agent. A call in the old single-text shape gets a `validation` error that spells out the new shape.
- **Unread answer with a newer question (DKT-400):** `get_item`, `get_context` and `recovery_report` show every deliverable ready answer and every open question on the same read, marking only answers they actually show ([DKT-649](#dkt649)). Another agent sees the open question without receiving or consuming that answer. The most urgent open question appears in `open_question`. A run stays `needs_input` while it has another needed open question; an unread answer still holds an existing permission. The owner's item page shows an undelivered answer even when a newer answer was delivered; the newest answer retains its own delivery status in Your answers. An unpinned item decision wait waits for the item while it has an unread answer and an open question ([DKT-650](#dkt650)).
- **Every question and answer in one read (DKT-649)** <a id="dkt649"></a>
  - **Given once, in every read.** `get_item` (standard or full), `get_context` and `recovery_report` mark an answer as given in the same step that shows it, through one function, and only answers still in the finished reply. A second read, or a new lead after a takeover, doesn't get it again.
  - **A cut reply marks nothing it left out:** a summary view, `fields` without `open_question`, or a small `get_context` budget. Those answers stay unread and the reply says they are there: `get_item` adds `unread_answers: N` (text `not shown: N ready answers; read with get_item GF-14`), `get_context` a `truncated_sections` line. `known` never hides a ready answer: `get_item` and `get_context` return it in the changes-only reply (DKT-571).
  - **Several questions in one read.** A read with more than one question adds `questions`: the ready answers for this agent (oldest question first), then the open questions by urgency (needed, being discussed, can wait), then answers that belong to another agent. Each entry has its `state` and, when recorded, its `reach`; an answer has the picked `choice` (option, whether it was recommended, note) and the reach the owner gave it. "None of these" comes as text (`None of the offered options was chosen. Note: …`) without `choice`, never as a picked option. `open_question` stays: the most urgent open question, else an answer. It carries `state` only when it can wait or is being discussed. With one question the reply is as before plus its reach (about 3 tokens).
  - **Who may read is unchanged** (`rights.mayRead`): another agent sees that an answer exists (`answered_at`, text `answered 10:00Z; only its own agent gets the answer`), not what it says, and a reach the owner narrowed is part of the answer. Reading an answer hands over no permission: grants and permissions are only what the owner approved.
  - **Closing an item** (Done, Canceled or archived) withdraws all its open questions at once, not 100 at a time, and a run still waiting on them is open again (cancel ends the run itself).
  - **The owner's** reads are unchanged: the newest question with its answer, no list.
- **When answers reach the agent (DKT-650)** <a id="dkt650"></a>
  - **An answer is ready** for its agent when the owner sends it (*Send these now*, or *Send* on the only question), at once when it is the only one (nothing else of the epic and its tickets is open or waits to be sent), or 2 minutes after the owner's last answer on the epic. Until then every read shows the question as still open, without the answer. A read gets every ready answer, also while needed questions are left.
  - **Telling the agent.** A ready answer is told once: `question.answers_sent` on its item (the owner as actor) wakes a hosted chat and ends an item wait, and the coordinator's relay goes out. With a needed question left on the item, the hosted chat and coordinator relay wait until *Send these now*; a run-scoped `docket-wait` still ends when that run's own answer is ready. A single answer saved alone is told by its `question.answered`, as before; an answer that waits has `held: true` there and wakes nobody through the chat or relay.
  - **One relay for answers that go together.** Answers sent together for one coordinator share one relay: one `relay_id`, one `question.relayed` with the summary as before. An answer sent before that relay's first recorded attempt joins it without another coordinator message; a quiet `question.relay_joined` records its exact join position. After an attempt, acknowledged or not, it gets a new relay. Another coordinator's relay on the same item follows once the first has its attempt. `ack_question_relay` accepts any answer of the relay. Undoing one answer takes only it out of the relay.
  - **Audited discard (DKT-806).** A host skip writes its append-only audit and durable intent before calling `record_question_relay_discard` with the exact feed cursor E and timestamp anchor. A coherent scan fixes E at its completed end; a later event cannot widen that audit. An unscannable hold uses the current cursor and marks its backlog unknown. The authenticated relay client retires only pending, zero-attempt relays whose originating event is at or before E. A relay created after E survives. Answers joined to a retired relay after E detach, including an answer saved before E but joined later; the owner sweep emits one fresh `question.relayed` after E. The host probes quiet feed types when E is a quiet event, then advances its cursor only after the server echoes the matching boundary. Refusal or unknown outcome preserves the hold and replays the same audit ID. A known relay dropped before an attempt uses the same boundary. Quiet join and discard events neither wake an agent nor consume its answer.
  - **The run** is `needs_input` while a needed question it asked is open; a question that can wait doesn't hold it. It is `open` again once the owner answers its last needed question, before the agent reads; reading still gives each answer once.
- **A question that can wait (DKT-654)** <a id="dkt654"></a>
  - **It holds only its ticket.** `claim_lead` on the ticket named in `can_wait` is refused (`validation`, `details.question_id`) while the question is open, waiting or needed; `search_items` `ready_to_start` leaves that ticket out. The item that asked isn't held by it while it waits.
  - **It becomes needed now** when the last thing before its ticket is being built, when nothing is before its ticket and the epic is Ready, or, with the reason, when its ticket is canceled, done or leaves the epic. Docket works this out on every read; nothing has to run.
  - **Planning goes on.** Only questions that hold the epic hold its planning steps. `ask_owner` with `form.kind: "confirm_outcomes"` is refused (`validation`, `details.question_id`) while a question needed now is open on the epic.
  - **"later".** The epic can't move to Ready while a question on it or its tickets waits for "later": the refusal (`validation`, `details.question_id`) says to tie it to a ticket (ask it again with `can_wait` set to that ticket) or have the owner answer it.
  - **Permissions.** An existing grant can be relied on while only a question that can wait is open. A permission question (also one that can wait), a question needed now, and an unread answer hold it: `reserve_grant_action` and a covered `ask_owner` are refused with `conflict` even while the run is open.
  - **Docket's own questions.** Docket asks about known gaps or scope beside other open questions; only an open question of the same kind is in the way. A known-gaps refusal to a lead that left out `run_id` names the run whose answer to read first.
- **When the owner puts a question off (DKT-655)** <a id="dkt655"></a>
  - **Eligible question.** An agent's question that is needed now: not a planning request (outcomes, approval), not one Docket asked itself, not one being discussed, and never one tied to a ticket (put off, or asked with `can_wait` naming a ticket): needed again, it stays tied to that ticket. One asked with `can_wait: "later"` can be put off once planning is over. The owner picks a ticket of its epic that hasn't started and isn't next yet.
  - **What the agent reads.** The question then waits for that ticket exactly as one asked with `can_wait` does: `state: 'waiting'`, it holds only that ticket (`claim_lead` on it is refused naming the question), and it is needed again when that ticket is next. It is still open: the owner can answer it at any time, and the agent can still replace or withdraw it.
  - **Telling the agent.** One `question.wait_set` event on the item, the owner as actor (an agent's own tie writes the same type as the agent): it wakes the epic's hosted chat once, and ends `wait_for_condition` on that question, when it was put off after the wait began, or on its item, once no needed question is left there. For a run-bound item wait, the deferral must concern that run and leave it with no needed question, even if another run still has one. The run that asked is `open` again unless another needed question holds it. The owner's *Undo* within a minute puts both back.
- **When the owner chooses *Let's discuss* (DKT-608)** <a id="dkt608"></a>
  - **Eligible question.** An agent's question, an outcomes question or a planning approval. Docket's own questions (scope, known gaps) can't be discussed. Reviews: below.
  - **What the agent reads.** The question stays open with `state: 'discussion'` and `discussion: { started_at, text }`; `text` is what the owner wrote (or null when they wrote nothing), given to whoever may read the question (`rights.mayRead`, also the next lead after a takeover) and null for anyone else. Text clients read it as `the owner wrote: …` under the question. It shows on every read while the talk goes on.
  - **Telling the agent.** One `question.discussion_started` event on the item (the owner as actor; its summary carries none of the owner's words): it wakes the epic's hosted chat once, and ends `wait_for_condition` on that question or its item. The run that asked is `open` again unless another needed question holds it.
  - **On the next call.** The run that leads the asking item now (after a takeover the run that took over, else the item's current lead), when it may read the question, is also told once on its next mutating call, a heartbeat included, in `warnings`: `The owner wants to talk about your question “…” on RCP-17. They wrote: “…”. Talk in the epic's chat if you have one, then ask again with replaces and agreed, or withdraw it with a reason.` (all the owner wrote, up to 2,000 characters; without *They wrote* when they wrote nothing). A `get_item`, `get_context` or `recovery_report` by that run that shows the discussion counts as told, so no notice follows it. Any other run, a former lead included, may still see the discussion in its reads, but that tells nobody. `release_lead` and `finish_run` don't take it, so the next lead is told. Other agents get no notice.
  - **The work still waits.** A discussed question doesn't count in Needs you, but it holds its item as before: planning steps, Ready and `claim_lead` on a ticket it waits for stay refused. Chat messages never answer, approve or move anything on.
  - **It ends** only when the owner answers it, the agent replaces it (`ask_owner` with `replaces` and `agreed`, required here, which the old question's history keeps), or the agent withdraws it with a reason (`withdraw_decision { question_id, reason }`). Discussing can't be undone; the owner's way out is to answer.
  - **On a ticket or release review (DKT-657).** The owner can discuss an open packet too. It stays open and undecided, still holds its ticket or release as an open review does, and isn't counted. The run that answers for it, the item's lead or, when the item has none, its epic's lead, is told once in `warnings` of its next mutating call: `The owner wants to talk about the review of RCP-12 (round 1) before deciding it. They wrote: “…”. Talk in the epic's chat if you have one, then submit a new packet with agreed, or withdraw this one with withdraw_decision (packet_id …, reason).` `get_review` shows it as the open round's `discussion`. A wait on the packet or its item ends at `packet.discussion_started`. While it is discussed, `set_status` by any agent on the item is `conflict` (`details.reason: in_discussion`), saying why and what to do. It ends when the owner decides it or asks for a fresh packet, when the agent sends a new packet with `agreed` (`submit_packet`), or when it withdraws it with a reason (`withdraw_decision { packet_id, reason }`).
  - **A quiet talk.** A day after it started and still not ended, the epic's producer gets the problem `discussion_quiet` (in `get_context` `problems`), naming the question. Docket works it out on every read; nothing is scheduled. After a further day it goes to the coordinator, as every problem nobody fixes.
- **A request that is out of date (DKT-658)** <a id="dkt658"></a>
  - **Retired, not answered.** When the open known gaps of a ticket change while Docket's question "Approve moving … to Ready with these gaps?" is open (a gap added, removed, reworded or settled), or a spec, plan or prototype of an epic gets a new version (or a prototype is added) while its `approve_planning_set` request is open, Docket withdraws the request in that same write, with what changed as the reason. Outcomes to confirm aren't retired: a changed outcome shows as in [DKT-648](#dkt648).
  - **Told once.** The run that leads the asking item now, when it may read the question, is told once in `warnings` of its next mutating call (the same path as *Let's discuss*; the call that made the change counts): `Docket withdrew its question “Approve moving RCP-12 to Ready with these gaps?” on RCP-12: the known gaps changed after the owner was asked, so the owner can no longer answer it. To ask again, move RCP-12 to Ready with set_status ready: Docket asks about the gaps as they are now.` For a planning set: `Docket withdrew your question “…” on RCP-9: spec.md has a new version after the owner was asked, … Ask again with ask_owner, with the request as it is now.` Reads don't show withdrawn questions.
  - **The owner's answer** to it is refused (`conflict`, "Docket withdrew this request: Since you were asked, … Nothing was saved."), so nothing is approved or stored.
- **The answer** arrives once in `get_item`, `get_context` or `recovery_report` (`open_question` or `questions`, [DKT-649](#dkt649)) for the authenticated asking run, its exact recorded coordinator, or the exact server-issued MCP session that asked without a claim. The coordinator supplies the original `run_id`, matching `agent_label` and `coordinator_dispatch_id`. A no-claim question stores `asking_session_id` and `asking_client`; a different session cannot deduplicate or consume it. When no eligible current item lead can receive a lost no-claim answer, `POST /api/questions/:id/successor` lets the owner review an eligible live server-issued replacement session after the first stream is gone. The owner action records `question.successor_reviewed`; it does not authorize a grant or protected action. After the bound run ends through release, owner handoff, lease expiry or finish, the item's next authenticated lead run can receive and mark the unread answer read while its lease is valid; the question keeps its original run and owner provenance. A normally finished original run can collect its answer until another lead claims; its exact recorded coordinator may still relay it after that end. An open bound run with a valid lease remains protected from other runs. After a takeover the answer is pinned to the recorded taker run while that run is live: a lead of the item or its epic, not parked, with a valid lease. When none is live or none was recorded, the item's current lead receives it under the same rule as after a release (DKT-550). Other reads cannot reveal or consume the answer. `answer` is readable text; a picked option reads `Chose: <label> (the recommended option). Note: <note>`, so text-only clients see it. Structured clients also get `choice: { option, recommended, note }`, absent for a free-text answer. Questions asked before decision 47 keep their text and have no `choice`.
- **No-claim session successor (DKT-297):** An unread session-bound answer stays exclusive to its asking session while that session has an open event stream or activity within `DOCKET_LIVE_WINDOW` (two minutes by default). Once it is gone, the item's current active, non-parked lead can receive and mark the answer read through its exact run and session while its lease is valid. This does not change the question's original session and owner provenance or authorize a child, expired, parked, random or other-item run. An explicit owner-reviewed successor remains pinned to the selected session and a valid related lead.
- **No-lead settlement (DKT-384):** The owner-only successor read uses its existing `note` field to name the next claimant when an answered, unread question has an ended asking run, no current lead and no live recorded taker; a lost no-claim asking session also gets that note when no live candidate or reviewed successor exists. The owner may call `POST /api/questions/:id/dismiss` with a plain `reason` to mark such an answer moot; the named coordinator may use `withdraw_decision { question_id, reason, coordinator }`. The answer remains in history, while `open_question`, owner pending counts and later delivery exclude it. Existing empty owner dismiss requests continue to work only for unanswered older questions. A current lead, delivered answer or unrelated agent is refused.
- **Owner read fields (DKT-147):** `GET /api/items/:id` and `/api/needs-you` parse `questions.form.gap` with the same typed schema as `ask_owner`. A legacy form has no gap; an invalid stored gap is omitted without creating authority. Item detail adds nullable `latest_question_status: { question_id, answered_at, coordinator, relay_state: 'none'|'pending'|'attempted'|'acknowledged'|'withdrawn'|'discarded', relay_attempt_count, relay_acknowledged_at, delivered_at, read_by_agent_at }`. The last two names reflect the one persisted run-bound read timestamp. Relay acknowledgment and unrelated reads leave them null; no answer body or session ID enters this status.

#### `ack_question_relay`
**Description:** "Acknowledge a recorded coordinator relay without reading its answer."
- **Input:** `question_id`, `coordinator`, matching `agent_label` and the original recorded `dispatch_id`. The schema rejects `run_id`, so an acknowledgment cannot resume the implementer run.
- **Output:** `{ question_id, coordinator, acknowledged_at }`.
- **Boundary:** acknowledgment requires a recorded delivery attempt and a currently registered coordinator; it leaves the answer unread and the asking run as it was. It acknowledges the relay the answer went with (its `relay_id`), which other answers may share ([DKT-650](#dkt650)).

#### `record_question_relay_attempt`
**Description:** "Relay client: record an idempotent attempt before sending an answer pointer."
- **Input:** `relay_id`, stable `attempt_key` and the original recorded `dispatch_id`. The schema rejects `run_id`, so this bookkeeping write cannot resume a parked run.
- **Output:** `{ relay_id, attempt_count, state }`. A repeat with the same key is idempotent; an unrelated run or dispatch is rejected.

#### `record_question_relay_discard`
**Description:** "Relay client: retire zero-attempt answer relays through one audited feed cursor."
- **Input:** durable `audit_id`, exact `through_cursor` E and `anchor_at` (null at zero), optional known `relay_id` and `dispatch_id`, and optional matching `idempotency_key`. The schema has no `run_id`.
- **Output:** `{ audit_id, through_cursor, anchor_at, discarded_count, detached_count }`. Only the authenticated relay client may call it. A repeated audit ID with changed arguments is refused. The server checks E and its anchor, retires only matching pending zero-attempt relays created at or before E, and detaches unread answers joined after E for a fresh relay. An event at E+1 survives. The host must keep the hold and replay the same audit until it receives the exact E and anchor back.

#### `list_grants`
**Description:** "List current typed owner grants and provenance; prose is not authority."
- **Input:** `item_id`.
- **Output:** `{ grants: OwnerGrant[] }`. Each grant pins the owner source event and version, exact scope, action and expiry.

#### `reserve_grant_action`
**Description:** "Reserve one exact protected action before execution; uncertain outcomes hold the slot."
- **Input:** `item_id`, exact `operation`, `target`, `environment`, `role`, and `action_key`.
- **Output:** `{ reservation_id, grant_id, status, lease_expires_at }`. Replay of the same key returns the same reservation; expiry never proves an external action did not happen.

#### `reconcile_grant_action`
**Description:** "Record the reserving run's receipt or uncertain outcome; expiry never permits retry."
- **Input:** `reservation_id`, `status: 'committed'|'uncertain'`, `receipt?` (required for committed).
- **Output:** `{ reservation_id, status }`.

#### `record_delegated_choice`
**Description:** "Record a delegated choice by index and bounded reason under a current reservation."
- **Input:** `reservation_id`, zero-based `choice_index`, `reason_code` (`fit`, `clarity`, `reversibility` or `owner_preference`).
- **Output:** `{ reservation_id, grant_id, grant_version, choice_index, recorded: true }`. The reservation, owner provenance and grant are rechecked before the event is written.

### 5.8 Decisions

#### `publish_decision`
**Description:** "Record scoped decisions with rationale for other agents. Supersede agent, never owner decisions; owner relays need provenance relayed and relayed_from."
- **Input:** `project`, `scope: { kind: 'project'|'epic'|'label'|'item'|'all', id? }` (`id` is required except for `project` and `all`), `title` (≤ 120), `decision` (≤ 4,000, Markdown), `rationale?` (≤ 4,000), `supersedes?: decision_id`, `building_ticket_id?: item_id`, `build_kind?: 'code'|'agent_file'`, `provenance?: 'agent'|'relayed'` and `relayed_from?` (≤ 200; DKT-60 FR-406, §5.18).
- **Output:** `{ decision: DecisionRecord }` (`authority: 'agent'`).
- **Relayed** (DKT-60 FR-406; §5.18): `provenance: 'relayed'` records an owner instruction you pass on, and `relayed_from` (required with it) says who said it, when and where ("owner in chat to the coordinator, 2026-11-27"). Any scope goes to the owner's decision cards; `get_context` and `list_decisions` show it `(relayed, unconfirmed)` until the owner confirms it, and it never unlocks a protected action.
- **Owner words in a Docket chat** (DKT-307; BUILD_SPEC §5.74): `provenance: 'relayed', relayed_from: '<message id>'` or `relayed_from: 'chat:<message id>'` cites an owner-authored `cm_…` message in the chat of the calling turn. Docket verifies the message and turn association, stores verified sources as `chat:<message id>`, links the decision to that message, and shows “From your chat message” with the existing owner Undo action. An unverified source stays as written, relayed and unconfirmed under the rule above. This is owner-message provenance, distinct from an owner-route decision. No `publish_decision` field, tool description or result text changes for this rule.
- **Every project (DKT-570):** `scope.kind: 'all'` is a decision for every project. Only the owner records one; an agent gets `forbidden` with "Only the owner decides for every project. To propose it, use ask_owner with reach all." An agent's publish of an answer the owner already gave returns that answer's decision ([DKT-570](#dkt570)).
- **Errors:**
  - `forbidden` (superseding an owner decision; scope `all` from an agent);
  - `validation` (scope doesn't exist or is in another project; limits; a secret);
  - `not_found` (`supersedes`).

#### `set_decision_build`
**Description:** "Name the ticket that builds a decision; only the owner may change an owner decision."
- **Input:** `decision_id`, `building_ticket_id: item_id|null`, `build_kind?: 'code'|'agent_file'`, `expected_version?`.
- **Output:** `{ decision: DecisionRecord }`. The record includes `building_ticket_id`, `build_kind`, `build_state` (`waiting_for_ticket`, `waiting_for_deploy`, `waiting_for_approval`, `retired`, or null) and `retired_by` (or null). The effective `status` is `retired` when delivery is proven.
- **Errors:** `forbidden` (agent changes owner record), `validation` (ticket absent, an epic, or another project), `conflict` (stale version or withdrawn/superseded record).

#### `list_decisions`
**Description:** "List a project's decision records, optionally for one scope; active only unless include_inactive."
- **Input:** `project`, `scope?: { kind, id? }`, `in_scope_of?: item_id` (a top-level field; everything that applies to that item), `include_inactive?: boolean = false`, `cursor?`, `limit?`.
- **Output:** `{ items: DecisionRecord[], next_cursor }`, with owner records first, then newest.
- **Every project and answers (DKT-570):** decisions for every project come with every project's list and every `in_scope_of`, and `scope: { kind: 'all' }` lists only them. `in_scope_of` an epic adds the decisions from answers on its tickets. An agent sees an answer's decision only after that answer was given ([DKT-570](#dkt570)).
- **Retirement (DKT-231):** active-only reads omit effectively retired decisions; `include_inactive` includes them with the building ticket and delivery evidence. Unknown running commit or merge ordering leaves a linked decision active as `waiting_for_deploy`.
- **Source provenance (DKT-147):** decision reads for the owner API, `list_decisions` and `get_context` carry `source_event_seq` alongside ID, version and authority. It is the exact active owner `decision.published` or `decision.confirmed` event, or null when missing, unmatched, stale, inactive or undone. Compact decision lines show `owner source unverified` for null. This read field is evidence for a later confirmation input, never approval or a substitute for the write-time source/version check. `GET /api/items/:id` and `/api/items/:id/activity` also add `grant_choice: { grant_id, grant_version, reason_code }` only on validated `grant.choice_recorded` activity rows; other event data is never copied into the read shape.

#### `withdraw_decision`
**Description:** "Withdraw your decision, proposal, question or discussed packet."
- **Input:** exactly one of `decision_id`, `question_id`, `proposal_id` or `packet_id`; `reason` (≤ 500), `coordinator?` (with `question_id`).
- **Output:** `{ decision: DecisionRecord }`, `{ question: { id, text, withdrawn_at } }`, `{ proposal: { id, state: 'withdrawn' } }`, or `{ packet: { id, state: 'withdrawn' } }`.
- **Withdrawing a packet** (DKT-657): only a review the owner is discussing (else `validation`), only by the run that answers for it (the item's lead, or its epic's lead when the item has none; else `forbidden`); a decided or withdrawn packet is `conflict`. Its items go back to declared and the ticket to In progress (an epic releasing on itself back to its release checks). The owner sees the reason on the review page and in the history.
- **Errors:** `forbidden` (an owner decision; a question you didn't ask, don't coordinate and didn't inherit as the item's lead), `not_found`, `conflict` (a question already withdrawn, its answer delivered, or an answered question with a current lead), `validation` (a missing or non-plain reason).
- **Question settlement** (decision 48; DKT-384): the asking run may withdraw an unanswered question. Its recorded coordinator or a registered project coordinator may also withdraw it. Once that run has ended, the item's current lead may withdraw it too, from its own run and session, except a question Docket asked itself (DKT-565); a run that is parked or silent hasn't ended. This also holds for a planning request or a permission request, and withdrawing one approves or grants nothing. A lead that leaves it open gets the owner's answer as after any takeover. The owner may dismiss an unanswered question after its run ends. An answered, unread question with no current lead may be marked moot by the owner or named coordinator with a reason; it stops awaiting delivery while keeping the answer and reason in history. A current lead, delivered answer, unrelated agent or second settlement is refused. Existing withdrawal returns a `needs_input` run to `open`; marking a settled answer moot does not replace or reverse the owner's answer.
- **Withdrawing a proposal** (DKT-254): only the proposing agent may retract a pending agent-file proposal. A run-bound proposal requires that run's current session and client; a proposal without a run uses its recorded client identity. The write records `agent_file.proposal_withdrawn`, sets state `withdrawn`, and removes it from Needs you. Decided or already withdrawn proposals return `conflict`; another agent gets `forbidden`.

**Decision 38 (B44), amended by DKT-340:** no tool changes. Ordinary agent project records and relayed records stay off Needs you; a concrete agent project rule proposal with `Rule change:` and `Effect:` lines keeps its governance owner action. The owner may still confirm, withdraw, supersede or acknowledge a record (acknowledgement keeps `authority: 'agent'`; event `decision.acknowledged`, owner only). `get_context`, `get_item` and `list_decisions in_scope_of` still include every record in scope, project ones included.

### 5.9 Recovery

#### `recovery_report`
**Description:** "After a crash, list runs, workspaces and resources; never prune those in use or at risk. Details: docket-coordinator crash-recovery."
- **Input:** `project?`, `since?` (ISO time; default the last 7 days), `include_briefs?: boolean = false` (include the brief text; otherwise only document version IDs), `cursor?`, `limit?`.
- **Output:**
  ```ts
  { interrupted: [{ item: ItemSummary; run: Run; end_reason: EndReason; checklist: { done: number; total: number };
                    open_question: AgentQuestion|null; questions?: AgentQuestion[]; brief?: string }];
    stale:       [{ item: ItemSummary; run: Run }];
    parked:      [{ item: ItemSummary; run: Run; resume_ready: boolean }];
    workspaces:  [{ path: string; branch: string|null; item_id: string; run_id: string; state: WorkspaceState;
                    head_sha: string|null; pushed_sha: string|null; dirty: boolean|null; unreleased_resources: number }];
    orphaned_resources: [{ resource: Resource; item_id: string; run_id: string; run_ended_at: string }];
    next_cursor: string|null }
  ```
- **Text rendering:** one block per section. An interrupted entry reads like `RCP-15 Pantry inventory schema · interrupted (service_restart) · 2/4 done · ws C:/…/rcp-15 @ 4be1c09 (pushed) · brief dv_…`.
- **Read-only**, except that an answer it shows the caller is given, as in `get_item` ([DKT-649](#dkt649)). It changes no other state; the coordinator acts on it. An entry shows the item's questions as `get_item` does, each answer in full.
- **After a Docket restart (decision 41; B49):** open runs stay open, so a restart adds nothing to `interrupted`. A run silent since the restart may be under `stale` with a `lease_expires_at` still ahead: leave it, because its agent's next call with its `run_id` continues. If it never returns, the lease ends it (`lease_expired`) and it moves to `interrupted`. A child run gets the same window: any call with its `run_id` continues it, and one still silent at the deadline ends as `interrupted` (`service_restart`) without affecting its parent. Children aren't listed under `interrupted`, which is for leads. On a lead, `service_restart` appears only on runs that ended before B49. The output shape is unchanged; the one addition to the contract is the event type `service.restarted` (one per restart that kept runs, with `runs_kept`).

- **Startup orphan repair (DKT-408):** startup housekeeping interrupts an active child whose parent is already ended and emits one `run.ended` event with `parent_run_id`, `parent_end_reason`, and `repair: true`. Repeating startup does not emit another event for that child.

- **Parent-child end (DKT-408):** any path that ends a lead run also ends its open, `needs_input`, or parked children in the same write. An ordinary end gives the child `end_reason: released`; owner release and cancellation propagate `owner_released` and `canceled`. The child's `run.ended` event names the parent run and its end reason. A child ending independently does not end its parent.

---

### 5.10 Agent files (decision 30)

Agents read the agent files and Workflow notes in effect for a project, and change them only by proposing (BUILD_SPEC §5.19; FR-128–FR-130). Shipped in B26 (tasks T159): the two descriptions below, `claim_lead`'s `instructions` (§5.4, with its description), and the server-instructions bullet (§2), in MCP_SPEC, `mcp-copy.ts` and the snapshot together. Both tools answer `unavailable` until B27 (T160) implements them.

#### `get_agent_files`
**Description:** "List project skills, references, AGENTS.md block and Workflow notes with version_id. Pass file for text. Propose from that text, never a local copy."
- **Input:** `project`, `file?` (one key: `agents_block`, `workflow`, `skill:<name>` or `skill:<name>--<topic>`; otherwise all).
- **Skill references** (owner decision 66; B83): each `skills/<name>/references/<topic>.md` is an agent file of its own, keyed `skill:<name>--<topic>`, with kind `skill`. It is listed right after its skill, read and proposed like one, and installed at `.claude/skills/<name>/references/<topic>.md` (or `.codex/…`). A skill or topic name never holds `--`, so the key is unambiguous.
- **Output:** `{ project, files: [{ key, kind: 'skill'|'agents_block'|'workflow', version_id: string|null, sha256, source: 'default'|'project', content: string|null }] }`.
- **Listing and full text** (B26, for token cost): without `file`, every file is listed with `content: null`, and the text block prints one header line per file. With `file`, only that file is returned, and its full `content` is printed after its header line.
- **Workflow notes** are always listed. A project with notes of its own has `source: project`. One without (none yet, or cleared) gets Docket's default notes text as the notes in effect, with `source: default` (DKT-60 FR-202), `version_id` null (or the cleared version) and the text's sha256; with no default loaded, `content: ""` and `source: project`.
- **Read-only.**
- **Errors:** `validation` (unknown file), `not_found` (project).

#### `propose_agent_file_change`
**Description:** "Propose agent-file or Workflow text from get_agent_files. Bundled docket-* skills: source PR or explicit project_override."
- **Input:** `project?` (omit to propose a change to the default), `file` (a skill key, `agents_block` or `workflow`), `content` (≤ 50,000; Workflow ≤ 10,000), `reason` (≤ 500), `project_override?` (≤ 500, an explicit reason required for bundled `skill:docket-*` at either proposal layer), `based_on_version_id` (the `version_id` you read; `null` for Workflow notes that don't exist yet), plus `run_id?` and `idempotency_key?`.
- **Limits** (B26 resolutions): `content` is not trimmed. A skill or the block is 1–50,000 characters; Workflow notes are 0–10,000, where empty clears them. `reason` is 1–500, trimmed. `workflow` needs `project`. Proposal IDs are `afp_…`.
- **Output:** `{ proposal_id, state: 'pending' }`.
- **Errors:** `validation` (limits, unknown file, a secret, a `template:` key, or a bundled `skill:docket-*` without `project_override`: change its source by PR in the Docket repo; both project and default overrides shadow future bundled updates), `not_found` (project).
- **Not retry-safe** (`idempotentHint: false`): pass `idempotency_key` when you might retry.

**Taking an update (decision 56; BUILD_SPEC §5.39).** Not a tool. The installed `docket-update` script uses `GET /agent/update/docket-update.sh` (or `.ps1`) and `POST /agent/update`, with the same Host and Origin guards and trust-mode auth as `/mcp`. Options: `--project KEY --client claude|codex --url URL`. Exit 0 when updated or already current, non-zero on an error, with nothing written. It never commits or pushes.

### 5.11 Onboarding (decision 31)

An agent sets up a project, or onboards a repo into one, from a fresh install with no agent files installed: `onboard_project` returns the guide to follow, and `finish_onboarding` hands the result to the owner, who reviews it from one card (BUILD_SPEC §5.20; FR-135–FR-140). Contracts shipped in B29 (T163): the two descriptions below, the `onboard` prompt, and the server-instructions bullet (§2), in MCP_SPEC, `mcp-copy.ts` and the snapshot together. B30 (T164) implemented them.

- **The guide** is the agent file `guide:onboarding` (BUILD_SPEC §5.20): the project's copy once the project exists, else the default, with `{{KEY}}` filled in. Not loaded yet: `unavailable` ("The onboarding guide is not loaded yet; …").
- **The same client** (B30): `onboarding_sessions.client`, the normalised `clientInfo.name`. `agent_label` doesn't narrow it, so a reconnecting agent gets its session back even without a label.
- **Tagging:** every event the session's client writes on the project while it is in progress carries `data.onboarding_session`; `finish_onboarding` counts them (BUILD_SPEC §5.20).
- **Never Ready:** while its session is in progress, the client's `set_status` to `ready` on that project is `forbidden` ("You're onboarding GF: leave GF-3 in planning. The owner moves items to Ready after reviewing the onboarding.").

#### `onboard_project`
**Description:** "Create or adopt a project; receive session_id, holdings, kit and guide. Pass idempotency_key."
- **Input:** `key` (2–5 uppercase letters, the project key rule), `name?` (≤ 100; required when creating), `color?` (`#rrggbb`), plus `run_id?` and `idempotency_key?`.
- **Limits** (B29 resolutions): `name` is 1–100 characters, trimmed, and ignored when adopting; whether it is required depends on the key, so the service checks it (`validation`), not the schema.
- **Output:** `{ project: { key, name, created: boolean }, session_id, guide, existing: { items, jira_items, documents }, kit? }`. `kit` (DKT-60 FR-203; §5.18): `{ defaults: { workflow, constitution, agents_paragraph }, notes_version, project_copies: string[] }`, the default versions to fill in ("Docket default 1.0", "starter 1.1.0", "paragraph 1.0"), the project's Workflow notes version (0 when none) and the agent files it has its own copy of (DKT-77). The guide carries Docket's three default texts the agent fills in (the bundled guide's `{{DEFAULT_NOTES}}`, `{{DEFAULT_CONSTITUTION}}` and `{{DEFAULT_PARAGRAPH}}`: the current `template:workflow`, `template:constitution` and `template:agents-paragraph`, without their leading comments).
- **Text rendering:** one header line, a `kit: Docket default 1.0 · starter 1.1.0 · paragraph 1.0 · no notes · no own copies` line when `kit` is present, then the guide verbatim and unindented, so a text-only client's model reads all of it. Exempt from the mutation budget (§3.2).
- **Calling it again** (B29): when the same client calls it on a project where its own session is in progress, it returns that session: the same `session_id` and guide, with `existing` counted again. It doesn't start a second session. Only another client's session in progress is `forbidden`.
- **Errors:** `validation` (a bad key, or `name` missing when creating), `conflict` (a deleted project's cleanup hasn't finished), `forbidden` (another agent's session is in progress on this project; `current` names it).
- **Not retry-safe** (`idempotentHint: false`): pass `idempotency_key` when you might retry.

#### `finish_onboarding`
**Description:** "Finish an onboarding session (session_id from onboard_project) and hand it to the owner with a short summary, open questions and the kit. Then stop."
- **Input:** `session_id`, `summary` (≤ 4,000), `questions?: string[]` (≤ 20, each ≤ 500), `kit?` (DKT-60 FR-203, §5.18), plus `run_id?` and `idempotency_key?`.
- **`kit`** (DKT-60 FR-203, FR-204; §5.18): `{ mode: 'fresh'|'existing', signals: [{ kind (≤ 40), path (≤ 300) }] (≤ 40), constitution_path (≤ 300), inputs?: [{ path, kind, version? }] (≤ 60) }`. Only `mode` is in the tool list; the service checks the rest (`onboardingKitInputSchema`; an unknown mode or a signal without a path is `validation` naming the field, such as `kit.signals[0].path`, and nothing is stored), and the guide shows the shape. The guide asks for the merge path as three signals (`merge path: mergify | github merge queue | none`, `merge batching: <size or none>`, `CI on draft PRs: yes | no`, each with the file or command read). The kit is stored on the session (`OnboardingSession.kit`). In existing mode Docket then creates the reconciliation ticket (BUILD_SPEC §5.49), or keeps the project's open one, names it in a `!` line, and adds the Transition section naming it to the session's pending Workflow notes proposal; notes with no room for even its compact form (about 230 characters) are `validation`, and the whole finish is undone so the agent can shorten them and finish again.
- **Limits** (B29 resolutions): `summary` is 1–4,000 characters and each question 1–500, all trimmed. Session IDs are `onb_…`.
- **Output:** `{ session_id, state: 'ready_for_review', changes: { created, enriched, documents, decisions, proposals } }`.
- **Errors:** `validation` (limits, a secret), `not_found` (session), `forbidden` (another client's session), `conflict` (the session isn't in progress; `current` is the session).
- **Not retry-safe** (`idempotentHint: false`): pass `idempotency_key` when you might retry.

#### Prompt `onboard`
**Description:** "Onboard this repo into Docket: set up or adopt the project, then follow the onboarding guide."
- **Arguments:**
  - `project_key` (required): "Project key: 2–5 uppercase letters, like GF."
  - `project_name` (optional): "The project's name, if it is new."
- **Returns:** the same guide as `onboard_project`, as one user message (B30). A guide that isn't loaded is a JSON-RPC `InternalError` saying so. While the guide service is a stub (B29, and contract tests that stub it), the text is "Onboarding guide not available yet".
- **Errors** (B29): `prompts/get` with a missing or malformed `project_key`, or an unknown prompt name, is a JSON-RPC `InvalidParams` error (protocol errors, §6).
- **Result modes:** the same for text-only and structured sessions (§3 Results).

### 5.12 Step details (decision 33)

A checklist step can carry details (Markdown) and a source, such as a Jira key (BUILD_SPEC §5.5; FR-145–FR-148). Contracts shipped in B33 (T170), in MCP_SPEC, `mcp-copy.ts` and the snapshot together:
- **`set_plan`:** gains "steps may carry details (Markdown) and a source";
- **`update_step`:** gains `details`;
- **`get_item`:** says details show as a marker unless view is full;
- **the new `get_step`.**

B33 also stores details and source through `set_plan`, `update_step` and the owner's step dialog route (UI_SPEC §6.3.1a), and implements `get_step`. B34 (T171) adds the current step's details to `get_context`, as the optional `ContextBundle.current_step` (§4; the `get_context` note in §5.2).

#### Changes to existing tools
- **`set_plan`:** `steps[]` entries accept `details?` (≤ 10,000; `null` clears it) and `source?` (≤ 100). Patch semantics: omitted means unchanged.
- **`update_step`:** accepts `details?` (replace, or `null` to clear) and `expected_details_version?`.
- **`get_item`:** in `standard` view, steps show `has_details` and render as `· details`; in `full` view, details are included.
- **`get_context`:** includes the current step's details (the one in state `current`, else the first `todo`), counted in the budget and truncated with a marker.

**B33 resolutions:**
- **Versions:** `details_version` starts at 0 and goes up by one on every change to the details (set, replace or clear), whoever makes it. Writing the same text again changes nothing.
- **Empty clears:** `details` is trimmed, and an empty string clears the details like `null`. `source` also accepts `null`, to clear a wrong source.
- **Kept across revisions:** a step a plan revision keeps carries its details and source unchanged, in `patch` and `replace` mode alike; owner-added steps keep owner-set details.
- **`update_step` with details:** `state` stays required. When it equals the step's current state and `details` is sent, only the details change. `expected_details_version` is checked only when sent.
- **Write checks** (§3.4) cover `details` and `source` like any other text: secrets are rejected, and item IDs that don't exist warn.
- **Events:** details and source changes are recorded on the existing `plan.updated` and `step.updated` events, as versions (`details_version: { old, new }`), never the text.
- **History entries:** `change` is one of `added`, `text`, `state`, `details` or `source`; `from` and `to` are the old and new text, state, source, or details version (`v1`); `note` carries the reason for a wording change or the note on a state change.

#### `get_step`
**Description:** "Read one checklist step in full: text, state, source, details, history and subagent notes. Read-only."
- **Purpose:** read one checklist step in full: title, state, source, details and history.
- **Input:** `id` (item), `step_id`, plus `run_id?`.
- **Output:** `{ step: WorkStep (with details_md and details_version), history: [{ at, by, change, from?, to?, note? }] }`.
- **Text rendering:** one header line (`wst_… <text> · <state> · on RCP-14 · source GF-123 · details v2`), the history and subagent notes indented, then the details verbatim and unindented, so an agent can edit from exactly that text.
- **Any step on the item:** a step a revision removed is still readable by its ID, with its history.
- **Read-only.**
- **Errors:** `not_found` (item or step).

### 5.13 Batches (decision 34)

The Gameflow onboarding (305 matches, 44 enrichments, 39 documents) didn't fit single calls, so the agent fell back to a script on a second MCP connection. `apply_batch` lets one session do it (BUILD_SPEC §5.20; FR-151–FR-153). Contracts shipped in B36 (T177), in MCP_SPEC, `mcp-copy.ts` and the snapshot together: the description below, the descriptions of `set_plan` and `update_step` (imported steps, §5.5), and the tool count (43 → 44).

#### `apply_batch`
**Description:** "Run up to 100 tool writes in order with arguments. No rollback on failure. "$1" is the first write's ID. Pass idempotency_key. See docket-planner batch-writes."
- **Input:** `operations: [{ op, args, idempotency_key? }]` (1–100), plus `run_id?` and `idempotency_key?`.
  - `op` is one of `create_item`, `update_item`, `link_items`, `upsert_label`, `set_plan`, `update_step`, `put_document`, `publish_decision`.
  - `args` are that tool's arguments as §5 defines them, without `run_id` (the batch's applies to every operation).
- **Output:** `{ applied, failed, results: [{ index, op, ok, id, version, text, replayed?, warnings?, error? }] }`, in the order sent. `index` is 1-based. `id` is what the operation wrote (the item for `create_item`, `update_item` and `set_plan`; the link, step, document or decision ID; the label name), null on failure. `version` is the item's version, the plan version, or the document's version number, when there is one. `text` is the single call's compact line (§3.1), or the error message. Decision 65: the batch's text leaves out a created ticket's `needs shaping` line and ends with one line listing them, `needs shaping 3: #1, #4, #7 (get_item says what each lacks; a planner shapes them)`. `error` is `{ code, message }`, the same code a single call would return (§6).
- **Text rendering:** a header line (`Batch: 98 applied · 2 failed · of 100`), then one line per operation in order: `#3 ` and the single call's line, or `#4 failed update_item · conflict: <message>` (the message truncated at 200 characters). Warnings are indented under their operation.
- **Atomic per operation, never all-or-nothing:** each operation is validated against its own tool's input schema, runs through the write path's checks (secrets, limits, versions, references) in its own transaction, and leaves no trace when it fails. Later operations still run.
- **`$n` references** (B36 resolution): an argument value that is exactly `"$n"` (anywhere in `args`, in arrays and nested objects too) is replaced by operation n's `id` before the operation is validated, so a batch can create an epic and its items (`epic: "$1"`). Naming this operation or a later one, or one that failed, fails this operation with `validation`.
- **Idempotency** (B36 resolution): each operation has its own key: its `idempotency_key` (on the operation, or in `args`), else one derived from the batch's key and its index. A retry with the same batch key replays the operations that succeeded (`replayed: true`) and runs the ones that failed; changing a successful operation's arguments under the same key fails it with `validation`, as for single calls. Without any key, a retry runs everything again.
- **Onboarding:** operations are tagged with the client's onboarding session like single calls (§5.11), and `set_status` isn't a batch operation.
- **Budget:** 30 tokens plus 25 per operation (§3.2).
- **Not retry-safe on its own** (`idempotentHint: false`): pass `idempotency_key`.
- **Errors** (the whole call): `validation` when `operations` is empty, has more than 100 entries, or names a tool that isn't listed. Everything else is per operation.

### 5.15 Shared changes (decision 36)

**DKT-752 file aliases:** declarations on different `file:` keys that map to the same repo path overlap at declaration, claim and in `get_context.shared`; a multi-path or directory-prefix file part also overlaps a contained file. Exact single-file aliases converge to one active registry key at startup when leases permit. `list_shared_parts` shows that key and all in-flight declarations. A stale client may still declare with a retired alias: Docket stores the active key and returns it. Registering or editing another exact-file alias is refused with the existing key. Two open leases on aliases defer convergence, without stopping startup or ending either lease; a bounded startup notice names the path and item IDs and says to release a lease or let it expire before restarting. No tool schema or tool count changes.

**Append-only ledgers (DKT-463):** only `table:` and `model:` parts can be marked `append_only`, because those kinds support named members. A marked part requires a member and an `add` operation in each declaration. `declare_shared_changes` and the owner's `PUT /api/items/:id/shared` both refuse the bare key and suggest `<part>.<ticket>` (for example `model:Dkt398ApiCompat.dkt463`), and refuse change/remove operations. Distinct added members remain parallel. Existing in-flight bare declarations appear as `append_only_bare` Problems with that correction. The owner sets the flag on the shared-part create or update route; Docket marks `model:Dkt398ApiCompat` in the migration. Reads are bounded and the workflow definition does not change.

Parallel items declare the shared parts they will change (tables, models, endpoints, shared files), so Docket can stop overlapping work at the claim, hand out leases on single-writer parts, flag undeclared changes at hand-off, and warn when two branches are heading for a merge conflict (BUILD_SPEC §5.21; FR-158–FR-164). Contracts shipped in B38 (T182), in MCP_SPEC, `mcp-copy.ts` and the snapshot together:
- the four descriptions below;
- the descriptions of `claim_lead` (§5.4), `set_status` (§5.3) and `submit_packet` (§5.7);
- the three error codes (§6) and the server-instructions error line (§2);
- the tool count (44 → 48).

B38 implemented the registry, `declare_shared_changes` and `list_shared_parts`. B39 (T183) enforces the rest: the Ready gate, the overlap check at the claim, leases, the changed-file check at hand-off, and `get_context.shared`; BUILD_SPEC §5.21 lists its resolutions (the gate covers moves from Planning; the claim check compares against In progress and Review; `ready_to_start` leaves out an item waiting on the owner's overlap decision; a lease renewal writes no event).

**B40** (the radar sees in-flight branches; BUILD_SPEC §5.21 B40): `declare_shared_changes` takes an optional `branch`, recorded as the item's branch for the conflict radar, so an agent can report it while backfilling a declaration for work already in progress. Its description says so; the input schema changes, the tool count doesn't. For an in-flight item with no reported branch, the radar looks for a local branch that names the item's key or Jira key, and uses it when exactly one matches; a reported branch always wins.

**B41** (several branches per item; BUILD_SPEC §5.21 B41): an item keeps a set of up to 10 reported branches. `declare_shared_changes` takes `branches: string[]` as well as `branch` (a list of one); either replaces the set, and an empty list clears it. `claim_lead`, `submit_packet` and `set_status` still take one `branch`, which joins the set. The radar checks every reported branch of every in-flight item against the main branch, and branches of different items against each other; findings and `get_context.shared.radar` (`own_branch`) name both branches. The description and input schema change; the tool count doesn't.

**B46** (overlaps reach the owner only when they need the owner; owner decision 39, amending 36; BUILD_SPEC §5.21 B46). The tool count doesn't change. Contract changes, in this file, `mcp-copy.ts` and the snapshot together:
- **`declare_shared_changes` input:** a change's `part` may name a member (`model:Token.expiresAt`, `table:decks.archived_at`; tables and models only, and the part before the member must be registered). A bare part means "could touch anything in it", so every existing declaration keeps working. Each change also takes `design_impact?: 'none' | 'changes_approved_design'` with `design_note?` (≤ 500; required with `changes_approved_design`, refused without it), and `disputed?: boolean` (agents disagree about who owns the part).
- **`new_parts`:** a key that names a member of a registered part (or of another key in the same call) registers nothing, so a member can't become a separate part that never overlaps its siblings.
- **Outputs:** `Declaration.changes[]` gains `member?`, `design_impact?`, `design_note?` and `disputed?`, present only when set. `overlaps[]` gains `outcome` (`parallel`, `sequence` or `owner`) and `reason` (`file_only`, `different_members`, `same_member`, `change_touches_part`, `bare_part`, `unclear`, `blocker_cycle`, `disputed` or `setting`). The text line adds the outcome: `overlaps GF-240 on model:Token (run in order)`.
- **A change to an approved design always reaches the owner** (decision 39), with or without an overlap and in every mode, as a review separate from the overlap outcome. Until the owner approves it, that item is paused and nothing else is:
  - `claim_lead` and `set_status` (to `progress` from Ready, or to `done`) are refused with the new error `design_review` (`details: { review_id, state, parts }`);
  - `submit_packet` creates the packet held, with `held_design`, and its review gate stays closed;
  - `search_items` `ready_to_start` and `resumable` leave the item out;
  - `declare_shared_changes` and `get_context.shared` return `design_hold?: { review_id, state: 'open' | 'sent_back', parts, notes, owner_note }`. The text says "design change waits for the owner: pause this item".
  - An approval covers each part, its change and its design note, and doesn't ask again unless one of those materially changes. No tool decides a review. An agent can't clear an open one by taking the flag out of its declaration; after the owner sends it back, reworking the item so it no longer changes the design frees it, and a materially different change asks again.
- **`get_context.shared`:** `radar[]` gains `merge_first` (the item that merges first; the other rebases, and neither stops), rendered "you merge first" or "rebase after GF-240 merges". `outcomes?` lists up to 10 of the item's overlaps, one line each ("overlap with GF-240: run in order · waits for GF-240 · model:Token"). Both count against the budget.
- **`seam_conflict`** means "take other work" in both cases: Docket queued the item (`details.outcome: 'sequence'`), or the owner was asked.
- **Agents never decide for the owner:** no tool writes an overlap decision or the Overlap handling setting, and agents have no route to the owner's decide or overrule.
- **Undeclared files at hand-off:** a part that's safe joins the declaration as Docket's (`declared_by: docket`), and `held_undeclared` / `not_declared` are returned only for what needs the owner.

**Hand-off** means `submit_packet` for a declared human review or `set_status` to `done` for a ticket with no human review. An epic with no human review closes through the workflow engine after evidenced review-environment release checks; its lead does not submit a packet or call `set_status`. Production Update is separate. Earlier drafts named `submit_for_review` and `handoff`, which aren't Docket tools (B38 correction, agreed with the coordinator).

**B38 resolutions** (agreed with the coordinator, or settled in the build and listed in the PR):
- **Keys** are `<kind>:<name>`, where kind is `table`, `model`, `endpoint`, `file`, `other`, `agent_file`, `workflow`, `tool`, `budget` or `doc`, normalised so one part has one key:
  - `table` lowercases the name;
  - `model` keeps it as written;
  - `endpoint` is `METHOD /path`, with the method uppercased, one space, and no trailing slash;
  - `file` is a repo-relative path with forward slashes, with no leading `./` or `/` and no `..`;
  - `other` is a slug (`a-z0-9-`; spaces and underscores become `-`).

  A key is at most 200 characters. A key that doesn't parse is `validation`, naming the rule.
- **Paths** are repo-relative globs (`*`, `**`, `?`) with forward slashes: at most 20 per part, each ≤ 300.
- **Changed files** are up to 2,000 repo-relative paths, normalised like `file:` names.
- **In flight** means Ready, In progress or Review.
- **The owner question** is the overlap or hold record itself (Needs you, kinds `overlap` and `undeclared_parts`), not an `ask_owner` question, so it never uses an item question slot (BUILD_SPEC §5.21, B38 resolutions).
- **`set_status` to `done` with undeclared parts** is refused with `not_declared` (`details.undeclared`, `details.files`), raises the same owner question as a held packet (*Add to the declaration* or *Send back*), and leaves the item where it was. Reusing `not_declared` keeps three new codes (coordinator).

#### `declare_shared_changes`
**Description:** "Replace shared parts before Ready (typed list or none: true). Append-only requires member and add. design_impact waits for owner. See docket-worker shared-parts."
- **Input:** `id`, and either `changes?: [{ part, change: 'add'|'change'|'remove', note?, design_impact?, design_note?, disputed? }]` (1–50; `note` and `design_note` ≤ 500; B46) or `none?: true`; with `changes`, optionally `new_parts?: [{ key, kind?, paths?, note? }]` (1–20; `paths` ≤ 20 globs of ≤ 300; `note` ≤ 1,000); `branch?` (≤ 200, B40) or `branches?: string[]` (0–10, each ≤ 200, B41), not both, plus `run_id?` and `idempotency_key?`.
- **Output:** `{ declaration: Declaration, registered: string[], overlaps: [{ with: { id, title, status }, parts: string[], outcome?, reason? }], design_hold?: DesignHold }` (§4). `design_hold` (decision 39) is present while the owner's review of a change to an approved design pauses this item. `registered` lists the keys `new_parts` added to the registry.
- **Rules:**
  - The call replaces the item's declaration: listed parts are kept or added, unlisted ones removed. `none: true` clears them and sets `items.shared_none_at`; declaring parts clears it.
  - Any open ticket (Inbox to Review) may declare, by any agent. An Epic, Done or Canceled item is `validation`; epic shared changes belong on its tickets.
  - Each `part` must be registered and not archived, or be in `new_parts`, or it is `validation` naming the key. A part may appear once.
  - `new_parts` registers each part (`created_by` the agent), never single-writer (FR-158). A key that is already registered is reused as it is, not changed, and isn't listed in `registered`. `kind`, when given, must match the key's prefix.
  - **Overlaps** are the other in-flight items in the project that declare any of the same parts, except pairs the owner decided and pairs already sequenced by a `blocks` link someone else added. Each carries its outcome (B46). Declaring later, while the item is in progress, is allowed: each overlap with claimed work is classified again, and a sequence or an owner question never revokes a claim (BUILD_SPEC §5.21 B46).
  - **Branches** (B40; B41): `branches`, when given, replaces the item's reported branches, every one of which the conflict radar trial-merges; `[]` clears them, so the radar looks for one by name again. `branch` is the same as a list of one. Each must be a name git accepts (`validation` otherwise); a name listed twice counts once, and a branch already in the set keeps who reported it first. Reported branches win over any branch the radar found by name. Afterwards `claim_lead`, `submit_packet` and `set_status` add their `branch` to the set, and the owner adds or removes one in the item's Shared changes section. Omitting both keeps the set as it is. It doesn't change the item's version.
- **Text rendering:** one line: `Declared 2 changes on GF-312 · branch eps5000/gf-312-decks · registered table:decks · overlaps GF-240 on model:Token` (` · branch …` only when `branch` is passed; with `branches`, ` · branches a, b`, or ` · branches cleared` for `[]`).
- **Events:** `shared.declared` on the item, and `shared_part.saved` for each part `new_parts` registered, and `branch.reported` when `branch` or `branches` changes the item's reported branches (B40, B41).
- **Errors:** `validation` (limits, a key that doesn't parse, an unknown or archived part, an epic or closed item, a secret in a note, a branch name git wouldn't accept), `not_found` (item).
- **Not retry-safe** (`idempotentHint: false`): pass `idempotency_key` when you might retry.

#### `list_shared_parts`
**Description:** "List shared parts and leases; declarations in Ready, In progress or Review. Planning declarations are on their tickets. Use full: true for idle details. Read-only."
- **Input:** `project`, `include_archived?: boolean = false`, `full?: boolean = false`, plus `run_id?`.
- **Output:** `{ project, parts: [...] }`, sorted by key. With at most 100 parts, or with `full: true`, every `parts` row is the former `SharedPart & { in_flight: InFlightChange[], lease: { item_id, held_until } | null }` (§4), and each `in_flight` list is sorted by item ID. Above 100 parts, the default result has those full rows only for parts with a live lease or in-flight declaration; idle rows are `{ key }`, or `{ key, archived: true }` when `include_archived` includes an archived idle part. Every key remains present. `full: true` restores the old structured result byte for byte.
- **Text rendering:** a header line (`Shared parts in GF: 12`) and a scope line (`Declarations shown: in flight (Ready, In progress or Review); Planning declarations are on their tickets.`). With at most 100 parts, or with `full: true`, the existing full text remains: one line per part (`- model:Token · single-writer · lease GF-240 until 14:05Z · paths src/Domain/Token.cs · <note>`), with its in-flight declarations indented under it (`GF-240 Token refresh · progress · change · <note>`). Above 100 parts, the default text still lists every key in order and gives full detail for parts with a live lease or in-flight declaration. Idle active parts have only a key line; archived idle parts also say `archived`. The text says to pass `full: true` for their paths, flags and notes. `include_archived` still controls which parts appear.
- **Read-only.**
- **Errors:** `not_found` (project).

#### `take_lease`
**Description:** "Take the lease on a single-writer part before changing it; call again to renew. It lasts 2 hours. On lease_held, work on something else; never wait in a loop."
- **Input:** `id` (the item you lead), `part` (a single-writer part's key), plus `run_id?` and `idempotency_key?`.
- **Output:** `{ part, item_id, held_until, renewed }`. `renewed` is true when the item already held it.
- **Rules:** one holder per part. A lease lasts `DOCKET_LEASE_MINUTES` (default 120) from the latest take, and ends when the holder releases it, the owner releases it (*Release lease*), the holder's item reaches Done or is handed off (`submit_packet`, or `set_status` to `done`), the item is canceled, or it expires. Expiry is lazy: reads skip an expired lease, and the next take ends it (`end_reason: expired`).
- **Text rendering:** `Lease on <part> for GF-240 · until 14:05Z` (` · renewed` when renewed).
- **Events:** `lease.taken` (a renewal writes none).
- **Errors:** `lease_held` with `current: { item_id, holder, held_until }`; `validation` (the part isn't single-writer, or is archived); `forbidden` (you don't lead the item); `not_found` (item or part).

#### `release_lease`
**Description:** "Release your lease on a single-writer part as soon as your change is pushed."
- **Input:** `id`, `part`, plus `run_id?` and `idempotency_key?`.
- **Output:** `{ part, item_id, released: true }`.
- **Text rendering:** `Released lease on <part> for GF-240`.
- **Events:** `lease.ended` (`end_reason: released`).
- **Errors:** `forbidden` (you don't lead the item), `not_found` (the item holds no lease on that part).

#### Changes to existing tools
- **`claim_lead`** (§5.4): accepts `branch` (≤ 200; defaults to `workspace.branch`), stored on the run for the radar; B41 adds it to the item's reported branches (a branch already there stays as it is; past 10, the oldest makes room). `submit_packet`'s and `set_status`'s `branch` join the set the same way. It may fail with `seam_conflict` (`details: { with, parts }`): the item's declared parts overlap another in-flight item's, and that pair is neither compatible nor sequenced by a `blocks` link. The item stays Ready, the refusal is recorded as a rejected claim the owner can see, and one overlap (an owner question) is opened per pair; claiming the same pair again doesn't open a second. The description tells the agent to pick other work.
- **`set_status`** (§5.3):
  - to `ready`, from an agent, it fails with `not_declared` unless the item has declarations or declared none (the owner's route takes `override_reason`);
  - to `done`, it accepts `changed_files` and `branch`, mapped through the parts' `paths`; changes to undeclared parts that need owner judgment refuse the move with `not_declared` and raise the owner question. Safe files first reported at close may join the declaration as history, but create no new overlap link (DKT-468); pre-existing pending overlap waits keep their DKT-409 rule;
  - to `done`, it also ends the item's leases (`end_reason: done`).
- **`submit_packet`** (§5.7): accepts `changed_files` and `branch`. For a ticket, changes to undeclared parts create the packet held (`held_undeclared` in the result; the human review gate stays closed) and raise the owner question. An epic's packet `changed_files` are release evidence from its Build tickets; in every overlap mode they add no epic declaration, undeclared hold or overlap link (DKT-468). Without `changed_files`, a ticket with declarations shows "Changed files not reported" on the packet. A packet ends the item's leases (`end_reason: handed_off`).
- **`get_context`** (§5.2): adds `shared` (§4 `ContextShared`; BUILD_SPEC §5.21 Context).

**New error codes** (§6): `seam_conflict`, `not_declared`, `lease_held`. Over the UI API they map to 409, 400 and 409.

**B42** (owner decision 37; BUILD_SPEC §5.21 B42): one root cause, one problem. A branch that conflicts with the main branch is one "out of date with main" finding; a pair of branches is reported only for files that conflict beyond what either branch's conflict with main explains. A finding clears as soon as its branch stops being reported (a `declare_shared_changes` that drops it, or the owner's *Not an active branch*), not at the next run. A new finding is posted to each item it involves as one owner note ("Docket's conflict radar: …"), which `get_item` delivers. No tool's description or schema changes here; `get_context` gains `problems` and `resolutions` (§5.16).

**DKT-305 typed-part contract (DKT-308 merged; runtime pending DKT-309/310).** `sharedPartKey` accepts the five existing kinds plus `agent_file`, `workflow`, `tool`, `budget` and `doc` (BUILD_SPEC §5.21). Global agent files, tools and budgets have one identity across projects; project agent-file overrides and Workflow records retain their project key. A `doc:` key includes a section anchor, so distinct sections are distinct parts. Existing `file:` and `other:` declarations remain valid and stored unchanged. The `declare_shared_changes` input enum, registry schema and database CHECK accept the new kinds now; migration 0056 preserves existing rows. `new_parts` still accepts up to 20 keys with repo-relative paths. The contract's pure K1-K6 table and exact built-in mappings are in BUILD_SPEC §5.21 and `server/src/domain/knock-on-rules.ts`; they are not installed as a readiness gate yet.

`KnockOnResult` has `rule_version: 2`, `runtime: pending|computed`, `migration_detection: pending_registry|catalogued`, `state: complete|missing|mapping_needed|unknown_files`, up to 20 `missing` rows (`trigger`, `required`, `reason`, `declare`), up to 20 `unmapped` keys, `total_missing`, `shown` and a bounded `next_action`. `total_missing` counts unmapped keys and missing rows, including those omitted by clipping. The computed result follows required declarations to a fixed point: if K1 or K2 requires an existing registered budget that is still missing, K4 also names its decision record in the same `get_context` result and readiness refusal. Each row retains its immediate triggering key and reason. With no changed-file evidence, `unknown_files` is not a pass; with an unknown exact mapping, `mapping_needed` directs registration. The pure DKT-308 result says `runtime: pending`; its non-Docket migration classification says `pending_registry` without the registry input. DKT-309 will supply legacy alias and registered-path matching, review-time changed-file findings, global sequencing and the context assembly. DKT-310 will feed this result into readiness recording and every Planning-to-Ready gate. Until then, neither `get_context.shared` nor a Ready refusal should be read as proof that the computed check ran. Reported `changed_files` are agent-supplied; the PR diff remains GitHub evidence.

**DKT-418 K4 marker.** For a `budget:` part declared with `change`, a note beginning with the exact phrase `cap unchanged` (case-insensitive, followed by a word boundary) suppresses its decision-records knock-on in `get_context` and readiness. MCP trims leading spaces from notes. The marker is an agent assertion that the budget constant did not change; the exact-head reviewer checks that assertion against the PR diff. An unmarked budget change, including a raised cap, still requires `doc:global/docs/decisions/README.md#decision-records`. A budget still missing but inferred through K1 or K2 also requires that record until it is declared with the marker. `add` and `remove` declarations do not trigger K4. The result shape and rule version stay unchanged.

### 5.16 Problems (decision 37)

Every problem says what's wrong, what fixes it and who acts, in the words the owner reads (BUILD_SPEC §5.22 Problems; FR-165–FR-172). Agents get the item's open problems in `get_context` (`problems`: `id`, `kind`, `what`, `fix`, `who` (`agent`|`owner`), `who_text`), and the newest proposed resolutions for the item (`resolutions`: up to 5, `id`, `problem_id`, `kind`, `state`, `note`), placed after the current step and before shared changes (BUILD_SPEC §5.15 section 4c); when they don't fit, resolutions are cut first. Agent problems (conflict radar findings) reach the item's lead first; the owner sees them only with no lead or after `DOCKET_AGENT_PROBLEM_GRACE_HOURS` (default 24). Contracts shipped in B42 (T186), in MCP_SPEC, `mcp-copy.ts` and the snapshot together:
- the description below;
- `get_context`'s additive `problems` and `resolutions` (§5.2), and the event types `problem.acknowledged`, `resolution.proposed` and `resolution.decided` (§4 EventType);
- the tool count (48 → 49).

**Problem IDs** are `rdf_…` for a radar finding, and otherwise `<kind>:<run, link or item>` (`stale_run:run_…`, `date_risk:GF-12`, `cycle:GF-1+GF-2`, `idle_ticket:GF-1`), stable while the problem lasts.

**Overdue check-ins (DKT-136; BUILD_SPEC §5.53):** kinds `check_in_overdue` (a lead's declared check-in passed with no word from it) and `missed_pickup` (a handoff to the producer nobody has acted on; the ticket reads Blocked), IDs `<kind>:<run>:<due_at>` (one per check-in). They go to the epic's producer while it is active, else the run's coordinator, so a producer reads them in `get_digest` `problems` and is woken by `run.check_in_overdue` on the change feed; the owner sees them only with neither, or after `DOCKET_PRODUCER_GRACE`. `failed_run` routes the same way. A new signal, a revised check-in, a handoff, a pickup or the run's end clears them. No tool changed.

**Idle tickets (decision 62; B79; BUILD_SPEC §5.45):** kind `idle_ticket`, the owner's: "GF-1 is In progress but nobody has worked on it since Nov 20". The radar doesn't check an idle ticket's branches and a claim's overlap check doesn't count it as in flight; findings and undecided overlaps already open against it clear with "the other ticket is idle". Any call on it (a claim, an update, a report) makes it live again. No tool changed.

**Tickets Docket won't start (DKT-711; BUILD_SPEC §5.75):** kind `start_stopped`, ID `start_stopped:<item>`, while the planner won't start a Ready ticket again (three failed starts, two restarts, or a lost worker with no known branch): "Docket won't start GF-1 again by itself: three starts failed". It routes as `failed_run` and goes when the ticket is claimed or moved. Kind `requested_worker_lost`, ID `requested_worker_lost:<run>`: a requested worker lost for good whose `run.ended` woke nobody; it goes when the role is asked for again or the ticket closes. A Docket worker lost on a ticket in progress or Review is a `failed_run` with ID `failed_run:lost:<dispatch>`, until the ticket is claimed or moved.

#### `propose_resolution`
**Description:** "Ask the owner to split, rescope, reorder or resolve otherwise. Pass plan_md, reason and problem (get_context) or id. See docket-worker shared-parts."
- **Input:** `problem?` (a problem ID, ≤ 300), `id?` (the item), at least one of them; `kind: 'split'|'rescope'|'reorder'|'other'`, `plan_md` (Markdown, ≤ 10,000), `reason` (≤ 1,000), plus `run_id?` and `idempotency_key?`.
- **Output:** `{ resolution: { id, item_id, problem_id, kind, state, created_at }, superseded: string[] }`. `superseded` lists your earlier open proposals for the same problem (or the item, without one), which this one replaces.
- **Rules:**
  - `problem` must be an open problem (`not_found` otherwise); `id`, when given with it, must be one of its items. Without `problem`, the proposal is about the item in general.
  - Any agent may propose; who proposed is recorded. The proposal is open until the owner decides: *Approve*, *Go a different way* (with a required note) or *Acknowledge* (fine, proceed). Each choice is posted to the item as an owner note (its lead and the proposer read it on their next `get_item`) and shows in `get_context.resolutions`. A different way keeps the problem open: propose again if you need to.
  - A proposal brings an acknowledged problem back to the owner's Needs you.
  - Routine fixes need no proposal: rebase onto main, or remove an old branch from the item's branches with `declare_shared_changes`. Docket records them on the item (`branch.reported`, `radar.cleared`).
- **Text rendering:** one line: `Proposed split for GF-228 (rdf_…) · prs_… · waiting for the owner` (` · replaces prs_…` when it supersedes one).
- **Events:** `resolution.proposed` on the item.
- **Errors:** `validation` (neither `problem` nor `id`, limits, `id` not an item of `problem`, a secret), `not_found` (problem or item).
- **Not retry-safe** (`idempotentHint: false`): pass `idempotency_key` when you might retry.

> **Decision 48 (B60):** the critical path and worktree cleanup views are owner UI reads (BUILD_SPEC §5.31, §5.32). They add no MCP tool or field, so the tool list and its token budgets are unchanged.

### 5.17 The default workflow's guardrails, slice 1 (DKT-60)

The rules the default workflow says a project "may not override" are enforced by the server (DKT-60 FR-101–FR-115; DKT-57 guardrails.md; BUILD_SPEC §5.48). No tool is added: four fields, three error codes and two Problem kinds. The contract landed first (DKT-63); until each rule's ticket lands, its field answers `unavailable` "<field> is not available yet" and changes nothing.

**Workflow switches** (FR-101, FR-102, FR-103). The server reads only a `## Switches` block in the project's saved Workflow notes: `Ready authority: owner|producer|planners`, `Solo mode: off|on`, `Epic run cap: 1–20`. Only lines under the first such heading count, keys match without regard to case, unknown keys are ignored, and a key left out takes Docket's default. Notes without the block take Docket's default (producer, off, 4); no notes take owner-only defaults (owner, off, and the configured cap); an unreadable value takes the strict default (owner, off, 4) and raises the owner Problem `workflow_switch_unreadable`, naming the line. Only the owner saves notes, so a proposal changes nothing until approved. `get_context` prints the switches and their source on one always-kept line, `rules: Workflow notes v3 · Ready by producer · solo off · epic run cap 4`, or `rules: none · owner-only defaults apply`, or while the project works from Docket's default notes (DKT-60 FR-202) `rules: Docket default 1.0 (no notes of its own) · owner-only until the kit is approved · Ready by owner · solo off · epic run cap 4`; a key left out is marked `(default)` and an unreadable one `(line N unreadable)`.

**No Workflow notes** (FR-105): the owner Problem `workflow_missing` is raised once the project has a ticket Ready or In progress and no non-empty notes. An acknowledgement holds until the notes become empty again; saving notes clears it.

**Human review items stay put** (FR-106, FR-107, FR-108; DKT-146). An agent's `update_human_review` `remove` or `text` is refused with `review_item_protected` when the item is a Release's accept item (`why: 'release_accept'`), existed when its ticket moved to Ready (`set_at_ready`), or was added by the owner (`owner_added`). Before Ready, an agent may still change items it declared itself, matched by client and label. `move_to_check: { check, reason }` files a pending move instead, which the owner approves, keeps, or approves together with the project's other pending moves; events `review_move.filed` and `review_move.decided`. A Release has no automatic review item; a declared or legacy accept item stays protected.

**Acceptance set at Ready** (FR-109, FR-110). Every move from Planning to Ready stores the acceptance lines. An agent's `update_item` that drops or rewords one (ignoring case, spacing and trailing punctuation) is refused with `acceptance_protected`, and an `apply_batch` holding one is refused whole. `update_item { move_acceptance: { lines, to } }` moves lines and their snapshot to another open ticket in the project and settles a matching partial exit as `moved`; a split carries the moved lines' snapshot. The owner's edits are free and replace the snapshot.

**The producer doesn't implement** (FR-112, FR-113, FR-114). `update_item { id: <epic>, producer }` records the epic's producer with the time and the caller's session (event `item.producer_recorded`). An agent may set it while empty or refresh the same name with proof of continuity (see DKT-623 below). After the recorded producer is silent past the grace, only the recorded coordinator of a held lead on that epic or its tickets may replace it; a different agent gets `forbidden`. Before the grace, `conflict` names the current producer. The owner may always set or clear it. With solo mode off, `claim_lead` on a ticket that isn't an Epic or Release is refused with `producer_cannot_lead` when the claimant is the producer of any open epic in the project, by label (ignoring case, `-` and `_`) or by naming itself as its own `producer`; a claim from the recorded producer's session under another label is allowed and its `claim.granted` event carries `producer_session: true`. The owner's claims and unlabelled claims are never refused.

**Commitless packets** (FR-115). `submit_packet` takes `built_from_documents: [{ name, version }]` instead of `built_from_commit` for a Design or Exploration ticket, or a Release whose epic changed no code. The owner sees the named document versions on the packet and decides each item as usual.

**Tool list.** The four fields and their copy added 194 text-only tokens (11,942 → 12,136) and 202 structured (16,108 → 16,310); each cap rose by exactly that (dec_01M8MQCFHR8N0446FSWGH1ZNBN; BUILD_SPEC §14 decision 70).

### 5.18 The default workflow, slices 2 to 4 (DKT-60)

Onboarding modes, the planning pipeline's readiness gate, and the epic's record of how it went (DKT-60 FR-201–FR-209, FR-303–FR-308, FR-401–FR-409; DKT-55, DKT-56 and DKT-57 designs; BUILD_SPEC §5.49). No tool is added: fields, two error codes, a Problem kind, two Release gates and digest lines. The contract landed first (DKT-73), switched off: until each rule's ticket lands, its field answers `unavailable` "<field> is not available yet" and changes nothing, and each new owner route answers `501`.

**Pending DKT-310:** the epic Verification step and every owner, agent and engine Planning-to-Ready path will read the same computed knock-on result described in §5.15. Missing mapped declarations will refuse a pass or move with a concrete `declare_shared_changes` correction, without adding an owner question; the independent verifier continues to judge matters the catalog cannot compute. DKT-308 and DKT-311 establish the contract and teaching only.

**Onboarding modes** (FR-201–FR-209). The default Workflow notes, the starter constitution, the AGENTS.md project paragraph and the reconciliation ticket's text are bundled agent files `template:workflow`, `template:constitution`, `template:agents-paragraph` and `template:reconciliation`, each with a default version label ("Docket default 1.0", "starter 1.1.0"); the owner edits them as the default, and they are never installed, drift-checked or proposed. `onboard_project` returns `kit` (the default versions, the notes version, the project's own copies). `finish_onboarding` takes `kit: { mode, signals, constitution_path, inputs? }`: any workflow material (a constitution, project AGENTS.md text, a workflow document, role skills, Spec Kit, work templates, Workflow notes or process decisions) makes a project `existing`, otherwise `fresh`. In existing mode Docket creates the reconciliation Design ticket. The owner approves the whole kit from one review card. A project without notes of its own gets Docket's default notes in `get_context`, labelled as the default (`workflow: Docket default 1.0 (RCP has no notes of its own; owner-only switches until the kit is approved)`), with the switches held at owner-only until the kit is approved; the digest says so in `workflow`. Notes record the default they were based on, and the digest gives the producer `workflow_default_update` when the default is newer. The owner Problem `workflow_transition_stale` is raised when an existing project's Transition section outlives its Done reconciliation ticket.

**Standalone Ready needs the owner or someone else's check** (FR-303–FR-308; DKT-265). The Ready authority switch applies to standalone tickets only. With `Ready authority: owner`, and for a project with no notes, an agent's standalone-ticket move to Ready is refused with `ready_owner_only`. With `producer` or `planners`, it needs the ticket's newest readiness result to be `pass`, newer than its last change to outcome, acceptance, type, known gaps or shared declaration, and recorded by a label other than both its creator and the mover; otherwise `readiness_unchecked` with `why` (`missing`, `gaps`, `stale`, `same_actor`). New creation and readiness events also carry session fingerprints: a new result from the creator's or mover's session is `same_actor`, even if its label differs. An older result without session provenance needs a fresh check before an agent moves the ticket to Ready; older creation events retain the label check when their session is unavailable. A readiness result is `add_note { readiness: 'pass'|'gaps' }`, labelled; on an epic, `tickets` names the tickets it covered and Docket stores a result for each. A ticket added mid-flight and readied by the label that created it is shown to the owner (digest owner row, a Needs you card, a mark on the epic) until the owner acknowledges it (event `item.self_ready_acknowledged`); it never blocks a claim. An agent's `create_item` into a started epic is stored in Inbox.

For DKT-235 and DKT-239, a ticket with an existing cross-epic ticket blocker in either direction cannot receive `readiness: pass`, move to Ready as an agent, be claimed or started, or start a child run or resume. Neither endpoint appears as Startable in `search_items` or Pick next epic. The validation refusal names the link and both epics, and says to link the epics or move the tickets into the same epic. A verifier records `readiness: gaps` until the link is corrected. A previously recorded pass is not current while either ticket has such a link, including a pass recorded before the boundary rule.

**The epic's record** (FR-401–FR-409). `update_item { midflight_reason, midflight_note }` says why a ticket joined its epic after it started. Each reason has a "use when" and a "don't use when"; when two seem to fit, take the first test that holds:

| Reason | Use when | Don't use when |
|---|---|---|
| `known_gap` | The epic's record named this gap before the ticket was created (an owner-approved known gap, a deferred decision, a planned split, a later-ticket note); the note cites it | You can't point to the earlier record, or the ticket goes beyond the planned item |
| `new_scope` | The owner added an outcome outside the epic's boundary, and the record shows the owner's decision | An agent decided the work was needed, or it is needed for the existing outcome |
| `external` | Something outside this epic and its planning inputs changed after planning; the note names it and when | The fact was findable at planning (`planning_miss`), or the problem is in this epic's own code (`defect`) |
| `planning_miss` | Planning should have found it and didn't, including every `coverage-gap` Bug (the default) | The record shows it was planned, added by the owner, caused from outside after planning, or a build defect |
| `defect` | A Bug in work this epic delivered whose acceptance criteria were right | The criteria were wrong or missing (`planning_miss`) |

Tie-break, in order: an owner decision adding it → `new_scope`; an earlier record naming it → `known_gap`; a cause from outside after planning → `external`; right acceptance criteria → `defect`; otherwise `planning_miss`. A test whose evidence is missing doesn't hold. The note is required; the owner may correct a reason (recorded as an event, `item.midflight_reason_set`). The Release gate `midflight_unclassified` holds the Release while a mid-flight ticket has no reason.

`update_item { id: <epic>, postmortem: { lessons?, answers? } }` stores the epic's postmortem as rows (event `item.postmortem_set`): Docket fills in the mid-flight summary, the coverage-gap count and other signals from the record. Up to 5 `lessons`, each `{ text (≤ 400), cause_step, tags? (≤ 3), evidence? (ticket keys), route: 'note'|'project', proposal_id? (required for project) }`. `cause_step` is the earliest step that could have caught it: `spec`, `clarify`, `plan`, `breakdown`, `readiness_check`, `implementation`, `review`, `release`, `coordination` or `other` (with a sentence saying why). `tags` come from `scope`, `seams`, `sizing`, `dependencies`, `evidence`, `parking`, `roles`, `tooling`, `environment`. Every planning miss gets an answer, `{ item, lesson? | reason? }`. `shared/src/postmortem.ts` holds every list with its use when and don't use when; the producer's `lessons` reference shows them. Only `{}` is in the tool list; the service checks the rest. After Done, the epic remains `postmortem_pending` until the postmortem is recorded and clean-up is complete; it blocks no transition. The producer may record it from the live epic run while Done/`postmortem_pending`; after `released` or Canceled only the owner may edit it.

`publish_decision { provenance: 'relayed', relayed_from }` records an owner instruction an agent passed on: shown to the owner for confirmation whatever its scope, marked `(relayed, unconfirmed)` in `get_context` and `list_decisions` until confirmed, with an owner digest row after 24 hours. It never unlocks a protected action. Every digest carries one `admission:` line naming each run limit's source and the epic's active runs (`admission: 4 per epic (Workflow notes) · 4 global (config) · DKT-3 2 active`), the only limit to start work against.

**Tool list.** The fields and their copy added 242 text-only tokens (12,136 → 12,378) and 274 structured (16,310 → 16,584); each cap rose by exactly that, making 436 text-only tokens for DKT-60 so far (dec_01M8MQCFHR8N0446FSWGH1ZNBN; BUILD_SPEC §14 decision 70). `finish_onboarding.kit` and `update_item.postmortem` are lean in the list, like `apply_batch`'s operation arguments: their full shapes are checked by the service and shown in the onboarding guide and the producer's `lessons` reference.

**DKT-114 shared follow-up contract (DKT-119).** `get_item` and `GET /api/items/:id` already expose the documents, questions, decisions, checks and Release records needed for type-aware details; DKT-120 projects these existing records. The item API keeps its first `activity` page. DKT-123 implements `GET /api/items/:id/activity` as `{ activity: ActivityRow[] (≤200), next_cursor: string|null }`, with query `cursor?` and `limit` 1–200 (default 100). The cursor is the last row's positive event sequence and excludes newer rows, so older pages stay stable as activity grows. Workflow responses retain `default_version` and add `current_default_version?` to the project response and `based_on_version?: string|null` to each history row; DKT-123 fills those names. DKT-121 supplies the producer-note and settled-question behavior described in §5.2, §5.6 and §5.7. The final tools/list grew 34 text-only tokens (12,378 → 12,412) and 49 structured (16,584 → 16,633); both caps rise by exactly those amounts to 12,430 and 16,655, leaving 18 and 22 tokens of margin (BUILD_SPEC §14 decision 75).

### 5.17 Worker machines (DKT-840)

#### `save_worker_machine`
**Description:** "Create machine or update by id and expected_version."
- **Input:** `run_id` (live), `machine` (HTTP machine body without idempotency_key), `id?`, `expected_version?`, `idempotency_key?`. Supply both update fields or neither.
- **Adapter config (DKT-769):** The compact catalog shows `machine.config.box_settings` as an object and omits repeated command bounds (1–30 strings of 1–500 characters). The server validates the full HTTP schema. Local takes an empty object, SSH takes `target` and `work_dir`, and box takes `provider` and the `create`, `reach`, `list` and `delete` command arrays. Daytona also needs `box_settings` with the account fields in BUILD_SPEC §5.75. The owner saves each project's sandbox separately.
- **Output:** { machine } as on the HTTP route. A stale version returns conflict. The worker.updated event identifies the agent.

#### `list_worker_machines`
**Description:** "List worker machines."
- **Input:** `project?`, `run_id?`.
- **Output:** { machines } in HTTP order, including global machines.

DKT-840 retires machine registration as a DKT-278 host_install owner step. Credentials and provider sign-in remain owner steps.

## 6. Errors

Every error is returned as a tool result: `isError: true`, a `text` block holding the message, and `structuredContent: ToolError`. Messages are one or two sentences: what happened, then what to do.

| Code | When | Example `message` | Extras |
|---|---|---|---|
| `validation` | Bad input, a disallowed transition, limits, cycles | "Can't close RCP-14: 1 human review item is undecided. Submit a packet with submit_packet." | `details` (field errors, `allowed`, `cycle`) |
| `conflict` | Version mismatch, claim held, run ended | "RCP-15 is led by codex · orca-w1 (lease until 11:13 UTC). Pick another item." | `current` (record or claim) |
| `not_found` | Unknown ID, or deleted | "No item RCP-99. Check the ID with search_items." | — |
| `forbidden` | Owner-only operation, someone else's run, owner-added or locked item | "hr_01J… was added by the owner; only the owner can change it." | — |
| `unavailable` | Database busy past 5 s, disk full, maintenance (restore) | "Docket is busy; retry in a few seconds with the same idempotency_key." | `details.retry_after_s` |
| `internal` | Bug | "Unexpected error (ref e_01J…). It has been logged." | `details.ref` |
| `seam_conflict` | Decision 36: a claim whose declared shared parts overlap another item in flight (§5.15) | "GF-312 changes model:Token, like GF-240 (In progress). Pick other work: the owner has been asked whether they can run together." | `details.with` (item IDs), `details.parts` (keys) |
| `not_declared` | Decision 36: moving to Ready before declaring shared changes, or closing as done with changed files mapped to undeclared parts (§5.15) | "Declare the shared parts GF-312 will change (or none) with declare_shared_changes, then move it to Ready. It also has no outcome and no acceptance criteria." | `details.missing` (to Ready; decision 65), `details.undeclared`, `details.files` (on done) |
| `lease_held` | Decision 36: taking a single-writer part's lease that another item holds (§5.15) | "file:…/GameflowDbContextModelSnapshot.cs is leased to GF-240 (claude · orca-w2) until 14:05 UTC. Work on something else." | `current: { item_id, holder, held_until }` |
| `design_review` | Decision 39: claiming, starting or closing an item whose change to an approved design the owner hasn't approved (§5.15) | "GF-312 changes an approved design (Decision 12) and is waiting for the owner. Don't claim it: pause this item's work and pick other work. Other items aren't affected." | `details.review_id`, `details.state`, `details.parts` |
| `approved_document_protected` | DKT-290: an agent tries to version a currently pinned epic design document without explicitly reopening approval. HTTP 409 | "spec.md is an approved design document. Put breakdown changes in workplan.md, or pass reopen_approval: true with a reason for a design change." | — |
| `project_paused` | Decision 53: a new claim, a coordinator's resume, or new work under a parked run while the owner has the project paused (BUILD_SPEC §5.37) | "The owner paused RCP: waiting on legal. Nothing new can start here until the owner resumes it, so ask the owner or take work from another project." | `details: { project, reason, decision_id, paused_by, paused_at, ask }` |
| `epic_not_ready` | DKT-265: a child ticket starts outside its computed Build or Release phase (BUILD_SPEC §5.41) | "GF-3 cannot start while its workflow phase is planning. Complete its planning work." | `details: { epic, epic_status, ticket_type, phase, next_action }` |
| `producer_cannot_lead` | DKT-60 FR-113: the producer of an open epic in the project claims a ticket that isn't an Epic or Release, with solo mode off (§5.17). HTTP 403 | "You are DKT-3's producer, so you don't lead DKT-38 yourself. Start a separate implementer without the producer field. Docket reads the epic's record. If nothing can start agents in this project, ask the owner to turn on solo mode in the Workflow notes." | `details: { epic, producer, matched_by, ways_forward }` |
| `review_item_protected` | DKT-60 FR-106: an agent removes, rewords or moves a human review item that is a Release's accept item, existed when its ticket moved to Ready, or was added by the owner (§5.17). HTTP 403 | "hr_… on DKT-4 was set when the ticket was readied, so only the owner can remove it. To propose moving it, pass move_to_check with the agent check that replaces it." | `details: { hr_item_id, why, ways_forward }` (`why`: `release_accept`, `set_at_ready` or `owner_added`) |
| `acceptance_protected` | DKT-60 FR-109: an agent's `update_item` (or an `apply_batch` holding one) drops or rewords an acceptance line stored when the ticket moved to Ready (§5.17). HTTP 400 | "DKT-12's acceptance line "…" was set when it was readied, so it can't be deleted. Move it to the ticket that will do it (move_acceptance or split), or report a partial exit." | `details: { missing, ways_forward }` |
| `ready_owner_only` | DKT-60 FR-303: an agent moves a ticket to Ready while the Workflow notes' `Ready authority` is `owner`, or the project has no notes (§5.18). HTTP 403 | "Only the owner moves tickets to Ready in DKT. Leave DKT-38 in Planning and add a note that it's ready for review; it shows in the owner's Planning queue." | `details: { authority, source, ways_forward }` |
| `readiness_unchecked` | DKT-60 FR-304: an agent moves a ticket to Ready, with `Ready authority` `producer` or `planners`, without a current passing readiness result by someone other than its creator and the mover (§5.18). HTTP 400 | "DKT-38 has no passing readiness check by someone other than its creator since it last changed. Have a read-only verifier check it and record add_note with readiness: pass, then move it." | `details: { latest: { by, at, result } \| null, why }` (`why`: `missing`, `gaps`, `stale` or `same_actor`) |
| `takeover_risky` | DKT-158: a producer's `release_lead { take_over: true }` fails a condition other than the holder's worktree (§5.4 Takeover). HTTP 409 | "RCP-16 is held by codex · rcp-16-impl since 11:00 UTC (parked since 11:00 UTC), last signal 11:00 UTC, worktree C:/w/rcp-16 on u/rcp-16. Takeover refused: the holder was active recently. Wait until the lead is parked or expired and silent, then retry." | `details: { holder, run_id, holder_state, since, state_since, last_signal_at, takeover_after, orca_gone, worktree, failed, next: 'ask_owner' or 'wait' }` |
| `takeover_needs_triage` | DKT-158: the same, when the only failures are the holder's worktree (dirty, unpushed or unknown). HTTP 409 | "… Takeover refused: the holder's worktree has uncommitted changes. Send a triage agent to commit and push the work. Retry after the host confirms a clean worktree." | as `takeover_risky`, with `next: 'triage'` (or `'ask_owner'` for Review or no recorded branch) and `worktree: { state, path, branch, head_sha, source, checked_at? }` |
| `release_gates` | A Release cannot move to Review or Done while another epic ticket or bug, a known gap, partial exit, its own checklist or a mid-flight reason remains unsettled. DKT-265 moves postmortem and resource clean-up after Done. | "GF-12 is the Release of epic GF-1, so it cannot move to Done yet: one open bug GF-20; finish, move or cancel it." | `details: { epic, release, gates, ways_forward? }` |

JSON-RPC protocol errors (malformed requests, unknown tool) follow the MCP spec and are separate from these.

---

## 7. Worked flows

Abbreviated calls: arguments shown as JSON, results trimmed with `…`.

### 7.1 Start a session and pick up work
```
whoami → { client: "claude", … }
search_items { project: "RCP", filter: "resumable" }            → []        (nothing sent back to resume)
search_items { project: "RCP", filter: "ready_to_start", limit: 5 } → [RCP-17, …]
claim_lead { id: "RCP-17", agent_label: "orca-w3" }              → { run_id: "run_01JA…", lease_expires_at: … }
get_context { id: "RCP-17" }                                     → outcome, 1 owner decision on the epic, epic brief, no blockers, no docs
```

### 7.2 Plan, work, verify, close (no human review)
```
set_plan { id: "RCP-17", run_id, steps: [
  { text: "Reproduce the jump after reload" },
  { text: "Persist the selected week in the URL" },
  { text: "Add a regression test" } ] }                          → plan_version 1
set_checks { id: "RCP-17", run_id, checks: [{ text: "Planner tests pass" }, { text: "Reload keeps the week (e2e)" }] }
update_step { id: "RCP-17", run_id, step_id: "wst_…1", state: "current" }
  … work …
report_commit { id: "RCP-17", run_id, sha: "4be1c09", branch: "rcp-17-week-reload" }
update_check { id: "RCP-17", run_id, check_id: "chk_…1", state: "pass", evidence: "vitest: 212 passed" }
update_step … state: "done"  (each step)
set_plan { id: "RCP-17", run_id, reason: "Found a second cause", steps: [{ text: "Clear the stale cache key on reload", after: "wst_…2" }] }
                                                                   → plan v2; nothing else changed (patch)
set_status { id: "RCP-17", run_id, status: "done" }                → done; lead run finished
```

### 7.3 With human review: packet, changes, second round
```
declare_human_review { id: "RCP-12", items: [
  "On your phone, drag recipes between days and meal slots. Does it feel right?",
  "Move a recipe using only the keyboard (Space, arrows, Enter)." ] }
  … work, checks, commits …
put_document { item_id: "RCP-12", run_id, name: "drag-phone.mp4", kind: "packet_attachment", content_base64: "…" } → dv_A
submit_packet { id: "RCP-12", run_id, built_from_commit: "7d21aa3", estimate: "10 min",
  how: ["Open the preview build at http://127.0.0.1:5173 (branch rcp-12-planner).", "…"],
  checked: [{ text: "214 unit and integration tests pass", provenance: "ci", evidence: "CI build #88" }],
  gaps: ["Not tested on Android."], attachments: [{ document_version_id: "dv_A" }] } → round 1, status review
finish_run { run_id, result: "finished", summary: "Built drag-and-drop; packet round 1 submitted." }

  (later, a new session)
search_items { filter: "resumable" } → [RCP-12]                    (the owner sent it back)
get_review { id: "RCP-12" } → round 1: item 1 changes "Drop targets are too small on my phone" → checklist step wst_…;
                              item 2 changes → bug RCP-17 (result_ref)
claim_lead { id: "RCP-12", agent_label: "orca-w3" }                → new run
get_item { id: "RCP-12" } → the work step "Drop targets are too small…" (from_review round 1); both human review items declared again
  … fix …
report_commit { id: "RCP-12", run_id, sha: "9c0e7f2" }
submit_packet { id: "RCP-12", run_id, built_from_commit: "9c0e7f2", … }  → round 2
```

### 7.4 A commit after handing off
```
report_commit { id: "RCP-19", sha: "c71e002" } → { stale_packets: [{ item_id: "RCP-19", round: 1 }] }
```
The owner sees "out of date" and may *Ask for a fresh packet*. If they do, the item returns to In progress (filter `resumable`), with an owner note asking for a new packet.

### 7.5 Question round trip
```
ask_owner { id: "DOC-4", run_id,
  question: "Should the recipe card show nutrition per serving or per 100 g?",
  context: "The card has room for one nutrition figure on a phone, and our data has both.",
  why_it_matters: "People compare recipes by this number, and changing it later would confuse them.",
  options: [
    { label: "Per serving", description: "Show the amount in one portion.",
      consequences: "Easy to read, but portion sizes differ between recipes.", recommended: true },
    { label: "Per 100 g", description: "Show the amount in a fixed weight.",
      consequences: "Easy to compare, but people must work out their own portion." } ],
  recommendation_reason: "Most people cook one recipe and want the amount they actually eat.",
  reach: "ticket" }
finish_run { run_id, result: "finished", summary: "Waiting on the owner: per serving vs per 100 g." }
  (later)
get_changes { cursor, item_id: "DOC-4", types: ["question.answered"] } → 1 event
get_item { id: "DOC-4" } → open_question.answer: "Chose: Per serving (the recommended option). Note: Put 100 g in a footnote."
  open_question.choice: { option: "Per serving", recommended: true, note: "Put 100 g in a footnote." } (now marked read)
```

### 7.6 Claim conflict
```
claim_lead { id: "RCP-15" } → conflict { current: { lead_client: "codex", lead_label: "orca-w1", last_signal_at: "…47 min ago", lease_expires_at: "…in 13 min" } }
```
Pick other work. Don't wait or retry in a loop. The owner sees the rejected claim and may release the stale one.

### 7.7 Subagents
```
start_run { id: "RCP-14", parent_run_id: "run_lead", agent_label: "units-worker" } → run_child   (subagent with its own connection)
  subagent: update_check { id: "RCP-14", run_id: "run_child", check_id: …, state: "pass", provenance: "observed", evidence: "31 tests" }
  subagent: finish_run { run_id: "run_child", result: "finished", summary: "Conversion table + 31 tests" }
log_subagent { id: "RCP-14", run_id: "run_lead", step_id: "wst_…2", name: "explorer", outcome: "Mapped 214 ingredient units in sample recipes", provenance: "relayed" }   (subagent without a connection)
```

### 7.8 Planning a new epic
```
create_item { project: "RCP", type: "Epic", title: "Pantry", status: "planning", outcome_md: "…" }
put_document { item_id: "RCP-2", name: "pantry-prd.md", kind: "planning", content_text: "…" }
create_item { project: "RCP", type: "Implementation", title: "Pantry inventory schema", epic: "RCP-2", status: "planning" }
create_item { …, title: "Pantry-aware recipe suggestions", epic: "RCP-2", blocked_by: ["RCP-15"], status: "planning" }
declare_human_review { id: "RCP-21", items: ["Suggest recipes with what's at home. Are the picks sensible?"] }
add_note { id: "RCP-2", text: "Broken into 3 items; ready for your review in Planning." }
```
Moving to Ready happens only if the project's workflow lets the agent do it.

### 7.9 Cleanup of deferred checks
```
deferred_reviews { project: "RCP" } → [{ item_id: "RCP-11", text: "Sign in from a second browser…", follow_up: { id: "RCP-29", status: "inbox" } }]
```
Work a named follow-up like any other. For an earlier bare deferral with no named home, use `update_human_review.propose_later_work` with a reason and same-project destination. The owner confirms or changes that proposal with Move to later work; an agent cannot make the move or re-declare the moved item.

### 7.10 Recording and following decisions
```
get_context { id: "RCP-16" } → decisions: dec_7 "Nutrition is per serving; 100 g goes in a footnote" (owner)
publish_decision { project: "RCP", scope: { kind: "epic", id: "RCP-1" },
  title: "Units are stored metric; convert on display",
  decision: "Store g and ml. Convert cups and spoons on import (RCP-14) and display.",
  rationale: "One canonical unit keeps merging simple." }        → dec_9, authority agent
```
The owner sees dec_9 on RCP-1 and its tickets, and may *Confirm* it (it becomes an owner decision) or *Withdraw* it. To change an owner decision, an agent uses `ask_owner`; `publish_decision` with `supersedes: dec_7` returns `forbidden`.

### 7.11 Stricter dependency: wait for the merge
```
link_items { from: "RCP-19", to: "RCP-16", type: "blocks", satisfied_when: "merged" }   (updates the existing link)
  (RCP-19 closes as done)
get_item { id: "RCP-16", view: "summary" } → blocked_by: DOC-4, RCP-19 (waiting for merge)
link_artifact { id: "RCP-19", kind: "pr", label: "PR #52", url: "…", state: "merged" }
get_item { id: "RCP-16", view: "summary" } → blocked_by: DOC-4          (RCP-19 cleared; DOC-4 still open)
```
The merge is agent-reported, and the UI says so. The optional GitHub connection (decision 49) shows synced merges on the ticket and on Overview, and deliberately doesn't change this rule.

---

### 7.12 Parking while you wait
```
claim_lead { id: "RCP-23", agent_label: "orca-w2", workspace: { path: "C:/…/rcp-23", branch: "rcp-23-templates", base_ref: "origin/main", base_sha: "9a10624" },
             orchestrator: { name: "orca", dispatch_id: "ctx_…" }, brief: "Implement meal plan templates per …" } → run_A
  … work …
report_commit { id: "RCP-23", run_id: "run_A", sha: "c1d2e3f", pushed: true }
park_run { run_id: "run_A", reason: "Waiting for RCP-12 (planner) to merge before wiring templates in", waiting_on: { items: ["RCP-12"] } }
  (hours later RCP-12 is done; recovery_report lists run_A under parked with resume_ready: true)
heartbeat { run_id: "run_A", note: "Resuming after RCP-12" }    → run_state live (unparked)
```

### 7.13 Crash recovery (coordinator)
```
recovery_report { include_briefs: true }
  → interrupted: RCP-15 (lease_expired) · 2/4 done · ws C:/…/rcp-15 @ 4be1c09 (pushed) · dirty false
               RCP-21 (lease_expired) · 1/3 done · ws C:/…/rcp-21 @ 77aa001, pushed 6f00e12 · dirty true   ← at risk
  → parked:    RCP-23 waiting on RCP-12 · resume_ready true
  → workspaces: rcp-15 at_risk (interrupted, not yet re-dispatched); rcp-30 safe_to_prune
  → orphaned_resources: dev server :5173 (RCP-21, run ended 03:12)
```
A Docket restart on its own needs none of this: open runs keep their claim and continue (decision 41). Then, for each interrupted entry, and each stale entry whose lease has run out:
1. **Find the code.** If the worktree still exists, reuse it. If it's gone, recreate it from `pushed_sha` on its branch. If `dirty` was true or `head_sha` was ahead of `pushed_sha`, tell the owner that work may be lost (it already shows under their Problems).
2. **Re-dispatch** a worker with the stored brief, unchanged, plus "Resume from the checklist; claim_lead first".
3. **Clean up** the orphaned resources (stop the process, end the session). The new run, or the owner, marks them released.
4. **Prune** only workspaces in `safe_to_prune`.

The resumed worker calls `claim_lead`, which works on In progress items with no lead, then `get_context` and `get_item`, and continues from the first unfinished step.

## 8. Owner-side effects agents should expect

| Owner action (UI) | What the agent sees |
|---|---|
| Approves every item | `review.decided`; the item is `done` with `closed_by: owner` |
| Sends back | `review.decided`; the item is `progress` with no lead (`resumable`); new work steps with `from_review`, or new Bug items (Planning, for regression declaration) linked by `relates` |
| Moves an item to later work | `review.decided`; the item is `deferred`, not verified here, with a reason and a link to a named same-project ticket or epic and its review item. A new Implementation ticket in Inbox is available; an old tab's bare Defer is refused with Reload. |
| Asks for a fresh packet | `packet.withdrawn` and `owner_note.added`; the item is `progress`, `resumable` |
| Answers a question | `question.answered`; the answer shows in `get_item` once |
| Leaves a note | `owner_note.added`; it shows in `get_item.unread_owner_notes` once |
| Adds checklist or review items | `plan.updated`, `checks.updated` or `human_review.declared`, with `added_by: owner` |
| Marks an orphaned resource released, or unpushed work handled | `resource.released` or `run.unpushed_handled` (actor owner); the workspace may become `safe_to_prune` |
| Releases a stale claim | `claim.released`; the old run is `interrupted`; the item is back to `ready`; calls with the old `run_id` get `conflict` |
| Moves to Ready, or back to Planning | `item.status_changed` |
| Archives | `item.archived` (agent queries still include archived items) |
| Cancels an item | `item.status_changed` to `canceled` (`actor: owner`). If you led it, your run is `interrupted` and later calls naming it get `conflict` with the canceled state. Stop work on it. |
| Edits the title, description, outcome or acceptance criteria | `item.updated` with `actor: owner`; the item's `version` changes, so an agent update based on an older version gets `conflict`. Re-read and keep the owner's text. |
| Records, confirms or withdraws a decision | `decision.published` (`authority: owner`), `decision.confirmed` or `decision.withdrawn`; `get_context` reflects it immediately |
| Changes a project's "blockers clear when" rule | `project.updated`; items may become blocked or unblocked, so recheck with `search_items` |

---

## 9. Implementation notes

- **Session and run binding.** Record the MCP session ID on each run. A *session* signal (BUILD_SPEC §5.4) requires the call's session to match the run's. Reads naming a run from a different session count as *report*. Mutating calls naming a credentialed run require its bound MCP session; an unbound session must recover before writing. Legacy runs without a credential retain the report path.
- **Tool registration.** Generate the MCP `inputSchema` and `outputSchema` from the zod schemas in `shared/` (e.g. with `zod-to-json-schema`). Descriptions come from one `shared/mcp-copy.ts` file whose strings match this document; a unit test compares them.
- **Text rendering.** The compact text block (§3.1) comes from renderers in `shared/compact.ts`, one per result type. Snapshot tests render the seed data, and the token-budget tests measure these outputs.
- **Write checks.** Secret detection (§3.4) runs in the domain layer, so the UI API applies it too. Patterns live in `shared/secrets.ts`.
- **Transactions.** Each tool call is one transaction (BUILD_SPEC §2). `get_item` marks deliveries in a separate short write after the read.
- **Concurrency.** better-sqlite3 is synchronous. Run tool handlers on the main thread, never awaiting inside a transaction. Use `BEGIN IMMEDIATE` for writes, and a `busy_timeout` of 5 s before returning `unavailable`.
- **Logging.** Log one line per call: tool, client, label, run, duration, result code. Never log arguments that may contain document content or secrets.

---

## 10. Contract tests

These are part of M2 (BUILD_SPEC §11). Use the official MCP client SDK against a seeded server.

1. `initialize` returns the server instructions verbatim, and the tool list matches §5: names, descriptions and schemas (snapshot test).
2. A wrong or missing token gets 401. A bad `Origin` gets 403. A bad `Host` gets 421.
3. Every tool's happy path, from the worked flows in §7, runs end to end in one test.
4. Every error code is reachable and well-formed: validation (cycle, transition, limits), conflict (version, claim, ended run), not_found, forbidden (owner-added item, someone else's run), unavailable (simulated lock).
5. Idempotent replay returns the same result with `replayed: true`; a different payload under the same key gets `validation`.
6. Two clients race `claim_lead`: exactly one wins, and the other gets `conflict` with `current`.
7. Run states: *live* within the window with pings answered; *reported* when calls come from a different session; *stale* after `STALE_AFTER`; lease expiry → `interrupted` and the item back to Ready; a restart keeps open runs open (decision 41).
8. `get_item` delivers owner notes and answers exactly once.
9. `report_commit` after `submit_packet` marks the packet stale (ticket-level and epic-level).
10. `get_changes` pages through events in order with no gaps, and an empty cursor returns the latest.
11. Token budgets (§3.2) hold for the listed calls on the seed data. The test prints the actual numbers, so regressions are visible.
12. Patch semantics: `set_plan` and `set_checks` in patch mode never remove unlisted entries; `replace` removes only agent entries; `update_item` leaves absent fields alone.
13. Decisions: scope inheritance (project → epic → label → item) in `get_context` and `list_decisions in_scope_of`; agents get `forbidden` on owner records; supersede and withdraw states.
14. `satisfied_when`: done, merged and verified each gate `ready_to_start` correctly, a link override beats the project default, and verified on a blocker without human review gets `validation`.
15. Write checks: each secret pattern is rejected and not persisted; references to items that don't exist produce warnings.
16. `get_context` never marks notes read; `get_item` view `summary` doesn't either.
17. Parking: a parked run never goes stale and keeps its claim. Its lease is suspended. It shows `resume_ready` when its items clear. A heartbeat resumes it. After `DOCKET_PARK_MAX` it is flagged but keeps its claim.
18. Workspace state: in_use, parked, at_risk (dirty, unpushed, unreleased resources) and safe_to_prune are each reached from the right inputs; `report_commit pushed:true` moves `pushed_sha`.
19. `recovery_report` after a simulated crash, once the leases have run out (a restart alone keeps runs open, decision 41), lists every interrupted run with its end reason, its brief (with `include_briefs`), its workspace, its checklist progress and its orphaned resources, and the §7.13 flow re-claims and resumes it.
20. `finish_run` with unreleased resources or unpushed commits warns, and the owner sees the matching Problem.
21. `apply_batch` (decision 34): at least 150 operations through batches in one session, each with its own result; a failing operation (secret, stale version, bad `$n`) fails alone and writes nothing; a retry with the same key replays what succeeded; within its budget. Imported steps take added details, and refuse rewrites.
22. Shared changes (decision 36): the Ready gate refuses an undeclared item (`not_declared`) and takes the owner's override; two agents claiming overlapping items unattended: the second gets `seam_conflict`, one question is raised per pair, and *Run one after the other* and *They're compatible* each let work continue (SC-023); a held lease gets `lease_held`, and leases end on done, hand-off, release and expiry; changed files mapped to undeclared parts hold the packet, or refuse the close; `get_context.shared` stays within budget. B38 ships the contract and the registry; B39 (T183) the rest.

23. Waiting and digest (decision 40): the long-poll wakes on a commit, times out with the same cursor, releases on disconnect and shutdown, and follows both trust modes; both `docket-wait` scripts return the right exit codes and survive a restart; `get_digest` stays within its cap on a Gameflow-sized project and honours `cursor`; tool definitions stay within their budgets.
24. Waits (decision 45): replays of the pilot's stall raise each flag on the first check after the 15-minute grace, keep the waited-since time through re-parks, route to the coordinator, clear on a real question, and emit one `run.resume_ready` naming the same run and dispatch. A cited decision, a pending proposal, a live lead, a blocker being shaped and a cycle raise nothing.

---

## 11. Client setup

**Default (decision 32):** no commands. Installing the agent files into a repo (Agent files → *Install*) writes `.mcp.json` (Claude Code) and `.codex/config.toml` (Codex) there; open the client in that repo and approve the one-time prompt. The commands below remain for a user-wide connection, and for protected mode, which needs the token. In local trust, leave out the `--header` and `bearer_token_env_var` lines below (Settings → Connections shows the snippets for the mode in use). Checked in B31: headless `claude -p` uses the project `.mcp.json` without a prompt; `codex exec` reads the project's `.codex/config.toml` only once the folder is trusted.

The commands below were checked against the clients' current documentation on 2026-11-07. The real-client smoke test (BUILD_SPEC §10) is still the final check.

### Token
- **Where it comes from:** Settings → Connections → *Reveal token* (or `docker compose exec docket docket agent-token`).
- **Put it in the environment** the agent clients run in, as `DOCKET_TOKEN`. On Windows: `setx DOCKET_TOKEN "<token>"`, then open a new terminal. Orca workers must see the same variable (BUILD_SPEC §12, V2).
- **Watch for whitespace:** a trailing newline in the token breaks auth, and Claude Code warns about hidden whitespace.

### Codex
Source: Codex MCP docs, `learn.chatgpt.com/docs/extend/mcp?surface=cli`.
- **Where:** add this to `~/.codex/config.toml` (Windows: `%USERPROFILE%\.codex\config.toml`). The token is read from the environment on every connection and never stored in the file:
  ```toml
  [mcp_servers.docket]
  url = "http://127.0.0.1:7420/mcp"
  bearer_token_env_var = "DOCKET_TOKEN"
  ```
- **Flags:** none needed; Streamable HTTP isn't behind an experimental flag.
- **No CLI form:** `codex mcp add` has no documented bearer-token flag for HTTP servers, so use the config file.
- **Result mode:** text-only (§3 Results; decision 40). Measured on Codex 0.171.0 with a local mock model: it sends `clientInfo.name` `codex-mcp-client`, gives the model `structuredContent` when there is one and the text otherwise, and doesn't send `outputSchema` to the model.
- **Tool-call limit:** none reached in a 200 s call on Codex 0.171.0 over HTTP. `get_changes` `wait_s` still stays at 45 s, for Claude Code.

### Claude Code
Source: `code.claude.com/docs/en/mcp`. Flags come before the name, and the name before the URL.
- **For every project (user scope; recommended):**
  ```bash
  claude mcp add --transport http --scope user docket http://127.0.0.1:7420/mcp \
    --header "Authorization: Bearer $DOCKET_TOKEN"
  ```
  PowerShell: `--header "Authorization: Bearer $env:DOCKET_TOKEN"`.

  **Caveat:** your shell expands the variable when you run this, so Claude Code stores the token itself in its user config. That's acceptable for a loopback-only service. If you rotate the token, run the command again.
- **One repo only (project scope):** add `.mcp.json` at the repo root. Claude Code expands `${DOCKET_TOKEN}` in this file, so the token isn't stored. The first time, it shows as "Pending approval" until you approve it in an interactive `claude` session.
  ```json
  {
    "mcpServers": {
      "docket": {
        "type": "http",
        "url": "http://127.0.0.1:7420/mcp",
        "headers": { "Authorization": "Bearer ${DOCKET_TOKEN}" }
      }
    }
  }
  ```
  Note: `type` must be `http`. An entry with a `url` but no `type` is treated as stdio and skipped.
- **Check it:** `claude mcp list` should show `docket … ✔ Connected`. Inside Claude Code, `/mcp` shows the status.
- **Result mode:** text-only (§3 Results). Claude Code sends `clientInfo.name` `claude-code` and gives the model `structuredContent` when there is one (BUILD_SPEC §12, V6), so by default it gets no `outputSchema` and no `structuredContent`, and its model reads the compact text.
- **Tool-call limit** (decision 40): Claude Code 2.1.326 drops an HTTP MCP tool call at 60 s ("The operation timed out"), measured with a local mock model. So `get_changes` `wait_s` is capped at 45 s. It doesn't send `outputSchema` to the model either.

### Orca workers
Orca launches the installed Codex or Claude, so the configurations above apply as long as the worker inherits your user config and environment. That's verified for Codex workers; Claude workers are still to verify (BUILD_SPEC §12, V2). Settings shows "Not verified" until the smoke test passes. A worker sends its client's `clientInfo.name`, so it gets that client's result mode: text-only for both Claude and Codex. Settings shows each surface's mode.

### Settings snippets
The Client setup card in Settings (UI_SPEC §6.7) shows exactly the Codex TOML and the user-scope Claude command above, with the token as `$DOCKET_TOKEN`, never the value.

### Epic connections after a restart (DKT-623)

When the named producer claims its epic, Docket binds the connection without changing the appointment time. A same-name `update_item` refresh returns `forbidden` without changing the producer record or extending grace unless the connection is empty or matches, the owner released the last lead, or the last lead since appointment matches both connection and normalized name. The same proof protects a claim that would replace a recorded connection. After a restart, use `recover_run_session` on the active lead before refreshing. A coordinator recovers its own dispatch on a held run with its previous session and dispatch ID before replacing a silent producer.
