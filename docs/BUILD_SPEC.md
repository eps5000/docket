# Docket (formerly Task Lite): V1 build spec

Status: ready to build, 2026-11-07. This is the implementation contract for MVP V1. It is written for an integration agent working without the design conversation.

**Read in this order:**
1. This file: architecture, data model, rules, MCP tools, UI API, milestones and decisions.
2. [MCP_SPEC.md](MCP_SPEC.md): the full agent-facing contract. It holds the server instructions, every tool's final description text and schemas, errors, worked flows, contract tests and client setup. Agents are the primary users, so this is as important as the UI.
3. [UI_SPEC.md](UI_SPEC.md): screens, components, tokens, states and accessibility.
4. [design/prototype.html](../design/prototype.html): the visual and behavioural reference. Open `?selftest` to render every view.
5. [design/sample-data.json](../design/sample-data.json): the seed data, exported from the prototype.
6. [templates/AGENTS-docket.md](templates/AGENTS-docket.md): the block each project adds to its `AGENTS.md` or `CLAUDE.md`. Ship it in the repo; the README tells owners to use it.
   - [../skills/](../skills/README.md): the agent skills (owner decision 27). Ship them in the repo; CI lint-checks them against the tool contract.
7. [ROADMAP.md](ROADMAP.md): what is deliberately *not* in V1 (dispatching, contracts, a knowledge layer), the pre-pilot checklist, and the TERSL reference notes. Don't build anything from it.
8. Background only, not instructions: [REQUIREMENTS_DRAFT.md](REQUIREMENTS_DRAFT.md) (requirement IDs such as A05 and H04 cited below), [UI_DESIGN.md](UI_DESIGN.md) (design rationale and revision history) and [JIRA_RESEARCH.md](JIRA_RESEARCH.md).

**Where the docs disagree:** this file and UI_SPEC.md win over the requirements draft and UI_DESIGN.md. Where the prototype and UI_SPEC.md disagree, UI_SPEC.md wins. Every place this spec deliberately departs from the draft is listed in [Decisions](#14-decisions-log).

---

## 1. What V1 is

Docket is a local **agent coordination service** with a human supervision UI. It's the shared, enforced source of truth that agents work through: work items and their dependencies, eligibility to start, lead claims and leases, plans and evidence, decision records, and the owner's review gates. It runs as one Docker container on the owner's machine and serves three things on one port:

- an **MCP endpoint** (`/mcp`). Installed agent clients (Codex, Claude Code, and both launched as Orca workers) use it to plan, claim, update and hand off work;
- a **JSON API** (`/api`) for the web UI;
- the **web UI** (`/`). It exists so the owner can see what agents did, what they're doing, and what needs the owner.

The service never calls a model API and never launches an agent (O08). It is the **coordinator**, not the dispatcher (owner decision 18): it holds the authoritative record of what work exists, what is eligible to start, who holds it, and the rules (blocking, leases, review gates), and it enforces them on every call. Orca, or the owner, decides when to start an agent; the agent then asks Docket what to do.

### In scope for V1
All P0 requirements, plus four P1 items the owner pulled in: the Timeline layout, Label pages, burn-down and forecast (H14, A18), and the Jira import dry run and import (O05). The UI covers every screen in the prototype plus two screens that weren't prototyped: burn-down/forecast and Jira import. Those two are specified in UI_SPEC.md §9.

V1 also includes four coordination features from the 2026-11-14 review (owner decision 19):
- a **context bundle** for agents (`get_context`, §5.15);
- **decision records** that all agents can read (§5.14);
- **lean agent responses**: summary views, field selection and compact text results (MCP_SPEC §3);
- **stricter dependency rules**: a blocker can be required to be merged or verified, not just done (§5.2).

### Out of scope for V1
- Machine-readable full export (O06; a `docket export` CLI is a stretch goal, see M7).
- Bulk mutation tools for agents (A12).
- Git/CI integrations (A14).
- Sprints and dashboards (H12).
- A restore UI (restore is a CLI).
- Editing planned dates, effort and blocker links from the UI (part of H11; agents do it, or the owner leaves a note). The owner *does* edit title, description, outcome and acceptance criteria inline (owner decision 22).
- Access from other devices.
- Dispatching or launching agents (owner decision 18).
- Observing all merges and CI directly. A blocker's "merged" state comes from an agent-reported artifact or a primary PR in the optional GitHub sync (§5.2, §5.35); see ROADMAP.md.
- Versioned interface contracts with invalidation, and a general knowledge base beyond decision records (ROADMAP.md).

---

## 2. Architecture

```
┌─────────────────────────── docker container: docket ───────────────────────────┐
│  Node 22 process (TypeScript)                                                     │
│   ├─ Hono HTTP server on 0.0.0.0:7420 (published as 127.0.0.1:7420 only)          │
│   │   ├─ /mcp     MCP Streamable HTTP (bearer token)        ─┐                    │
│   │   ├─ /api/*   UI JSON API + /api/stream SSE (owner session)├─ domain services  │
│   │   ├─ /healthz /readyz                                    ─┘   (one write path)│
│   │   └─ /*       static React build (SPA fallback to index.html)                 │
│   ├─ scheduler: run-state sweeper (every 30 s), nightly backup (03:00 local)      │
│   └─ SQLite (better-sqlite3, WAL) + document store on /data                       │
└──────────────────────────────────── volume: docket-data → /data ───────────────┘
```

**One write path.** MCP tools and API handlers are thin adapters over the same domain services. Every mutation runs in one SQLite transaction: it validates, applies the change, bumps `version` and appends events. No adapter writes tables directly. This is how O04 holds: there is one task store, and agents and the UI see the same state.

### Stack
Owner decision 14 (see §14).

| Concern | Choice |
|---|---|
| Runtime | Node 22 LTS, TypeScript (strict), pnpm workspace |
| HTTP | Hono on `@hono/node-server` |
| MCP | Official `@modelcontextprotocol/sdk`, Streamable HTTP server transport, stateful sessions (`Mcp-Session-Id`) |
| DB | SQLite via `better-sqlite3`, `drizzle-orm` + `drizzle-kit` migrations, WAL mode, `foreign_keys=ON`, FTS5 |
| Validation | `zod` schemas in `shared/`, used by MCP tool schemas, the API and the web client |
| Web | React 19 + Vite, React Router, TanStack Query. Plain CSS using the prototype's tokens (no CSS framework) |
| Markdown | `markdown-it` + `DOMPurify` (render in the browser, sanitized) |
| Tests | Vitest (unit, integration), Playwright (end to end), `@axe-core/playwright` |
| Container | Multi-stage build, `node:22-bookworm-slim`, non-root user `docket` (uid 10001). The image carries `/app/release.json` (version, commit, migration and tool counts, minimum updater), which is `APP_VERSION`; releases are semver tags (decision 73, `docs/RELEASING.md`) |
| CI | GitHub Actions on GitHub-hosted `ubuntu-latest` runners (free on this public repo; no Namespace or self-hosted runners). One workflow, `.github/workflows/ci.yml`, on pull requests and pushes to `main` (decision 51). A draft PR runs no job: its `build` and `e2e` end skipped, never success, so Mergify won't queue it, and marking it ready starts the PR run. Mergify's queue drafts (`mergify/merge-queue/*`) are exempt and always run everything, except when Mergify marks one ready to merge a batch whose exact commit already passed (decision 68). `.github/ci/plan.mjs` decides what the run must prove. Parallel jobs run lint and typecheck, shared and web tests, server unit tests, server integration tests, the API and MCP contract suite (on the host and again with no network), one Docker build that every browser job reuses, four Playwright shards balanced by real spec duration, each on its own runner with its own container and data, and a job for protected mode and container replacement. The aggregate checks `build` and `e2e` pass only when every job they cover ended as planned; a failed, cancelled or unexpectedly skipped job fails them, and `e2e` also proves that each planned spec ran exactly once. A PR runs every non-browser job plus the browser specs its change reaches, and everything when it can't tell or when shared code, config, CI or dependencies change. Mergify's queue requires `full-suite`, which only a run of everything produces, so it tests each PR on a draft holding the exact combined code. It batches up to 3 PRs on one draft, starting a batch that isn't full after 3 minutes, and lands each batch with `merge-batch` as one merge commit whose tree is the draft's (decision 68, refined by T28). A push to `main` whose tree already passed `full-suite` skips the duplicate tests and reports why; any other push runs everything. The `image` workflow publishes every `main` commit regardless. Reports and traces are uploaded on failure. |

### Repository layout to create

```
server/      domain/ (services + rules), db/ (schema, migrations), mcp/ (tools), api/ (routes), jobs/, cli/
web/         src/ (routes, components, styles/tokens.css), e2e/ (Playwright)
shared/      zod schemas, types, enums, error codes
docker/      Dockerfile, compose.yaml, .env.example
design/      prototype.html, sample-data.json   (existing, reference only)
docs/        (existing)
```

### Configuration
Environment variables, with defaults:

| Var | Default | Meaning |
|---|---|---|
| `DOCKET_TOKEN` | (generated) | Agent bearer token for `/mcp`. If unset, generated on first boot into `/data/secrets/agent-token` (mode 0600) and shown in Settings. Never logged. |
| `DOCKET_PORT` | `7420` | Listen port inside the container. |
| `DOCKET_ALLOWED_HOSTS` | `127.0.0.1:7420,localhost:7420` | Host header allowlist (DNS-rebinding guard). |
| `DOCKET_LIVE_WINDOW` | `2m` | Run counts as *live* if its session showed signs of life within this window. |
| `DOCKET_STALE_AFTER` | `30m` | Open run with no signal for this long is *stale*. |
| `DOCKET_LEASE` | `60m` | Lead claim lease, renewed by any signal from the run. Suspended while the run is parked. |
| `DOCKET_PARK_MAX` | `24h` | How long a run may stay parked before it shows under Problems. It keeps its claim either way. |
| `DOCKET_RESTART_GRACE_MINUTES` | `15` | Decision 41: after a restart, each open lead run's lease runs at least this many whole minutes (at least 1). |
| `DOCKET_AGENT_PROBLEM_GRACE_HOURS` | `24` | Decision 37: how long, in whole hours, the leads of the items involved have to fix an agent problem (a conflict radar finding) before it reaches the owner's Problems. With no lead it reaches the owner at once. |
| `DOCKET_OVERLAP_GRACE_HOURS` | `24` | Decision 39: how long, in whole hours, an overlap Docket sequenced may stay unresolved before it reaches the owner on Needs you. |
| `DOCKET_PRODUCER_GRACE` | `30m` | How long a story with no worker stays In progress for its producer (decision 42, §5.23). |
| `DOCKET_RESUME_UNATTENDED` | `30m` | How long a parked run may sit `resume_ready` before it shows under Problems as "Ready to resume". |
| `DOCKET_ORPHAN_AFTER` | `15m` | How long a resource may stay unreleased after its run ends before it shows as an orphaned resource. |
| `DOCKET_PUSH_ROOT` | unset | Opt-in push install (decision 29): the container path of a host folder the owner mounts, for example `/host-code`. Unset means push install is off. |
| `DOCKET_PUSH_HOST_PATH` | unset | The same folder's path on the host, for example `C:/Users/me/code`, so the UI can show and accept host paths. |
| `DOCKET_DRIFT_CHECK_INTERVAL` | `15m` | How often push-folder installs are checked for files edited outside Docket (decision 30). |
| `DOCKET_PROTECTED_MODE` | `off` | Decision 32. `on` restores the owner unlock and the agent bearer token. |
| `DOCKET_BACKUP_AT` | `03:00` | Local time for the nightly backup. |
| `DOCKET_BACKUP_KEEP` | `14` | Days of backups kept, in every location. |
| `DOCKET_BACKUP_EXTRA_DIR` | (unset) | Opt-in extra backup location: the path *inside the container* of a host folder bind-mounted by the owner (e.g. `/backups-extra`). When it's set and writable, each nightly backup is also copied there (owner decision 24). |
| `DOCKET_TEXT_ONLY_CLIENTS` | `claude-code,codex-mcp-client` | MCP clients whose sessions get text-only tool results (MCP_SPEC §3 Results; owner decision 28): exact `clientInfo.name`s, comma-separated, ignoring case. `none` gives every client structured results. The default is the name Claude Code sends. |
| `DOCKET_SEED` | (unset) | `sample` loads the sample data into an empty database. |
| `DOCKET_SEED_STRESS` | `0` | Tests only (B35). With `DOCKET_SEED=sample`, `1` also loads the stress project `STR` (§8). The e2e instance and CI set it. |
| `TZ` | host TZ | Display time zone. Storage is always UTC. |

`docker/compose.yaml` publishes `127.0.0.1:7420:7420` only (O02), mounts the named volume `docket-data:/data` (plus a commented-out, opt-in bind mount for the extra backup folder, e.g. `~/DocketBackups:/backups-extra`), sets `restart: unless-stopped`, and has a healthcheck on `/healthz`.

### Volume layout

```
/data/docket.db (+ -wal, -shm)
/data/docs/<PROJECT_KEY>/<document_id>/v<n>/<filename>
/data/secrets/agent-token  /data/secrets/owner-key
/data/logs/calls-YYYYMMDD.jsonl   (diagnostic call log, kept 7 days)
/data/backups/docket-YYYYMMDD-HHMM.tar.gz
```

---

## 3. Security and identity

- **Network.** Only `127.0.0.1:7420` is published. Every request's `Host` must be in `DOCKET_ALLOWED_HOSTS`, otherwise 421. Requests with an `Origin` header must have an allowed origin (the MCP spec requires this), otherwise 403. Other devices and containers are out of scope. A container-network path is documented as off by default (O02).
- **Trust mode** (owner decision 32). `DOCKET_PROTECTED_MODE` (default `off`).
  - **Local trust (default):** no owner unlock and no agent token. The network and Host/Origin rules above still apply, so only processes on this machine reach Docket. Owner API requests record their origin: `actor_kind=owner` plus `via=browser` (same-origin page with the CSRF cookie) or `via=script` (anything else, with its user agent), shown in Activity.
  - **Protected mode (`on`):** the owner session and the agent bearer token below are required, as before decision 32.
  - **What a request needs in local trust (B31, `server/src/api/session.ts`).** The Host and Origin guards run first, in both modes. Then, on `/api`:
    - reads (`GET`, `HEAD`, `OPTIONS`) need nothing more;
    - a mutation **from a browser** needs the CSRF double submit: `X-Docket-CSRF` equal to this instance's `docket_csrf_<scope>` cookie. The server derives `<scope>` from a persistent, non-secret browser instance ID in `/data/secrets/browser-instance-id` and its primary configured allowed Host, never from the request's Host. This separates Docket copies on different ports even when they share a backup; browsers share cookies across ports on the same host. Each `/api` response names the cookie in `X-Docket-CSRF-Cookie`, which the typed browser client reads. The cookie's value is the session's value or a signed local value (`<nonce>.<hmac>`, keyed from the owner key, so rotating the key invalidates it). A browser without one gets it on its first `/api` response or page load (Path=/, SameSite=Strict, not HttpOnly). After replacing an instance on the same port with a different data volume, an old tab's mutation is refused with an instruction to reload Docket; the reload gets the new cookie. A request counts as from a browser when it carries `Origin`, `Sec-Fetch-Site` or a non-empty `X-Docket-CSRF`; browsers send `Origin` on every POST, PUT, PATCH and DELETE, same-origin included, so a page can't skip the check, and a foreign `Origin` (or `null`) never gets this far;
    - a mutation with none of those headers is **a script** (curl, an agent's shell): it needs nothing more, and is recorded as `via: script` with the first token of its `User-Agent` (printable ASCII, ≤ 40 characters; `unknown` without one; `redacted` if the header looks like a secret);
    - `/mcp` and `/agent-upload` need no token, and ignore one if sent; `GET /unlock` redirects to `/`; *Reveal token* (`GET /api/settings/agent-token`) is refused (403), so nothing on the machine can read the token ahead of a switch to protected mode. An unlocked session still works (its CSRF value is accepted); *Lock* without one is `validation`.
  - **`via` on owner events:** every owner mutation's events carry `data.via` (`browser` or `script`) and, for a script, `data.user_agent`; no schema change. Event rows show the actor as `owner (script: curl/8.4.0)` (Activity, and agents' event reads). In protected mode every owner mutation has the session and CSRF, so it is `browser`.
  - **The mode is configuration only:** read once at startup from `DOCKET_PROTECTED_MODE` (`on`, `off`, `true`, `false`; its pre-rename name still works, with the B28 warning). No route or tool changes it; Settings → Connections shows it (`connections.protected_mode`, and `endpoint.auth` `none` or `bearer`).
- **Agents.** In protected mode, `/mcp` requires `Authorization: Bearer <DOCKET_TOKEN>`; one token serves all clients (owner decision 16). In local trust, no token is needed; a token, if sent, is ignored.
  - **Who is calling:** the client name comes from the MCP `initialize` handshake (`clientInfo.name`), normalised: contains `codex` → `codex`; contains `claude` → `claude`; anything else is used as is. Agents add an optional `agent_label` (for example `orca-w3`) on `claim_lead` and `start_run`.
  - **Display:** the actor shows as `claude · orca-w3`.
  - **Storage:** events store `actor_kind=agent`, `client`, `label`, `session_id` and `run_id`.
- **Owner (protected mode).** The browser gets an **owner session**, and agents never get its credential. Without this, any local agent could `curl` the API and record a human approval, which breaks H06. How it works:
  - On first boot the server writes `/data/secrets/owner-key`: 32 random bytes, base32-encoded.
  - The first visit in a browser shows a one-field "Unlock Docket" screen. The owner pastes the key, printed by `docker compose exec docket docket owner-key`.
  - The server then sets the `docket_owner_<scope>` cookie: HttpOnly, SameSite=Strict, Path=/, 30-day sliding expiry. It's a signed session ID, and sessions are stored in the database. Port 7420 also accepts and sets the old `docket_owner` and `docket_csrf` names for existing sessions; protected-mode sessions on other ports need one new unlock after this cookie-name change.
  - `/api/*` requires that instance's session cookie. Mutating API calls also need the header `X-Docket-CSRF`, which must match that instance's CSRF cookie (double submit).
  - Settings → Connections has *Lock this browser* (ends the session) and *Rotate owner key* (ends all sessions).
- **Secrets.** Tokens, keys and Jira API tokens are never written to task content, events or logs, and logs redact `Authorization` headers. The Jira API token lives only in memory for the import session (§9).
- **What agents cannot do through MCP:** record review decisions, answer their own questions as the owner, write owner notes, archive or unarchive, delete projects, or release another agent's claim. Those are owner actions, available only through `/api`.

---

## 4. Data model

SQLite tables. Every row has `id`, `created_at` and `updated_at`; all timestamps are UTC ISO-8601. Mutable entities also carry an integer `version` (starting at 1, incremented on every change) for optimistic concurrency (A07).

| Table | Key columns | Notes |
|---|---|---|
| `projects` | `key` (2–5 uppercase letters, unique), `name`, `short_name`, `color`, `next_seq`, `default_satisfied_when` (done\|merged\|verified, default done), `deleted_at`, `created_by` (nullable: the agent that created it through `onboard_project`; null for the owner, the seed or a Jira import; B29) | Item IDs are `<KEY>-<n>`. `next_seq` increments inside the creating transaction. |
| `items` | `id` (`RCP-14`), `project_key`, `type` (Epic\|Story\|Task\|Bug), `title`, `description_md`, `outcome_md`, `status`, `priority` (1–3), `epic_id` (nullable; must be an Epic in the same project), `planned_start`, `planned_end`, `dates_set_by`, `dates_set_at`, `effort` (number, nullable), `effort_unit` ('pts'), `closed_by` (owner\|agent\|imported), `closed_at`, `archived_at`, `jira_key`, `imported` (bool), `from_review` (JSON: `{item_id, round, hr_item_id}`), `version` | `status`: inbox, planning, ready, progress, review, done, canceled. Decision 36 adds `shared_none_at`. B40 adds the reported branch (`branch`, `branch_by`, `branch_at`) and what the radar found (`radar_branch`, `radar_branch_matches`) (§5.21). B41 adds `branches` (JSON: the reported branches, `[{name, by, at}]`, up to 10), which replaces B40's three branch columns (no longer written). DKT-60 (migration 0037, §5.48) adds `ready_acceptance` (JSON `{lines, by, at}`: the acceptance lines at the latest move to Ready) and, on an Epic, `producer` (an agent label, ≤ 40), `producer_at` and `producer_session` (the recording session's fingerprint). |
| `acceptance_criteria` | `item_id`, `position`, `text` | Ordered list. |
| `labels` | `project_key`, `name`, `brief_md`, `brief_by`, `brief_at` | Unique per project. |
| `item_labels` | `item_id`, `label_id` | |
| `links` | `from_id`, `to_id`, `type` (blocks\|relates), `satisfied_when` (null = the blocked item's project default; done\|merged\|verified), `reason` (nullable), `created_by` | For `blocks`, `from` blocks `to`. Creating a link that closes a cycle is rejected (A04). |
| `plan_versions` | `item_id`, `version_no`, `reason`, `created_by` | The Work checklist history (A16). Each `set_plan` writes a version. |
| `work_steps` | `item_id`, `plan_version_no`, `position`, `text`, `state` (todo\|current\|done\|blocked\|skipped), `was_text`, `change_reason`, `from_review` (JSON), `added_by`, `state_by`, `state_at`, `details_md` (≤ 10,000, nullable; decision 33), `source` (≤ 100, nullable), `details_version` | The current plan is the latest `plan_version_no`. |
| `subagent_logs` | `item_id`, `work_step_id`, `name`, `outcome`, `evidence`, `provenance` (observed\|relayed), `child_run_id`, `reported_by_run_id` | A17. |
| `agent_checks` | `item_id`, `position`, `text`, `state` (todo\|pass\|fail\|skipped), `evidence`, `provenance` (agent\|observed\|relayed\|ci), `added_by` | The checklist's Agent review section. |
| `hr_items` | `item_id`, `position`, `text`, `state` (declared\|ready\|approved\|deferred), `added_by` (owner\|agent actor), `last_decision` (JSON), `follow_up_item_id`, `kind` (null\|release_accept; DKT-60), `version` | Human review items. `ready` means it's in the current packet. A Release may have none; an existing `release_accept` remains protected (§5.48). |
| `packets` | `item_id`, `round`, `content_hash` (displayed as `pkt-xxxx`), `built_from_commit`, `estimate`, `how` (JSON), `checked` (JSON), `gaps` (JSON), `created_by`, `state` (open\|decided\|withdrawn) | One row per round. |
| `packet_items` | `packet_id`, `hr_item_id`, `text_snapshot` | Freezes the item text as it was in this round. |
| `packet_attachments` | `packet_id`, `document_version_id`, `caption` | |
| `review_decisions` | `packet_id`, `hr_item_id`, `kind` (approve\|changes\|defer), `note`, `into` (checklist\|bug), `follow` (ticket\|none), `result_ref`, `decided_at` | Always owner. |
| `review_moves` | `id` (`rvm_…`), `item_id`, `hr_item_id` (null once removed), `step_text`, `check_text`, `reason` (each ≤ 500), `state` (pending\|approved\|kept), `requested_by`, `decided_at`, `check_id`, `version` | DKT-60 (§5.48): an agent's proposal to move a review item to an agent check. One pending per review item. |
| `runs` | `item_id`, `parent_run_id`, `client`, `label`, `session_id`, `is_lead`, `state` (open\|needs_input\|finished\|failed\|interrupted), `last_signal_at`, `last_signal_kind` (session\|report\|relayed), `lease_expires_at`, `restart_deadline_at` (a child's deadline to signal after a restart, decision 41), `summary`, `error`, `current_step_id`, `end_reason` (finished\|failed\|released\|lease_expired\|owner_released\|service_restart\|canceled), `parked_reason`, `waiting_on` (JSON), `parked_at`, `workspace` (JSON: host, repo, path, branch, base_ref, base_sha, head_sha, pushed_sha, dirty, updated_at), `orchestrator` (JSON: name, dispatch_id, task_id, run_id), `brief_document_version_id`, `external` (JSON, ≤ 2 KB), `unpushed_handled_at` (set by the owner's *Keep for later* or *Safe to discard*), `unpushed_outcome`, `worktree_check` (decision 41), `producer`, `producer_hold_until`, `status_update` (JSON: by, client, at), `park_activity` (JSON: since, flag) (decision 42, §5.23), `coordinator_park` (JSON: by, client, at, until, ended_at; decision 44, §5.25), `wait_flags` (decision 45), `exit_report` (JSON: outcome, left, via, at, seq; decision 61, §5.42) | The displayed run state is derived (§5.4). The stored `state` gains `parked`. Workspace state is derived (§5.16). |
| `run_resources` | `id` (`rsc_…`), `run_id`, `kind` (process\|dev_server\|session\|container\|temp_dir\|port\|other), `label`, `locator` (JSON: pid, port, session_id, container, path, host), `started_at`, `released_at`, `released_by`, `release_note` | §5.16. |
| `questions` | `item_id`, `run_id`, `text`, `asked_by`, `answer`, `answered_at`, `read_by_agent_at` | |
| `owner_notes` | `item_id`, `text`, `read_by_agent_at` | |
| `commits` | `item_id`, `run_id`, `sha`, `branch`, `message`, `pr_url`, `pushed`, `reported_by`, `reported_at` | Drives packet staleness. With `pushed`, it also sets the run's `workspace.pushed_sha`. |
| `agent_files` | `id` (`af_…`), `key` (`skill:<name>`, `agents_block`, or exactly `guide:onboarding`, the onboarding guide; B30 migration 0007), `layer` (bundled\|service\|project), `project_key` (project layer only), `current_version_id`, `bundled_hash_at_edit` | One row per key, layer and project. Unique `(key, layer, project_key)`. §5.17. |
| `agent_file_versions` | `id` (`afv_…`), `file_id`, `version_no`, `content` (≤ 50,000, B21), `sha256`, `author`, `note`, `created_at` | Immutable. |
| `project_workflows` | `project_key`, `version_no`, `content_md` (≤ 10,000), `author`, `note`, `created_at` | Versioned; the newest is current. Delivered in `get_context` (§5.15). |
| `installs` | `id` (`ins_…`), `at`, `client` (claude\|codex), `target_kind` (repo\|user), `project_key` (nullable), `path` (nullable; required for push), `method` (command\|push), `manifest` (JSON: key → `{version_id, sha256}`), `token_sha256`, `token_expires_at`, `token_used_at`, `removed_at`, `removal` (JSON), `removal_token_sha256`, `removal_token_expires_at`, `removal_token_used_at` | §5.17, §5.36. `user` rows are legacy (decision 50). A command install keeps only its token's sha256 and expiry, never the token (B21). |
| `agent_file_proposals` | `id` (`afp_…`), `project_key` (nullable), `file_key`, `content`, `reason`, `based_on_version_id`, `run_id`, `proposed_by`, `state` (pending\|approved\|declined), `decided_at`, `decided_note`, `result_version_id` | §5.19. `based_on_version_id` is an `afv_…` or `wf_…` ID (not a foreign key), null for Workflow notes that didn't exist yet. |
| `instruction_reports` | `id` (`irp_…`), `source` (agent\|push_check), `run_id` (nullable), `install_id` (nullable), `project_key`, `location`, `files` (JSON: key → `{sha256, content?}`), `at` | §5.19. |
| `drift` | `id` (`dft_…`), `install_id`, `project_key` (nullable: a user-wide install), `file_key`, `change` (edited\|missing\|extra), `state` (open\|adopted\|restored\|kept_local), `local_sha256` (null when missing), `report_id` (the instruction report that found it), `detected_at`, `resolved_at` | One open row per install and file; *Keep local* stores the accepted hash. B26 added `change` and `report_id`. A report without an `install_id` is stored but raises no drift. |
| `onboarding_sessions` | `id` (`onb_…`), `project_key`, `started_by`, `client`, `run_id` (nullable), `started_at`, `state` (in_progress\|ready_for_review\|reviewed), `summary`, `questions` (JSON), `finished_at`, `reviewed_at` | §5.20. Events written during a session carry `data.onboarding_session`. One session in progress per project. B29 added `client` (only the client that started a session may resume or finish it) and `run_id`; `summary` is set (≤ 4,000) once finished, and `questions` is an array of at most 20. |
| `shared_parts` | `id` (`spt_…`), `project_key`, `key` (kind-prefixed, normalised; ≤ 200; unique per project), `kind` (table\|model\|endpoint\|file\|other), `paths` (JSON globs, ≤ 20), `single_writer`, `note` (≤ 1,000), `created_by` (`owner` or the agent), `archived_at`, `version` | §5.21 (decision 36; B38). Archiving is the owner's remove. |
| `item_shared_changes` | `id` (`isc_…`), `item_id`, `part_key`, `change` (add\|change\|remove), `note` (≤ 500), `declared_by`, `declared_at`, `member`, `design_impact` (none\|changes_approved_design), `design_note` (≤ 500), `disputed` | §5.21. Unique per item and part. `items.shared_none_at` marks an item that declared none. B46: `part_key` is the key as declared, with its member. |
| `part_overlaps` | `id` (`pov_…`), `project_key`, `item_a` < `item_b`, `claimed_first`, `parts` (JSON), `state` (open\|sequenced\|compatible\|resolved), `note`, `link_id`, `raised_at`, `decided_by` (owner\|docket), `decided_at`, `outcome` (parallel\|sequence\|owner), `reason`, `evidence` (JSON), `version` | §5.21. One live row per pair (B38). B46: `open` is an owner question; a row `decided_by: docket` is an automatic outcome. |
| `design_reviews` | `id` (`drv_…`), `project_key`, `item_id`, `entries` (JSON: `[{part, change, note}]`), `state` (open\|approved\|sent_back\|withdrawn), `note`, `requested_by`, `decided_by`, `decided_at`, `version` | §5.21 B46 (decision 39). One open per item. It pauses that item only. |
| `part_leases` | `id` (`pls_…`), `project_key`, `part_key`, `item_id`, `run_id`, `taken_at`, `expires_at`, `ended_at`, `end_reason` (released\|owner_released\|done\|handed_off\|expired) | §5.21. One live lease per part. |
| `undeclared_holds` | `id` (`udh_…`), `item_id`, `packet_id` (nullable), `via` (submit_packet\|set_status), `parts` (JSON), `files` (JSON, ≤ 2,000), `state` (open\|added\|sent_back), `note`, `decided_by`, `decided_at`, `version` | §5.21 (B38 resolution). One open per item; the row is the owner question. |
| `radar_findings` | `id` (`rdf_…`), `project_key`, `branch_a`, `branch_b`, `item_a`, `item_b` (null for the main branch), `source_a`, `source_b` (reported\|discovered; B40), `files` (JSON), `seen_at`, `cleared_at`, `merge_first` (B46) | §5.21. One open finding per branch pair. |
| `usage_turns` | `key` (PK), `project_key`, `item_id`, `link` (ticket\|overhead\|unlinked), `client`, `session_id`, `at`, `workspace`, `model`, `fresh_input`, `cached_input`, `cache_write`, `cache_write_1h`, `output`, `received_at` | §5.34. One row per model response. Never message content. Deleted with the project. |
| `artifacts` | `item_id`, `kind` (url\|pr\|ci\|deploy\|test), `label`, `url`, `state`, `provenance` | A08 evidence links. |

| `documents` | `project_key`, `item_id` (nullable), `name`, `kind` (planning\|packet_attachment\|import_report\|brief\|other; `brief` is written only through `claim_lead`/`start_run`) | Unique `(item_id, name)`. |
| `document_versions` | `document_id`, `version_no`, `mime`, `size`, `sha256`, `path`, `created_by` | Immutable. |
| `events` | `seq` (autoincrement, the change cursor), `at`, `actor_kind` (owner\|agent\|system), `client`, `label`, `run_id`, `project_key`, `item_id`, `type`, `summary`, `data` (JSON), `inverse` (JSON, nullable), `mutation_id`, `idempotency_key` | Append-only (O03). `summary` is the one-line text shown in Activity. |
| `idempotency` | `key`, `client`, `request_hash`, `response`, `expires_at` | Retained 24 h. |
| `decision_records` | `id` (`dec_…`), `project_key`, `scope_kind` (project\|epic\|label\|item), `scope_id`, `title`, `decision_md`, `rationale_md`, `authority` (owner\|agent), `author` (actor), `status` (active\|superseded\|withdrawn), `supersedes_id`, `confirmed_at`, `version` | §5.14. Separate from review decisions. Decision 38 (B44; migration 0014) adds `acknowledged_at` (the owner's *Acknowledge* on Needs you) and `review_grouped` (agent project records that predate the review card; set by the migration). |
| `owner_sessions` | `id`, `created_at`, `last_seen_at`, `user_agent` | |
| `settings` | `key`, `value` | |
| `search_fts` | FTS5 over item `id`, `title`, `description_md`, `outcome_md`, labels, `jira_key` | Kept in sync by triggers. |

**Derived values, never stored:**
- **blocked:** at least one unresolved `blocks` predecessor.
- **for you:** the item has a packet ready or an open question.
- **date risk:** see §5.9.
- **cycle membership:** see §5.2.
- **displayed run state:** see §5.4.

---

**Orca resource audit (#186, #187, #199).** Migration 0035 adds nullable `runs.resource_observation`. The host sync helper reads exact dispatches recorded on runs and posts only bounded state, resource counts, process candidates and artifact categories. Docket never derives a stop or claim release from silence. A fresh failed, lost or unverifiable dispatch on a parked claim raises `dispatch_custody`; a finished run with an active dispatch, terminal, possible child, retained agent after its two-minute window or in-progress worktree raises `dispatch_resources`. A verified live observation or a clean completed audit clears the corresponding problem. `get_digest.resource_inventory` is capped, distinguishes queued, active, parked and completed, and displays four global and two per-Epic coordinator admission limits. Orca remains the sole dispatch executor and owns terminal release; a possible child needs exact parentage proof before any stop. Ignored private artifacts are retained, and unknown process or worktree state prevents cleanup. Parked and active custody observations expire after five minutes. Ended-resource warnings and digest rows use a 15-minute display window: the installed 66-target rotation took about 6m51, and the bounded 80-target inventory needs at most five 16-target passes. At the 90-second collection deadline plus 60-second cadence per pass, five passes consume 12m30 and leave 2m30 scheduling margin. A delayed or failed rotation makes individual evidence stale again. This longer window never authorizes cleanup; exact current Orca custody is required for any action. An unchanged but newer observation advances freshness and writes one batch-level quiet `sync.ingested` event only when no resource category changed. This does not appear in the default agent activity feed; an explicit event-type subscription can see it. At 80 targets in 16-target batches the conservative batch-ingest bound is five such events per minute (7,200 per day); the current one-batch-per-minute helper normally emits at most one per minute (1,440 per day). These rows follow normal event storage with no automatic pruning, so capacity must be monitored if the target set stays large.

**Explicit settled resource reconciliation (#199).** The coordinator may run `tools/docket-orca-reconcile.mjs` for one exact Docket run and Orca Dispatch. Inspection is the default. Execution requires an explicit flag, a fresh finished/failed Docket target, matching Orca custody and settled outcome, elapsed retention, a non-protected owned terminal resource, and clean or explicitly preserved private git state. Orca `worker-stop` handles only its supervised helper tree; `worker-release` is used when none is recorded. The tool reads back release, closes only exited exact-worktree terminals, checks for active agents and unattributed process candidates, then marks the same worktree completed and reads back the result. Unknown parentage, live terminals or a changed target hold the operation. This is an Orca-side coordinator action, not a Docket dispatcher or Docket claim mutation; see [the operator guide](../tools/DOCKET-ORCA-RECONCILE.md).

## 5. Domain rules

The server enforces these. Each rule cites its source.

### 5.1 Status transitions
Workflow (owner decision 8): `inbox → planning → ready → progress → review → done`, plus `canceled`.

| From → To | Who | Guard |
|---|---|---|
| inbox → planning | owner, agent | — |
| planning → ready | owner, agent | Agents may move to Ready when the project's workflow says so. The tracker doesn't judge readiness (decision 11). |
| ready → planning | owner, agent | — |
| ready → progress | agent via `claim_lead`, or `set_status` | Not blocked. |
| progress → progress (resume) | agent via `claim_lead` | No active lead claim. This is how sent-back work and failed runs are picked up again (the `resumable` filter). |
| progress → ready | owner (*Return to Ready*, *Release lead claim*), agent, sweeper on lease expiry | Ends the lead claim. |
| progress → review | agent via `submit_packet` | At least one human review item exists. |
| review → progress | owner decision with any "changes"; owner *Ask for a fresh packet*; agent | — |
| progress or review → done | agent via `set_status`, or the owner's decision outcome | **No human review item may be `declared` or `ready`** (decision 13, the only gate the tracker enforces). Agent checks are recorded, not enforced. |
| any open → canceled | agent (reason required), or owner (reason optional; owner decision 23) | An epic with open children is refused, naming them. An active lead run ends as `interrupted`, and its claim is released. An open packet is withdrawn. Owner cancel is undoable (it restores the status, not the run). |
| done → progress | agent (reopen, reason required) | — |

- Epics follow the same statuses. An epic can only become done when every child is done or canceled.
- `closed_by` is `owner` when the owner's packet decision closes the item, `agent` when `set_status` does, and `imported` for Jira imports.
- An invalid transition returns `validation` with the allowed transitions (A10).

### 5.2 Links, blocked, ready, cycles
- **When a blocker counts as cleared** depends on the link's effective `satisfied_when` (the link's own value, else the blocked item's project default, else `done`):

  | `satisfied_when` | Cleared when the blocker is… |
  |---|---|
  | `done` | in status done |
  | `merged` | done, **and** either a `pr` artifact with state `merged` (agent-reported) or a primary `github_pr_links` PR whose `github_prs.state` is `merged` (synced from the optional GitHub connection, §5.35). A related PR alone does not clear it. |
  | `verified` | done, **and** every human review item on it is approved (none deferred) |

  - Until then the predecessor is **unresolved**.
  - `link_items` with `verified` on a blocker that has no human review items returns `validation`: "Declare human review on X, or use done."
  - **A verified blocker that closes with deferred items stays unresolved.** Problems shows "RCP-22 needs RCP-12 verified, but 1 check was deferred" with *Open* (Dependencies tab).
  - Changing a project's default or a link's value re-evaluates blocked state immediately and records an event.
  - When an agent closes a ticket as Done with a `merged` dependant but neither merged-PR source is known, `set_status` succeeds and returns `merged_pr_missing`, naming the waiting tickets and asking for `link_artifact`. The warning does not hold the close.
- **A canceled blocker stays unresolved,** and Problems shows "Blocked by canceled X" with *Remove link*. The tracker never silently unblocks.
- **Blocked:** open and has an unresolved predecessor. Blocking crosses projects. Parent epics and `relates` links never block.
- **Link reasons (DKT-143):** `link_items` requires a trimmed, 1–200-character reason for `relates`; it is optional for `blocks`. A new reason updates an existing link, and omission preserves its reason. Existing rows with no reason stay valid and read as "no reason given". Questions and notes claiming another ticket blocks work show the actual direct link type, direction and reason, or say no blocks link exists; a producer verifies the gate before escalation.
- **Ready to start** (A05): status `ready`, not blocked, and no active lead claim.
- **Cycles:**
  - `link_items` runs a DFS and rejects a link that would create a cycle. The error includes the path, for example `DOC-7 → DOC-8 → DOC-7`.
  - Imported data can still contain cycles. Strongly connected components are computed on read; each one larger than one node is a Problem whose *Fix* opens the Dependencies view.

### 5.3 Lead claims
A15.
- `claim_lead` is atomic, a conditional update on "no active lead run". It works on Ready items that aren't blocked (moving them to `progress`) and on `progress` items with no lead (resuming them).
- A failed lead run (`finish_run` with `failed`) or a send-back from the owner leaves the item in `progress` with no lead. It shows under Problems (failed) or as `resumable`.
- If someone else holds the claim, it returns `conflict` with the current claimant, lease expiry and last signal, and records the rejected claim as an event. The Activity view shows those rejections.
- A claim creates an open lead run with `lease_expires_at = now + LEASE`. Any signal (§5.4), or a unique working Orca observation matched to that open lead, extends the lease. **A parked run's lease is suspended** (§5.16): it neither expires nor goes stale.
- **When the lease expires,** the sweeper ends the run as `interrupted` ("lease expired"), releases the claim, and moves the item from `progress` back to `ready`. The checklist, logs and partial work stay on the ticket, and an event records why.
- **Owner *Release lead claim* on a ticket:** same effect, earlier. It needs a confirmation dialog whose focus starts on Cancel.
- **Owner handoff of an In progress Epic:** `POST /api/items/:id/handoff-epic` ends its current lead as `interrupted` (`owner_released`), preserves the plan and partial work, and keeps the Epic In progress with no producer hold. Another provider can claim it immediately with its own producer name. It works even while the current lead is live; the confirmation names the current agent and explains that its old run cannot continue. This action cannot be undone because an ended run cannot be revived. It avoids the Epic start gate on tickets added mid-epic. A missing lead, stale item version, non-Epic or other status is refused without changing the item.
- **If the original agent comes back** after either, its next call naming the old run returns `conflict` with the current state.
- **On service start (decision 41; B49):** open runs **stay open**, with their claim, workspace and `run_id`. Each lead's lease is extended to at least now + `DOCKET_RESTART_GRACE_MINUTES` (default 15), including one that ran out while Docket was down, and is never shortened. The agent's next call with its `run_id` continues, over a new MCP session if need be. If it never returns, the normal lease expiry ends it with `end_reason: lease_expired`. Parked runs are unchanged. One `service.restarted` event records how many runs were kept (none when no run is open). A lead silent only because of the restart is an agent problem until the grace ends (§5.22). **Child runs** have no lease, so a restart gives each open child a deadline instead (`runs.restart_deadline_at`, now + the same grace). Any signal with its `run_id` clears the deadline and it carries on as before. A child still silent at the deadline ends as `interrupted` with `end_reason: service_restart` and one `run.ended` event, and its worktree follows the normal at-risk and safe rules; nothing is deleted. The deadline is stored, so another restart inside the window keeps it (it never moves later), and a child whose deadline passed while Docket was down ends at boot. It isn't a general lease: it exists only between a restart and the child's next signal, and a child outside a restart can stay silent as before. A parked child keeps its parked behaviour and gets no deadline. Ending a child never touches its parent, the claim or the item. Runs are never shown as finished unless the agent finished them.

### 5.4 Run signals and displayed state
A06, H05. **The rule: never show more certainty than the data supports.** A signal is one of:
- **session:** an MCP request from the same MCP session that started the run, or a successful server→client MCP `ping` on that session. The sweeper pings the open sessions of open runs every 60 s.
- **report:** a tool call that names the run but arrives from a different session.
- **relayed:** a parent run reporting on a child's behalf.

The optional host collector reads Orca's working-chat list every 30 seconds. It sends no chat text. Only one current chat whose ticket key, client and worktree path uniquely match an open lead counts as presence; its observation expires after `LIVE_WINDOW`. A normal report does not erase that observation. Incomplete or failed reads add no presence.

| Displayed | Condition |
|---|---|
| live | open, and either a same-session MCP signal or a uniquely matched local Orca working observation is within `LIVE_WINDOW` |
| reported | open, no recent MCP session or Orca working observation, and the last agent signal of any kind is within `STALE_AFTER` |
| stale | open, and no agent signal for `STALE_AFTER` or fresh Orca presence |
| parked | `state = parked` (§5.16). Never stale while parked. Shown with what it's waiting on. |
| needs input | `state = needs_input` (an open question) |
| failed / finished / interrupted | terminal `state` |

Display labels and their one-line meanings are in UI_SPEC.md §5 (run state). Subagent log entries never imply a heartbeat (JIRA_RESEARCH, last paragraph).

### 5.5 Checklist
H13, A16, A17.
- **Work steps** are the agent's plan. `set_plan` replaces the whole list as a new plan version with a reason. `update_step` changes one step's state. Revisions keep `was_text` and `change_reason`, which the UI shows as strikethrough and "Changed: …". The owner can add a step (`added_by=owner`) and remove their own undone steps. An agent's `set_plan` always keeps owner-added steps, though the agent may change their state. The same applies to owner-added agent checks under `set_checks`.
- **Step details** (decision 33): each step may carry `details_md` and a `source`. `set_plan` sets them per step (patch semantics: omitted means unchanged); `update_step` can replace `details`; the owner edits them in the step dialog with `expected_version` on `details_version`. Details carry over unchanged when a plan revision keeps the step. Owner-added steps keep owner-set details. The write checks (secrets, item references) apply.
- **Imported steps take added details** (decision 34; B36): a step the Jira import wrote (an owner step with a `source`, on an item with `imported` set; the owner's own routes never set a source) accepts details from agents through `set_plan` and `update_step` when they set details where there are none or extend them (the current text, less trailing whitespace, stays at the start). Rewriting or clearing them is `forbidden`, as are its text and source; its state is open to agents like every owner step. Owner-typed steps stay fully protected. The events carry `details_added: true` and the step history reads "details added by <agent>". Nothing new is stored.
- **Agent checks** have state and evidence. The owner can add one, and remove their own while it's still todo.
- **Human review items:**
  - Agents and the owner can add them. While an item is `declared`, its author can edit or remove it. The owner can also change agent-added items, but agents can't change owner-added ones (`forbidden`).
  - Items in the current open packet (`ready`) are locked.
  - Items added while a packet is open stay `declared` and go into the next round.

### 5.6 Packets and decisions
Decision 13, H04.
- **`submit_packet`:**
  - is refused when the item is blocked, when a packet is already open, when there are no declared items (close with `set_status` instead), or when an agent check is `fail` and no gap in the packet mentions it;
  - creates a round with all `declared` items (or a given subset);
  - sets them to `ready`;
  - stores `built_from_commit`, `how`, `checked` (each with provenance), `gaps` and attachments;
  - moves the item to `review`;
  - computes `content_hash` from the canonical JSON.
- **Owner decision** (`POST /api/review/:id/decisions`): one atomic call, with a verdict for every `ready` item, otherwise `validation`.
  - **approve:** item → `approved`, `last_decision={kind:'approve', round, at}`.
    - **With a note** (decision 35): `note` is optional (≤ 4,000), and `keep` (`item` by default, `epic` or `project`) is accepted only with a note on approve. The note is stored on the verdict and in `last_decision`, and the server posts an owner note on the item, "Approved with a note: <note>" (event `owner_note.added`, delivered like other owner notes, §5.7). The packet shows it in the round, and the item's Activity shows it.
    - **`keep=epic`** (refused with `validation` when the item has no epic) **or `keep=project`:** the server also publishes an owner decision (§5.14) in that scope: title = the note on one line, ≤ 120 characters, cut at a word boundary with an ellipsis; `decision_md` = the full note; `rationale_md` = "From your review of <ITEM>, round <n>: <finding text>"; `authority=owner`. The verdict's `result_ref` holds the decision's ID ("→ decision for the epic's future tickets" on the packet). `decision.published` logs on the epic or the project as usual, with `data.from_review`; the item's `review.decided` event lists it in `data.kept` and `objects`, and its Activity row links it. It's written in the same transaction as the verdict, so Undo reverts both. Agents on future tickets get it through `get_context` and `get_item` (decisions in scope); no MCP tool changes.
  - **changes:** `note` required. `into=checklist` adds a work step whose `from_review` is set. `into=bug` creates a Bug in **Ready** (the owner has already decided it needs fixing) with the parent's project, epic and priority. Its title is the note, truncated to 70 characters with an ellipsis; `from_review` points back, and a `relates` link joins the two. The human review item goes back to `declared` with `last_decision` holding the note.
  - **defer:** `note` optional. The item becomes `deferred`. With `follow=ticket`, the server creates a Task in Inbox (the parent's project, epic and priority) titled `Verify: <item text, truncated to 60 characters>`. The Task carries a copy of the item as `declared`, `from_review` points back, a `relates` link joins the two, and the parent stores `follow_up_item_id`.
  - **Outcome:**
    - any `changes` → status `progress`, packet `decided`;
    - otherwise → status `done`, `closed_by=owner`, unless an existing Done gate holds. A code packet with a linked PR stays In progress until a merged PR is known from an artifact or primary GitHub sync (§5.2). The approved packet remains decided; `set_status done` also holds it until merge evidence arrives, when the agent may close the ticket. A packet built from documents keeps its existing close path.
  - **Approvals carry forward:** approved items stay approved in later rounds. If a commit is reported after an approval, the UI shows "code changed since", and nothing re-opens.
- **Stale packet:** an open packet is stale when a commit is reported for the item after the packet was created with a SHA different from `built_from_commit`. For an epic-level packet, a commit on any child counts.
  - Needs you and the packet show "out of date".
  - Owner *Ask for a fresh packet*: the packet becomes `withdrawn`, its `ready` items go back to `declared`, the item returns to `progress`, and the server posts an owner note: "Please submit a fresh packet; code changed after <sha>".
- **Epic-level review:** human review declared on an epic. In the UI, a child with no review items of its own says "reviewed with its epic".
- **Deferred, not verified:** a deferred item whose follow-up isn't done, or that has no follow-up. The list is visible to the owner (Needs you, Work filter) and to agents (`deferred_reviews`). A deferred item clears when the owner or an agent re-declares it and it later gets approved, or when its follow-up ticket reaches done with its own review approved.

### 5.7 Questions and owner notes
- `ask_owner` creates an open question and sets the run to `needs_input`. An item has at most one open question at a time. Since decision 47 it carries a required contract (§5.28).
- Before storing a new question, `ask_owner` compares its meaningful words with active decisions in the project's, epic's and ticket's scope (excluding unconfirmed relayed instructions) and with the ticket's or epic's planning document versions current at their last Ready transition. A match returns at most three cited decision IDs or document versions, with short privacy-safe excerpts and a prompt to narrow the remaining choice; it stores no question or event. Existing open or unread-question gates and exact covered grants take precedence. An unrelated question follows the ordinary path (DKT-114 FR-003, DKT-121).
- The owner answers in Needs you or on the ticket.
- The next `get_item` (or `get_changes` event) delivers the answer and sets `read_by_agent_at`. Until then the UI says "Waiting for <agent> to read it". Reading it puts the run back to `open`.
- Owner notes are delivered the same way and listed under `unread_owner_notes` in `get_item`.
- `add_note { to: 'producer' }` records `producer_note.added` with the explicit recipient. The producer digest lists only those events, newest first, capped at four with the ticket route and 44-character title/text. A cursor selects only newly addressed notes, even if an unrelated event touched the same ticket. `get_changes` and `docket-wait` can filter `types=producer_note.added`; ordinary notes remain `note.added` (DKT-114 FR-004, DKT-121).

### 5.8 Archive
Owner only. `archived_at` hides a done item from the owner's default views (board, list, Timeline, Epics row, epic ticket list), and the item can be unarchived. Agent queries include archived items by default. Archiving an item that isn't done is rejected.

### 5.9 Dates, effort, forecast
H08, H14, A18.
- **Dates:** `planned_start` and `planned_end` are set by an owner or an agent, recording `dates_set_by` and `dates_set_at`. Actual dates come from run and status history: first `progress` to `done`.
- **Date risk:** an item's `planned_start` is before an unresolved blocker's `planned_end`.
- **Burn-down** for a scope (project, epic, or label):
  - one daily series of remaining effort: the sum of `effort` over open items in scope at the end of each local day, replayed from events;
  - scope additions are marked;
  - items without effort are counted and reported as "N not estimated", not as zero.
- **Forecast:**
  - Sample = effort completed per week over the last 4 full weeks. It's shown only when at least 8 estimated items were completed in that window and at least 2 weeks had any completion; otherwise "No forecast yet: needs 8 completed items with effort (have N)".
  - Method: Monte Carlo with 10,000 trials, drawing weekly throughput from the sample with replacement until remaining effort reaches 0. Report the P50 and P85 finish dates, plus the stated assumptions (window, n, rate) and "excludes N unestimated items".
  - Forecasts never overwrite planned dates.

### 5.10 Documents
H10.
- Each upload with the same `(item, name)` becomes a new immutable version.
- **Limits:** 25 MB through MCP (base64 inside JSON-RPC). Up to 500 MB through `POST /agent-upload` (bearer, multipart), which returns a `document_version_id` to reference from tools.
- Bytes are streamed to disk, `sha256` is recorded, and nothing is ever overwritten.
- **Preview formats** (rendered by the UI):
  - Markdown: rendered and sanitized;
  - text, log, json, yaml, csv: monospaced, JSON pretty-printed;
  - png, jpg, gif, webp, and svg (served as `<img>`, never inline);
  - mp4 and webm: `<video controls>`;
  - pdf: browser viewer in a sandboxed iframe;
  - anything else: download only.
- Responses set `Content-Disposition` and `X-Content-Type-Options: nosniff`.

### 5.11 Events, undo, change feed
- Every mutation appends events, including the old and new values that matter, in the same transaction (O03).
- Owner API mutations return a `mutation_id`. `POST /api/mutations/:id/undo` is accepted within 60 s if no later event touched the same objects; otherwise it returns `conflict`. Undo applies the stored `inverse` and records it as an ordinary event of the inverse's own type (for example `item.status_changed`). It has `data.undo_of = <mutation_id>` and the summary "Undid: <original summary>"; there is no separate `undo` event type (decided in B2).
  - The original mutation is marked undone, so undoing it again returns `conflict` ("already undone").
  - The undo gets its own `mutation_id` but cannot itself be undone (`validation`).
- The UI shows Undo in a 6 s toast.
- Agent mutations aren't undoable from the UI.
- `get_changes(cursor)` and `/api/stream` both read from `events.seq`.
- **Waiting on the feed (decision 40; MCP_SPEC §5.2).** `GET /agent/changes/wait`, `get_changes { wait_s }` and the installed `docket-wait` script (`.sh`, `.ps1`) share one waiter set (`domain/change-wait.ts`). A commit wakes it once: one query reads the new events and matches them to every waiter in memory, so waiters cost no database work. One shared 2 s scan catches writes from another process (the CLI), while anyone waits. A waiter ends on a match, at its timeout, on client disconnect, or at shutdown (503, and the script retries). `docket-wait` is in the manifest as `script:docket-wait.sh` and `script:docket-wait.ps1` (`version_id` `script:<hash>`), so *Check*, the scheduled drift check and *update available* cover it. Like the connection file it has no stored versions, an agent's `docket-check` report leaves it out, and an edit can be restored or kept but not adopted.

### 5.12 Delete project
O10. Owner only; the UI asks the owner to type the project key.
- In one transaction: delete the project's rows, then insert a tombstone.
- After commit: remove `/data/docs/<KEY>`. A failure retries at startup from the tombstone.
- Backups are untouched and age out on their own retention schedule (Settings says so).

### 5.13 Backup and restore
O03.
- Nightly at `BACKUP_AT`: `VACUUM INTO` a temporary database, then tar.gz it together with `/data/docs` into `/data/backups`.
- Keep `BACKUP_KEEP` days.
- **The schedule can't silently miss a night (decision 41; B49).** The job wakes 5 seconds after startup and every 60 seconds and compares the wall clock, so host sleep, clock jumps and restarts can't lose a run the way one long timer could. When the newest good backup is older than the last scheduled time, it runs **one** backup, however many nights were missed, and never two at once. `status.json` keeps the tries per scheduled time: a run the process didn't survive gets one more try, and a run that failed waits for the next scheduled time, so a broken backup can't loop. A new install isn't "behind" until a scheduled time passes after Docket first ran. A newest backup more than a day in the future (the clock moved back) doesn't count as current.
- **A failed or overdue backup is an owner Problem** (`backup_missed`, decision 41): failed at once, with the error; overdue one hour after the scheduled time. Each says when the newest good backup is from, and clears on the next success. Its ID includes the scheduled time, so acknowledging one night doesn't hide the next.
- CLI:
  - `docket backup now`;
  - `docket checksums`: prints item, event and document checksums, to compare a restore with its backup (B15);
  - `docket restore <file>`: refuses while the server is running. Run it with `docker compose run --rm docket docket restore …` after stopping the service. It verifies the archive before replacing anything.
- **Extra location** (owner decision 24): if `DOCKET_BACKUP_EXTRA_DIR` is set, the finished archive is also copied there, with the same retention. A failed or missing extra copy never fails the default backup; it shows as a Problem, "Extra backup copy failed: <reason>", until a later copy succeeds. `docket restore` accepts an archive from either location.
- Settings shows each location with its last successful backup time and how long backups are kept.

### 5.14 Decision records
Shared knowledge that agents must respect: "Nutrition is per serving", "Use the v2 design tokens". A record is short (title ≤ 120 characters, decision ≤ 4,000) and has a scope: project, epic, label or item. Agents see everything in scope for an item: its project, its epic, its labels, and the item itself.

**Planning decision boundary.** The planner records the owner's expected outcomes, constraints and review points in the design, and names the implementation choices delegated to agents. It asks the owner about genuine gaps during shaping, before those choices stall delivery. After approval, agents may choose within those bounds without repeat approval or routine notification. They record consequential shared choices as narrowly scoped agent decisions, or local choices as ticket notes. A deviation, conflicting owner instruction, newly material risk or cost, or destructive or irreversible action outside explicit authority goes to the owner with a recommendation and consequences. Project-specific approval gates remain in force. A later owner correction becomes a change request or follow-up; it does not make every covered choice require advance approval.

- **Authority:** `owner` or `agent`.
  - Agents publish with `authority=agent`.
  - The owner publishes with `authority=owner`, or **confirms** an agent record, which sets `authority=owner` and `confirmed_at`.
  - **Owner records are authoritative.** Agents can't supersede or withdraw them (`forbidden`). To challenge one, an agent uses `ask_owner`.
- **Superseding:**
  - an agent may publish a record that supersedes an *agent* record;
  - the owner may supersede anything;
  - the old record becomes `superseded`, and both remain readable.
- **Withdrawing:** an agent may withdraw its own agent records, and the owner any record. Withdrawn records drop out of context bundles but stay in history.
- Every change is an event (`decision.published`, `.confirmed`, `.superseded`, `.withdrawn`, and since decision 38 `.acknowledged`, owner only) on the scope item, or on the project for project-scope records.
- **Where the owner sees them (decision 38; B44).** Item, epic and label records show where they apply (UI_SPEC §6.3.5): a ticket's Details lists its own, its epic's and its labels' records, an epic's its own and its labels'. **Project records are not listed on tickets or epics**; one line, "N project decisions also apply · View", links to the project's Decisions page (UI_SPEC §6.3.7), where they are managed. The item detail API still sends every record in scope; the UI filters. Agents are unchanged: `get_context`, `get_item` and `list_decisions in_scope_of` include every record in scope, project ones included.
- **Needs you (decision 38; B44).** An active **agent** record of **project** scope that the owner hasn't acknowledged is a Needs you card (counted as for you) until the owner confirms, withdraws or supersedes it, or **acknowledges** it: `POST /api/decisions/acknowledge` `{decision_ids}` sets `acknowledged_at` (the record stays an agent decision; one `decision.acknowledged` event each, undoable). Undoing a confirm or withdraw brings the card back. Records that existed before decision 38 (`review_grouped`, set by migration 0014) show as one grouped card per project ("3 project-wide decisions by agents to review") with *Review* and *Acknowledge all*. Item, epic and label records never raise attention. The sample seed's one agent project record (DOC's `dec_2`) is seeded acknowledged.

### 5.15 Context bundle
`get_context` assembles what an agent needs to *work on* an item in one bounded, read-only response, so agents stop stitching it together over several calls. Contents, in priority order:
1. the item's essentials: title, status, outcome, acceptance, open question and answer, and a **count** of unread owner notes (`get_item` delivers them and marks them read; `get_context` never does);
2. active decision records in scope, owner records first;
3. the epic's outcome/brief, and the briefs of the item's labels;
4. blockers and dependents: ID, title, status, cleared or not, and the first line of each one's outcome;
   - 4b. the **current step** (decision 33; B34): the step in state `current`, else the first `todo`, with its source and details. The details count in the budget and are cut inline with "…truncated; read it with get_step RCP-14 wst_…"; when not even its header line fits, it's left out with a marker naming `get_step`;
   - 4c. the item's **problems** (decision 37; B42): each open problem's ID, kind, what's wrong, what fixes it and who acts, in the owner's words, and the newest 5 proposed resolutions with the owner's choice and note. Placed before shared changes (4d), rendered after them; when they don't fit, resolutions go first, then problems from the end, with a marker ("2 problems; ask get_context with a larger budget");
   - 4d. **shared changes** (decision 36; §5.21 Context);
5. the project's **Workflow** notes (decision 29), current version, truncated last among sections 1–5;
6. for Markdown planning documents on the item and its epic, the newest version of each. Text is included until the budget runs out; after that, only names and versions;
7. the latest review round's decisions and notes, if any.

**Budgets** (approximate tokens, counted as characters ÷ 4): `small` 1,000, `medium` 3,000 (the default), `large` 8,000. Sections are filled in the order above. Truncation is marked inline ("…truncated; read pantry-prd.md v3 with get_item"), never silently.

### 5.16 Recovery: workspaces, briefs, resources, parking
Owner decision 26, after an Orca crash pruned worktrees that held in-flight work. The aim: a crashed orchestrator or worker restarts **without guessing**, and nothing is left running unnoticed. Docket only **records**; the coordinator acts (Principle I).

- **Workspace.**
  - Set on `claim_lead` and `start_run`; patched by `heartbeat`.
  - `report_commit` with `pushed: true` sets `pushed_sha`.
  - `head_sha` comes from the latest reported commit or heartbeat.
  - **Derived state per worktree path:**
    - `in_use`: an open run;
    - `parked`: a parked run;
    - `at_risk`: no open run, and `dirty`, or `head_sha` ≠ `pushed_sha`, or unreleased resources; **or** a run ended unexpectedly (`lease_expired`, `service_restart`, `owner_released`) and its item is still open with no newer lead run, because that work is still in flight even if it's clean and pushed (B10 resolution);
    - `safe_to_prune`: all runs ended, pushed, clean, resources released, and no interrupted work waiting to be picked up again;
    - `unknown`: not enough data.
- **Brief.** `claim_lead` and `start_run` accept the brief as text (≤ 20,000 characters), stored as an immutable document of kind `brief` named `brief-<run_id>.md` on the item, or as a `document_version_id`. It's linked from the run. A restart re-sends it unchanged.
- **Parking.**
  - `park_run` sets `state = parked` with a reason and `waiting_on`. While parked the run never goes stale, its lease is suspended, its workspace counts as `in_use`, and it keeps its claim.
  - **Only work resumes it (decision 42).** A later call to a mutating tool with the `run_id`, such as `heartbeat`, resumes it (events `run.parked` and `run.resumed`). The rule reads each tool's registered kind, so a new tool can't get it wrong by being left off a list. Read tools, including `get_item`, leave its state, lease and park alone and write no event. `park_run` re-parks.
  - **A coordinator can park it for a limited time (decision 44, §5.25).** The run's own park has no time limit, and its own later `park_run` replaces a coordinator's.
  - `resume_ready` is true when every `waiting_on.items` entry is done or cleared, or `until` has passed.
  - **Problems:**
    - "Parked for 24h" after `PARK_MAX`;
    - "Ready to resume, unattended" after `RESUME_UNATTENDED` with `resume_ready` true.

    Neither releases the claim; the owner can *Release lead claim* as usual.
- **Resources.**
  - Declared and released through `heartbeat` (`resource.declared` and `resource.released` events).
  - `finish_run` warns about unreleased resources and unpushed commits.
  - When a run ends for any reason, its unreleased resources stay listed. After `ORPHAN_AFTER` they show as "Orphaned resources" under Problems until a later run of the item, or the owner, marks them released.
- **End reasons.**
  - Every run that ends records an `end_reason`: `finished` and `failed` (`finish_run`), `released` (`release_lead`), `lease_expired` (sweeper), `owner_released` (*Release lead claim*), `service_restart` (a child run silent past its restart deadline, decision 41; on a lead run, history from before B49) or `canceled` (owner cancel).
  - **Work left in a worktree** (`unpushed_work`) shows under Problems when any run ends (including `finished` and `failed`) while `dirty` is true or `head_sha` ≠ `pushed_sha` (B10 resolution, matching MCP_SPEC §10 test 20). It clears when a later run reports a pushed commit, when git shows nothing is left, or when the owner chooses an outcome.
  - **It is checked against git (decision 41; B49).** With each radar run, for the ended runs that left work, `domain/worktree-check.ts` checks the project's repository from the host helper's facts (**B76:** Docket runs no git; §5.35): the worktrees source gives a listed worktree's head, whether it is in the main branch, its commits on no remote and how many files `git status` lists; the git source checks each run's commit (`headRequest`): in the main branch or on a remote ref, and how many commits are on neither, even when its worktree is gone. Both read with no fetch and nothing written (a test hashes `.git` before and after). It never runs on a read. Without fresh facts (no repository, the helper hasn't reported, or its facts are older than 10 minutes) the check is cleared, so the row is unverified and says it's **waiting for the host helper**; a commit the helper's pass didn't reach keeps the stored check. The result is bookkeeping on the run (`runs.worktree_check`, no event) and counts for 24 hours. Commits and uncommitted files are reported separately, and a commit already on main is never called unpushed. When git can't confirm something, the row says it's the last reported state (unverified).
  - **Outcomes (decision 41).** `POST /api/runs/:runId/unpushed-handled` takes `{outcome?: keep|discard}` (undoable; `runs.unpushed_outcome`). *Keep for later* (`keep`) takes it off Needs you and leaves the worktree `at_risk`, so it isn't pruned. *Safe to discard* (`discard`, also the default, which is what *Handled* did) lets the worktree count as `safe_to_prune`. Neither commits, pushes, saves or deletes anything, and Docket never removes a worktree or files itself.
- **`recovery_report`** (MCP_SPEC §5.9) is read-only and assembles the restart list. The coordinator's recovery procedure is in the [`docket-coordinator` skill](../skills/docket-coordinator/SKILL.md).
- **Limits.** Docket never checks folders, stops processes or prevents pruning: it has no host access, by design (the one exception is the opt-in agent-files push folder, §5.17). The coordinator does those things using this record.

### 5.17 Agent setup: agent files, workflow notes, install (decision 29)

**Decision 50 changes this section:** Docket no longer creates user-wide installs. What follows about them describes legacy rows only (§5.36).
- **Files.** The agent files are each `skills/<name>/SKILL.md`, each of its references `skills/<name>/references/<topic>.md` (decision 66, §5.46), and the AGENTS.md block (`docs/templates/AGENTS-docket.md`). At startup the server loads the copies in the image into the **bundled** layer. When the bundled content changes on upgrade, a new bundled version is added; owner edits are never overwritten.
- **The delivery skill (decision 52, B66).** `skills/docket-delivery/SKILL.md` is a sixth bundled skill, found and installed like the rest with no list to update. It ships to every project, so the skills lint also refuses a pilot, ticket, repo, CI product, batch, PR or decision number in it. An install made before it shipped has no manifest entry for it, so it shows "update available" and raises no drift until it is reinstalled.
- **The producer skill (decision 55, B71).** `skills/docket-producer/SKILL.md` is a seventh bundled skill, for a session that owns one epic and dispatches independent implementers. It is found and installed like the rest, and an earlier install shows "update available" with no drift. It points to the coordinator, planner, worker and delivery skills instead of copying them, works with any orchestrator or none, and passes the same project-specific-names guard as the delivery skill. Soft dependencies use today's `relates` link plus a recorded outcome, so no link type, status or MCP tool is added.
- **Layers and resolution.** For a project, the effective version of each file is its project override, else the service-wide edit, else bundled. Each edit is a new immutable version with author and note. *Revert* creates a version equal to the layer below (or removes the override). If a file was edited while the bundled version was X and the bundled version is now Y, it's flagged "bundled version updated", with a three-way view (bundled X → bundled Y, and the owner's edit). B23: *Revert* removes the edit or override from use (its versions stay as history), so the layer below applies again and later upgrades reach it. Only the shipped files can be edited. Diffs are line diffs computed in the browser from the versions the GET routes return. Editing again, even with the same text, re-bases the edit on the current bundled version and clears the flag.
- **How the UI presents the layers (B25).** The storage model above is unchanged; the Agent files screen (UI_SPEC §6.7b) shows two ideas instead of three layers. The **default** is what every project uses: the service-wide edit if there is one, else bundled ("Docket's version"); *Reset to Docket's version* is the revert of the service layer. **<Project>'s copy** is the project override, shown only for a project that has one; *Customize for <project>* creates it from the current default (a PUT of the project layer with `expected_version` 0), and *Use default* is the revert of the project layer. A copy is flagged "the default changed" when the server's bundled-updated flag is on its project layer, or when the service edit's current version is newer than the copy's (computed in the browser from the versions the GETs return). "Customized in" (All projects) comes from listing each project's files; no route was added. The screen follows the project switcher and never says bundled, layer, override or service-wide.
- **Workflow notes** are per project, versioned, ≤ 10,000 characters, and included in `get_context` (§5.15). B25: the old block's project questions moved into a Workflow notes starter (`docs/templates/WORKFLOW-starter.md`, bundled into the web build), each with a suggested answer, which *Start from template* loads into the editor unsaved. The shipped AGENTS.md block is generic and has no `{{…}}` placeholders; `{{KEY}}` is still filled for a project's repo install if an owner's edit uses it.
- **Install bundle.** A tar.gz of the effective files laid out for the client and target:
  - Claude Code: `.claude/skills/<name>/SKILL.md` in a repo, or `~/.claude/skills/<name>/SKILL.md` user-wide;
  - Codex: `.codex/skills/` and `~/.codex/skills/`, per verification V7;
  - the AGENTS.md block is inserted between `<!-- docket:begin -->` and `<!-- docket:end -->` in `AGENTS.md` (Codex) or `CLAUDE.md` (Claude Code), appended with markers if absent, and nothing outside the markers changes;
  - a `.docket-manifest.json` lists each file's key, version ID and sha256, plus the install ID.
- **One-time seeds** (DKT-60 FR-208; §5.49): an install may carry `seeds` from the approved onboarding kit, the constitution and the project paragraph. Each is written once, only where allowed (the constitution where no file is; the paragraph above the Docket section of a file with no text outside the markers), for push and command installs alike, and neither is in the manifest, so the check, drift and updates never change them.
- **Command install.** `POST /api/installs` returns a single-use download token, valid 10 minutes and loopback only, and PowerShell and bash one-liners that download `GET /install/:token` and unpack it into the target. The install is logged when the token is used.
- **Push install** (opt-in; FR-125): only when `DOCKET_PUSH_ROOT` is set and writable.
  - The target path must be inside the push root.
  - The server writes only the skill folders, the manifest, the `docket-check` scripts next to it (decision 30, B27b) and the marked AGENTS.md section, and never deletes or overwrites other files, except folders Docket itself installed and recorded, when unmodified (below).
  - Settings shows a *Test* that writes and removes a probe file.
- **Check.**
  - **With push:** `POST /api/installs/:id/check` reads the installed files and diffs them against the manifest's versions (changed, missing, extra skill folders).
  - **Without push:** the install response also carries a check one-liner that hashes the local files against the manifest and prints the differences.
- **Never** run anything on the host, follow symlinks out of the push root, or read outside it.
- **Never deletes, except folders Docket itself installed and recorded, when unmodified (B28).** The rename from Task Lite left installs with `tasklite-*` skill folders, a `.tasklite-manifest.json` and `<!-- tasklite:begin/end -->` markers. Both install methods:
  - treat the old marker pair as a valid section (not damaged markers) and replace it with the `docket` markers; a file with both pairs is refused;
  - read the previous manifest at the location (`.docket-manifest.json`, else `.tasklite-manifest.json`), and remove each `tasklite-*` skill folder it lists, but only while the folder holds nothing but its `SKILL.md` and that file still matches the recorded sha256 (CR bytes removed). This is the one deletion: folders Docket wrote and recorded, unmodified;
  - keep an edited old folder and report it ("old name, edited locally"); the check and `docket-check` list it as extra under its old key, and Agent files offers *Adopt* (as the `docket-*` file, its frontmatter name updated) or *Keep local*. *Restore* can't remove it;
  - leave the old manifest and `tasklite-check` scripts in place (never deleted).
  `docket-check` and the drift check read either manifest name and either marker pair, and reports or proposals that still use `skill:tasklite-*` keys are mapped to `skill:docket-*`. Migration 0005 renamed the stored keys; an old install's manifest entries record the folder they were written to (`installed_as`).
- **B24 resolutions** (install and check; agreed with the coordinator):
  - **Layout** (`installLayout` in `shared/src/install.ts`), relative to the base (the repo, or home for user-wide): `.claude/skills/<name>/SKILL.md` or `.codex/skills/<name>/SKILL.md`; the block in `CLAUDE.md`/`AGENTS.md` (repo) or `.claude/CLAUDE.md`/`.codex/AGENTS.md` (user-wide); the manifest at `.claude/.docket-manifest.json` or `.codex/.docket-manifest.json`. A user-wide install from the UI sends the service-wide set (no project).
  - **The block as installed:** the template's leading HTML comment is stripped, and `{{KEY}}` is filled with the project key for a project's repo install only. The Install dialog warns when `{{…}}` placeholders remain (*Edit block*, *Install anyway*).
  - **The marked section:** replaced between the markers, or appended after a blank line (the old text stays an exact prefix), or a new file. A missing or repeated marker refuses the install, and nothing is written.
  - **The manifest's `sha256`** is the installed content's with CR bytes removed: a skill's equals its version's sha256; the block's is the rendered block's. The check hashes the same way (the block is the text between the markers, less one newline at each end), so Git's line endings on Windows aren't edits.
  - **Command install:** `record` appends `install.recorded` with `data.stage: "command_issued"` ("Install command created: …"); the download appends a second with stage `downloaded` ("Installed by command: …", actor system). Push appends one with stage `pushed`. The log lists push installs and downloaded command installs. The token is kept out of the write path's arguments, rows, events and logs (tested by grep).
  - **The one-liners** download into a temporary folder, unpack with `tar` (Windows' own `tar.exe` from PowerShell), and run the bundle's dependency-free install step (`install.sh` / `install.ps1`, ASCII). A repo install refuses a folder without `.git` before it uses the token. PowerShell runs the step as a script block, so it works under the Restricted execution policy. Tested for real with bash, PowerShell 7 and Windows PowerShell 5.1.
  - **Push paths:** a host path under `DOCKET_PUSH_HOST_PATH` (any case and slashes for a Windows path), a container path under the root, or a path relative to the root. The base folder must already exist. Each escape is blocked in `server/src/domain/push-root.ts`.
  - **Check:** *extra* means a `docket-*` skill folder that isn't in the manifest; other skill folders are the owner's own. A symlinked installed file reads as *edited* (never followed). **Contract change (B24):** each edited file of a push check carries `local_content` (≤ 50,000 characters; for the block, the text between the markers), so the UI diffs it against the version sent. The command check prints each file's state with the version ID sent.

### 5.17b Several clients, install state and the AGENTS.md import (decision 34)
- **Several clients in one install.** `POST /api/installs` takes `clients: ["claude", "codex"]` (1–2, no repeats) or, as before, `client`; exactly one of the two. The clients are installed in a fixed order, Claude Code first. Each client is its own install: its own `ins_…` ID, manifest, log row and `install.recorded` event (`data.clients` lists the group). The response keeps every earlier field (`install_id` is the first client's; push's `result.files` lists every client's files) and adds `clients: [{ client, install_id, files: [{ path, change?, note? }], check_command? }]`, the one summary the dialog shows. A command install's `files` are the paths it will write, without `change`.
- **Push:** every client is planned (each write's bytes, every target checked, every marker and connection file validated) before any client writes, so a damaged `AGENTS.md` stops the Claude Code files too.
- **Command:** one token for the group. A single client's row stores the token's sha256, as before; with several, each row stores the sha256 of `<token>:<client>` (the unique token index holds, no migration). The download finds every row of the token, builds one bundle with each client's step in `docket-install/<client>/` and a wrapper `install.sh`/`install.ps1` at the top, and marks each row used in one write. The wrapper first runs every client's step in check-only mode (`DOCKET_CHECK_ONLY=1`, or the PowerShell step's third argument `check`), which validates markers and connection files and writes nothing, then installs each client in turn. A single-client bundle is laid out exactly as before.
- **CLAUDE.md imports AGENTS.md:** a Claude Code repo install that creates `CLAUDE.md`, in a repo that already has `AGENTS.md`, writes `@AGENTS.md`, a blank line, then the marked section (`mergeMarkedSection`'s `importAgents`; the push and both install steps). "Already" means before this install: push plans Claude Code before Codex writes, and the command's wrapper runs Claude Code first. An existing `CLAUDE.md` never gets the line. It sits outside the markers, so the check and drift ignore it. The push summary notes it on `CLAUDE.md`.
- **Install state** (`GET /api/install-state?project&path`): per client, from the latest install at that target (the project's repo installs; nothing without a `project`, decision 50; push, or a command whose bundle was downloaded) and the open drift rows of that install, with nothing new stored:
  - `not_installed`: no such install;
  - `changed`: open drift on it ("Changed outside Docket");
  - `update_available`: `outdated` lists each key whose effective version differs from the version sent, each file added or removed since, and the connection file when the trust mode changed;
  - `up_to_date` otherwise.
  It also returns `markers` per client and `defaults`: when `path` is a repo folder inside a ready push folder, Docket looks (read-only, no symlinks followed) for `.claude/` or `CLAUDE.md` (Claude Code) and `.codex/`, `.agents/` or `AGENTS.md` (Codex); `defaults` are the clients with markers or an install there, else both. Otherwise `markers` is null.

### 5.18 Help center (decision 29)
Articles are Markdown files in `docs/help/<slug>.md`, with front matter `title`, `summary` and `anchors` (the screens and states that link to them). They're bundled into the web build: no API, no database. The UI lists them at `/help`, renders them at `/help/:slug`, includes them in palette results, and shows a "?" link wherever an anchor applies. Content changes ship as normal PRs.

---

### 5.19 Agent proposals and drift (decision 30)
- **Reading.** `get_agent_files {project}` returns the files and Workflow notes in effect for that project (content, version ID, sha256, and where each comes from), so an agent edits the current text.
- **Proposing.** `propose_agent_file_change {project?, file, content, reason, based_on_version_id}` stores a **pending proposal**. `file` is a skill key, `agents_block` or `workflow`. With `project`, it targets that project's copy; without it, the default. It changes nothing. The write checks (secrets, item references) apply. At most 5 pending proposals per file and project; a newer proposal from the same run replaces its own older one.
- **Deciding.** The owner approves (saved as a new version of the target, author "proposed by <client · label> · approved by owner"), edits then approves, or declines with an optional note. If the target changed since `based_on_version_id`, the review shows a three-way view. Every decision is an event, and approval is undoable like any owner edit.
- **Agents can't write agent files directly** (FR-130). The owner routes stay owner-only.
- **Instruction reports.**
  - **From agents:** `claim_lead` accepts `instructions?: { install_id?, files: [{ key, sha256, content? }] }`. The installed `docket-check` script produces it, and includes `content` (≤ 50,000 characters) only for files whose hash differs from the manifest. The report is stored on the run.
  - **From the push folder:** a scheduled check (`DOCKET_DRIFT_CHECK_INTERVAL`, default 15 min, and at startup) runs the B24 check on every push install's location.
- **Drift.** A report that differs from the install's manifest raises a drift record per location: changed, missing and extra files. The owner sees a Problems row, "Agent files changed outside Docket · <project> · <file>", with the diff when content is available, and three remedies:
  - *Adopt*: save the local content as the project's copy, as an owner edit;
  - *Restore*: reinstall Docket's version (push, or show the command);
  - *Keep local*: accept it; no new alert until the content hash changes again.
- **Runs** show "Instructions: docket-worker · Recipe App's copy v2", with ⚠ "edited locally" when the reported hash differs from what was sent.
- **B27 resolutions** (agreed with the coordinator, or settled in the build and listed in the PRs):
  - **Proposals:** the target must be a file Docket ships (or `workflow`), and `based_on_version_id` a version of it (any layer) or of the project's notes. A newer proposal from the same run removes its own older pending one (the event says so). *Approve* saves through the owner's edit path with the author "proposed by <client · label> · approved by owner" ("edited and approved" when the owner changed the text); the note is the owner's, else the agent's reason. A decided proposal can't be decided again (`conflict`). Workflow notes versions carry their `wf_…` `id` (optional, B27a).
  - **`docket-check`:** `docket-check.sh` and `docket-check.ps1`, written next to the manifest by both install methods. It hashes like B24's check, prints one line of JSON (`install_id`, and each present file's `key` and `sha256`, plus `content` for a file that differs, ≤ 50,000 characters), leaves missing files out, lists extra `docket-*` skill folders, and stops at 20 files. The PowerShell version prints non-ASCII as `\uXXXX`.
  - **Reports and drift:** an unknown `install_id` is stored as no install. Text is kept only for files that differ. Against the manifest: *edited* (another hash), *missing* (not reported), *extra* (a `docket-*` skill the install didn't write); other keys are unknown and only listed on the run. A later report updates an open record when the hash or kind moves on, and resolves it as `restored` when the file matches again. A newer install at the same location (client, target, path) resolves an older install's open records. A record resolved by *Keep local* or *Adopt* accepts its hash. A quiet push check writes nothing (no report row, no event); the push check uses the latest push install per location. **Reporting never blocks claiming** (gate review): a reported file whose text looks like a secret keeps its key and sha256 and loses its text before the write check (`claim_lead`'s adapter, and the push check), and the report and the drift record say `content_withheld: secret` (`driftSchema` gains it, optional). The text is never stored or logged; *Adopt* is then unavailable with that reason.
  - **Remedies:** *Adopt* needs the local text and a shipped key; a missing file can't be adopted. *Restore* reinstalls the install's current effective files (push writes them; command returns a new command) and resolves every open record of that install; an extra folder can't be restored (Docket never deletes). The Problems row's reason is "<file> edited|missing|added outside Docket · <project short name or user-wide> · <where> · found by the scheduled check | reported by <agent> on <item>", with `drift_id` and no item.

### 5.17a Connection files (decision 32)
The agent-files install (§5.17) also writes each client's **project connection file** into the repo:
- Claude Code: `.mcp.json` with `{"mcpServers": {"docket": {"type": "http", "url": "http://127.0.0.1:7420/mcp"}}}`. In protected mode it adds `"headers": {"Authorization": "Bearer ${DOCKET_TOKEN}"}`, expanded by Claude Code from the environment.
- Codex: `.codex/config.toml` with `[mcp_servers.docket]` `url = "http://127.0.0.1:7420/mcp"`, plus `bearer_token_env_var = "DOCKET_TOKEN"` in protected mode.

**Merging:** an existing file is merged, adding or replacing only the `docket` entry; other servers and settings are kept, and invalid files are refused with a clear message, never overwritten. The files are in the manifest, so *Check* and drift cover them. They never contain a secret. The client asks once (Claude Code: approve the project MCP server; Codex: trust the project), and the Install dialog says so. A user-wide connection remains available as a copy-paste command for owners who prefer it.

**B31 resolutions** (agreed with the coordinator, or settled in the build and listed in the PR):
- **docket-check leaves the connection file out of its `claim_lead` report** (coordinator): an agent that claims is connected, and the key isn't part of `claim_lead`'s contract, which is unchanged. The push *Check*, the scheduled drift check and the copy-paste check command cover it; agent reports neither raise nor resolve its drift records, and runs' instruction lists leave it out.
- **Manifest:** key `connection`, path `.mcp.json` or `.codex/config.toml`, version `connection:local` or `connection:protected` (the mode it was written in; a command bundle and *Restore* rewrite it in that mode), sha256 of the entry's canonical text. Repo installs only; a user-wide install writes none. The address is `http://<first DOCKET_ALLOWED_HOSTS entry>/mcp`.
- **Canonical text, compared by every check:** JSON, the `docket` value with the whitespace outside strings removed; TOML, the `[mcp_servers.docket]` table's lines from its header to the next header, each trimmed, without blank and comment lines. Other servers, and reformatting, aren't drift. A file that can't be scanned reads as *edited*; no `docket` entry reads as *missing*.
- **What is refused:** JSON that isn't one object, or has a trailing comma, a comment, a bad literal, a repeated `mcpServers` or `docket`, or a non-object `mcpServers`; TOML with a line that isn't blank, a comment, a table header or `key = value` (multi-line strings and arrays are followed), an unclosed string or bracket, a repeated `[mcp_servers.docket]`, or `docket` defined another way (a dotted key, or an inline table under `[mcp_servers]`). Push answers `validation`; the command's install step stops before writing anything.
- **Where it's inserted:** the entry replaces the old `docket` value in place; otherwise it goes first in `mcpServers` (or a new `mcpServers` first in the object); a TOML table replaces the old one up to its last non-blank, non-comment line, or is appended after a blank line.
- **Three scanners, one behaviour:** TypeScript (`shared/src/connection.ts`: push, push check, drift), awk (`CONNECTION_AWK`: the bash install step and check command; POSIX awk, `BINMODE` for Git Bash) and PowerShell (`CONNECTION_PS1`, which also runs as one line in the check command). `connection-shell.test.ts` runs all three over the same files.
- **Drift:** migration 0008 rebuilds `drift` so `file_key` may be `connection`. Its card offers *Restore* and *Keep local*; *Adopt* is refused (it isn't an agent file).
- **Checked with the real clients (B31):** `claude -p` (2.1.326), run in the repo with `--setting-sources project` and no `--mcp-config`, used the project's `.mcp.json` server without a prompt and called `whoami`; an interactive session asks once. `codex exec` (0.157) ignored `.codex/config.toml` until the folder was trusted (`[projects.'<path>'] trust_level = "trusted"`, lower-case with backslashes on Windows), then called `whoami`.

### 5.20 Onboarding (decision 31)
- **New project** (owner): `POST /api/projects` with key, name, colour and `default_satisfied_when`. It follows the key and tombstone rules (§5.12, US9).
- **`onboard_project {key, name?, color?}`** (agents):
  - if the key is free, it creates the project, with `created_by` set to the agent;
  - if the project exists, it adopts it;
  - either way it starts an onboarding session and returns `{project, session_id, guide, existing: {items, jira_items, documents}}`;
  - `guide` is the effective onboarding guide (agent file key `guide:onboarding`; default `docs/templates/ONBOARDING-guide.md`), with the project key filled in (`{{KEY}}`).
- **The guide as an agent file** (B30; contract change approved for B30): `guide:onboarding` is a bundled agent file, loaded at startup with the skills, and the owner edits it on Agent files as the default or per project (kind `guide`, "Onboarding guide"). The project's copy applies once the project exists; a free key gets the default. It is served by `onboard_project` and the `onboard` prompt, never installed: installs, drift, the check script and `get_agent_files` leave it out, and proposals can't name it. `AGENT_FILE_KEY_RE` and the `agent_files_key` CHECK allow exactly that key (migration 0007 rebuilds `agent_files`, rows unchanged).
- **The guide** (bundled, editable like the other agent files). Its steps (DKT-77 added the mode and the kit, §5.49):
  1. **Survey:** Spec Kit `specs/*/{spec,plan,tasks}.md`, the constitution, issues, TODOs, READMEs and docs, the workflow material with paths and versions, and the merge path (a Mergify config, a GitHub merge queue through the `gh` CLI when available, or none; batching; whether CI runs on draft PRs), read only.
  2. **Choose the mode:** the signals table (workflow material or work only) and the rule: any workflow material means existing; only work, or unsure, means fresh.
  3. **Reconcile first:** `search_items` by Jira key, title and source path; enrich matches with `update_item` (acceptance, outcome) and links rather than creating duplicates.
  4. **Create the rest** in Planning: epics from features and specs, items from tasks, `blocked_by` from task dependencies, labels for cross-cutting areas, decisions from the constitution and ADRs, and specs and plans attached as planning documents.
  5. **Fill in the kit** from Docket's default texts at the guide's end: the notes' Project specifics (with the merge path in Merge and deploy) proposed with `propose_agent_file_change`, the constitution and paragraph as planning documents `kit-constitution.md` and `kit-agents-paragraph.md`; in existing mode only what doesn't collide, plus the inventory of every workflow input.
  6. **Ask** open questions with `ask_owner` on the epic.
  7. **Finish** with `finish_onboarding`, with the kit.
- **`finish_onboarding {session_id, summary, questions?}`** marks the session ready for review. Changes made during the session are tagged with `session_id`, so the review card can list them.
- **Tagging** (B30): every event an agent writes while its client has a session in progress on the event's project (its `project_key`, else its item's) carries `data.onboarding_session`. The match is by client only (`onboarding_sessions.client`, the normalised `clientInfo.name`); `agent_label` doesn't narrow it, since labels are optional and per call. Owner and system events are never tagged. The counts: **created**, items with a tagged `item.created`; **enriched**, other items with a tagged edit (`item.updated`, `item.status_changed`, `link.added`, `link.updated`, `document.added`, `human_review.declared`, `decision.published`, `note.added`); **documents**, distinct documents added; **decisions**, decisions published; **proposals**, `agent_file.proposed` (the latest Workflow one is `workflow_proposal_id`).
- **Never Ready** (B30): while a client's session is in progress, its `set_status` to `ready` on that project is `forbidden`; `create_item` only takes `inbox` or `planning` anyway.
- **The review card's links** (B30; contract change): `GET /api/work` takes `onboarding` (a session ID) and `onboarding_change` (`created` or `enriched`, both when omitted), limiting the items and the Epics row to that session's.
- **Calling `onboard_project` again** (B29): the same client, on a project where its own session is in progress, gets that session back (the same `session_id` and guide, `existing` counted again). Another client's session in progress is `forbidden`.
- **The MCP prompt `onboard`**, with arguments `project_key` and `project_name`, returns the same guide. It's the first MCP prompt; clients that don't support prompts use the tool. The server declares the `prompts` capability (`listChanged: false`), and text-only result mode doesn't affect prompts (MCP_SPEC §3).
- **Events:** `project.created`, `onboarding.started`, `onboarding.finished` (for you: it raises the badge) and `onboarding.reviewed` (contracts/events.md).
- **Contracts** (B29, T163): the schema, the two tools as stubs with their descriptions, the prompt (answering "Onboarding guide not available yet"), the server-instructions bullet, the routes as 501 placeholders, the events and the client. B30 (T164–T166) fills them.
- **Limits:** agents can't change project settings or delete projects (FR-140). An agent-created project shows "created by <agent> · review" until the owner marks one of its onboardings reviewed (the API's `created_by` is null from then on; the column keeps it).
- **Batches** (decision 34; B36; MCP_SPEC §5.13): `apply_batch` runs up to 100 operations (`create_item`, `update_item`, `link_items`, `upsert_label`, `set_plan`, `update_step`, `put_document`, `publish_decision`) in one call. Each is validated against its own tool's schema and run by its own handler through the write path in its own transaction (atomic per operation, never all-or-nothing), and reports its own result. `"$n"` arguments name an earlier operation's ID. Each operation's idempotency key is its own, or derived from the batch's key and its index (`batch:<sha256 of the key, 40 hex>#<index>`), so a retry replays what succeeded. Events are tagged with the onboarding session as for single calls. The onboarding guide and `docket-planner` tell agents to batch, and to add details to imported steps that a Spec Kit task matches instead of creating items.
- **The Jira import** writes `project.created` for the project it opens (B30; `project.updated` before), through the same insert as *New project* and `onboard_project`.

### 5.21 Shared changes and conflict guardrails (decision 36)

**Tables** (all project-scoped):
- `shared_parts`: `project`, `key` (kind-prefixed and normalised: `table:decks`, `model:Token`, `endpoint:POST /decks/{id}/export`, `file:src/Gameflow.Api/Data/Migrations/GameflowDbContextModelSnapshot.cs`, `other:<slug>`), `kind`, `paths` (JSON globs, repo-relative), `single_writer`, `note`, `created_by`, `archived_at`.
- `item_shared_changes`: `item_id`, `part_key`, `change` (add|change|remove), `note`, `declared_by`, `declared_at`; plus `items.shared_none_at`, set when an item declares none.
- `part_overlaps`: the pair (two item ids), the part key(s), `state` (open|sequenced|compatible|resolved), `decided_by`, `decided_at`. The row is the owner question (B38: no `question_id`; see the resolutions below).
- `part_leases`: `part_key`, `item_id`, `run_id`, `taken_at`, `expires_at`, `ended_at`, `end_reason`.
- `radar_findings`: the branch pair, `files` (JSON), `seen_at`, `cleared_at`.
- `undeclared_holds` (B38): the item, the held packet (null for `set_status` to `done`), the parts and files, `state` (open|added|sent_back), `decided_by`, `decided_at`.
- Also (B38): `packets.changed_files`, `packets.branch`, `packets.held_undeclared`; `projects.repo_path`, `projects.main_branch` (default `main`), `projects.radar_last_run_at`, `projects.radar_off_reason`.

**Rules:**
- **Ready gate:** `set_status ready` (agent or owner) is refused (`not_declared`) unless the item has declarations or `shared_none_at`. The owner may pass `override_reason`.
- **Overlap at claim** (decision 39 amends this: see B46 below; what follows is *Ask on every overlap*): `claim_lead` checks the item's parts against items that are In progress, In review, or Ready with a live claim. A shared key is an overlap unless that pair is `compatible`, or a `blocks` link already sequences them. On overlap, the claim fails with `seam_conflict` (`details: { with: [ids], parts: [keys] }`) and opens one `part_overlaps` row plus an owner question (Needs you, kind `overlap`). Re-claiming the same pair doesn't open a second question.
  - *Run one after the other* adds `blocks` (type `merged`) from the item claimed first to the other.
  - *They're compatible* records the pair as compatible, plus an optional note. That note is posted to both items as an owner note.
- **Declaring later:** declarations can change while an item is in progress. A new overlap found then flags both items ("Now overlaps GF-240 on model Token") and raises the question, but doesn't revoke the claim.
- **Leases:** a lease runs 2 hours by default (`DOCKET_LEASE_MINUTES`) and is renewable. It ends when the holder's item reaches Done or is handed off, when the holder releases it, or when it expires. **Expiry (decision 48):** every sweep ends a lease past its stored `expires_at` with `end_reason: expired` and one `lease.ended`, even when its holder is parked. The event carries `run_id`, a short `note` and `coordinator`, chosen as for a wait flag: the holder's recorded orchestrator, else the project's first registered coordinator. Rows that expired earlier close on the first sweep, and everything that treats an expired lease as free is unchanged. Owner *Release lease* is in the item's Shared changes section.
- **Hand-off** is `submit_packet` (a packet for human review) or `set_status` to `done` (closing with no human review):
  - both accept `changed_files` (≤ 2,000 repo-relative paths);
  - Docket maps them through each part's `paths`;
  - any part that isn't declared holds the item and raises a question (kind `undeclared_parts`) with *Add to the declaration* or *Send back*. On `submit_packet`, a `held_undeclared` flag on the packet: the packet is created, but the human review gate stays closed. On `set_status` to `done`, the move is refused with `not_declared` (`details.undeclared`, `details.files`) and the item stays where it was;
  - if `changed_files` is missing, an item with declarations shows "Changed files not reported" on the packet.
- **Conflict radar:**
  - the project setting `repo_path` (the folder as the host sees it; B76) and `main_branch` (default `main`);
  - `claim_lead`, `submit_packet` and `set_status` (to `done`) accept `branch`;
  - the helper on the host runs `git merge-tree --write-tree --name-only` for each in-flight branch against `main_branch`, and for each pair of in-flight branches whose items share a part or whose changed files intersect (B76: every 3 minutes; Docket judges every 15 minutes, soon after each new pass, and on demand);
  - it uses a temporary object directory (`GIT_OBJECT_DIRECTORY` set to a temp dir, with the repo's objects as alternates), so **nothing is written to the repository**. No fetch: local refs only, which worktrees share;
  - findings go to `radar_findings`, to both items ("Heading for a conflict with GF-240: 3 files"), to Needs you (Problems), and to `get_context`. A finding clears when the trial merge is clean;
  - with no repository the radar shows "Radar off: no repository"; until the helper reports it shows **"Waiting for the host helper"** with how to turn it on, and facts older than 10 minutes (about three passes) are **out of date**: findings stay, and none clears. The rest still works.
- **Context:** `get_context` adds `shared` with three parts:
  - the item's declarations;
  - overlapping in-flight declarations from other items (id, title, status, change, note);
  - up to 30 other in-flight declarations in the project.

  It also includes leases held, and radar findings for the item. All of this counts against the budget.
- **Activity:** events `shared.declared`, `overlap.raised|decided`, `lease.taken|ended`, `undeclared.held|decided`, `radar.found|cleared`, and `shared_part.saved` (B38: a part registered or edited).

**B38 resolutions** (contracts, T182; agreed with the coordinator, or settled in the build and listed in the PR):
- **Names:** earlier drafts said `submit_for_review` and `handoff`, which aren't Docket tools. Hand-off is `submit_packet` or `set_status` to `done` (coordinator). A refused close reuses `not_declared`, so there are three new codes.
- **Keys and paths** are normalised as MCP_SPEC §5.15 describes (`table` lowercased, `endpoint` as `METHOD /path`, `file` repo-relative with forward slashes, `other` a slug).
- **The owner question is the row:** an overlap (`part_overlaps`) or a hold (`undeclared_holds`) is the Needs you card itself, not a `questions` row, so it never takes the item's one open question (FR-022) and an agent can still `ask_owner`. Needs you gains the optional `overlaps`, `undeclared_holds` and `radar_findings`.
- **Holds have their own table** (`undeclared_holds`), since a `set_status` to `done` hold has no packet.
- **A declaration doesn't change the item's version**, so an agent's `expected_version` stays good; it's recorded as `shared.declared`. The owner's declaration and registry edits are undoable; overlap and hold decisions, lease release and the radar are not.
- **In flight** is Ready, In progress or Review (`IN_FLIGHT_STATUSES`), for overlaps, `list_shared_parts` and `get_context.shared`.
- **The Ready override** is `override_reason` on `PATCH /api/items/:id`, only with `status: ready`.
- **Parts in owner routes** are addressed by `spt_…` ID, since keys hold `:`, `/` and spaces. Key and kind are fixed once a part exists.
- **What B38 implements:** the registry, declarations (`declare_shared_changes`, the owner's route), `list_shared_parts`, the item's Shared changes section and the radar card's read, and `submit_packet` storing `changed_files` and `branch` as reported. **Placeholders for B39:** `take_lease` and `release_lease` (`unavailable`), the decisions, lease release and the radar's settings and run (501), the Ready gate, the overlap check at the claim, the changed-file check at hand-off, and `get_context.shared` (absent). B39 (T183–T185) built them; `us18-shared-contracts.test.ts` tests each.

**B39 resolutions** (T183–T185; settled in the build and listed in the PR):
- **The Ready gate** covers every move into Ready from Planning: `set_status`, the owner's `PATCH` (with `override_reason`, recorded in the `item.status_changed` summary and `data.override_reason`), and the label page's *Move N to Ready*, which refuses the whole move with `not_declared` and `details.items`. Giving work up (In progress → Ready, by the lead or on lease expiry) isn't gated: the item was Ready before.
- **The claim check** compares against items In progress or In review ("Ready with a live claim" is In progress: claiming moves it there), so two Ready items that declare the same part never refuse each other's first claim. A declaration's informational overlaps still include Ready items. The refused claim writes `claim.rejected` and the overlap in a write of its own (the claim's transaction rolls back), like a lease conflict. `search_items` `ready_to_start` leaves out an item whose overlap question is open while its other item is claimed, so unattended agents move on (SC-023).
- **"Claimed first"** is the item already claimed when the claim is refused; when an item declares later, it's the one whose lead claimed earlier. `overlap.raised` and `overlap.decided` are written on both items. An overlap becomes `resolved` when either item closes or is canceled, or, while undecided, when the two no longer declare a common part.
- **Leases:** a renewal moves the expiry outside the write path (no event, like a heartbeat). A lease also ends when its item is canceled (`released`, or `owner_released` for the owner's cancel). "Ends when the holder's PR merges" needs no rule of its own: Done and hand-off end it first.
- **Hand-off:** while a packet is held, deciding it is a `conflict` naming the parts. *Add to the declaration* adds each part as `change` with the note "Added by the owner at hand-off" and opens the packet. *Send back* withdraws a held packet, returns the item to In progress and posts the owner's note (or a default one). The packet view gains `shared` (changed files, branch, held parts, the hold, and `not_reported`).
- **Branches:** `claim_lead`'s `branch` goes into the run's workspace when one is reported, else into the `claim.granted` event's data. The radar reads an item's latest packet branch, then its lead run's workspace branch, then its latest claim's.
- **The radar** checks a pair when the items declare a common part or their changed files intersect (the packets' `changed_files` plus `git diff --name-only <main>...<branch>`). It reads local branches (`refs/heads/`, then `refs/remotes/origin/`), never fetches, and runs git with `GIT_OBJECT_DIRECTORY` set to a temporary folder, `GIT_OPTIONAL_LOCKS=0` and `gc.auto=0`. **B76:** the helper's git source does all of this on the host (§5.35); the changed files it uses to judge which pairs are related never leave the helper. Docket plans from the facts, records findings (events), then stamps `radar_last_run_at`, `radar_last_duration_ms` and `radar_off_reason` as bookkeeping. **B52:** a read the helper had no answer for, or didn't reach, is unknown and changes no finding or state; with no fresh facts at all the run changes nothing. A project has one run at a time (*Run radar now* joins it), the first pass starts 15 seconds after the listener is up, and a result for an item or project that changed during the run isn't applied. A missing main branch is "Radar off: no branch main"; a folder the helper can't read as a repository is "Radar off: the helper on this computer can't read that folder as a git repository". Saving the settings writes `project.updated`; changing the repository or turning the radar off clears its findings. `repo_path` must name a folder on the host: an absolute local path, or a folder in `DOCKET_PUSH_ROOT` when `DOCKET_PUSH_HOST_PATH` maps it; Docket doesn't need it mounted. `server/src` starts no child process (a guard test).
- **Context:** `get_context.shared` is section 4c (4d since B42 put the item's problems before it): placed after the current step and before the Workflow notes when the budget is applied, rendered after them. Other in-flight declarations are cut first, then overlapping ones (`truncated`); failing that, it's left out with a marker.
- **Needs you:** overlap and hold cards count as for you (the tab title and sidebar counts) but raise no desktop notification (US2: only hand-offs and questions do). Radar findings are Problems rows of the new kind `radar_conflict`, ranked first (unattended branches keep moving toward the conflict). Work items gain optional `shared_flags` for the cards' "overlap" and "conflict ahead" markers.
- **Settings:** the registry and radar card are a page, `/settings/projects/<key>/shared-parts`, linked from each project row.

**B40: the radar sees in-flight branches.** Gameflow pilot feedback: items already In progress when decision 36 shipped had no recorded branch, so the radar couldn't see them until their next `claim_lead` or `submit_packet`. B40 stays within decision 36's design; these points were settled in the build and are listed in the PR:
- **Reporting a branch any time:** `declare_shared_changes` takes an optional `branch` (MCP_SPEC §5.15), so agents can report it while backfilling a declaration. The owner sets or clears it in the item's Shared changes section (`PUT /api/items/:id/shared/branch` `{branch | null}`, undoable). Both write `items.branch`, `branch_by` and `branch_at` without moving the item's version, and record the event `branch.reported`.
- **Which reported branch:** the newest of the item's own report (or clear), its latest packet's, its lead run's and its latest claim's. A clear counts as a report of no branch, so the radar then looks for one. (B39 read the packet's, then the run's, then the claim's, regardless of age.)
- **Discovery:** for an in-flight item with no reported branch, each pass lists the local branches (`git for-each-ref refs/heads` and `git worktree list --porcelain`; B76: on the host, where the one match is also read in the same pass, and the owner's *Not an active branch* names are skipped). It looks for a branch whose name holds the item's key or its Jira key as a whole token, in any case and with or without the hyphen: `gf-239`, `GF-239`, `gf239` and `gameflow-239` match, `gf-2390` doesn't. The rules are unchanged: local refs only, no fetch, a temporary object directory, and nothing written to the repository.
  - **One match** is used. The item shows "Branch found by the radar: <name>".
  - **Several matches:** the radar uses none. The item shows "Several branches match; report the branch", with their names.
  - **Precedence:** a reported branch always wins over a discovered one. Reporting a branch keeps what the radar found, so clearing the report falls back to it.
  - **Recording:** the run stores what it found on the item (`items.radar_branch`, `items.radar_branch_matches`). It records the event `branch.discovered` only when that changes, so a run that finds nothing new writes nothing.
- **Source:** findings carry `source_a` and `source_b`, either `reported` or `discovered` (`source_b` is null for the main branch, and a finding from before B40 reads as `reported`). The `radar.found` data carries the item's `source`. For a discovered branch, its summary adds "(branch found by the radar: <name>)". Migration `0011_radar_branches` adds the columns, without rebuilding any table.

**B41: several branches per item.** Gameflow pilot feedback after B40: some in-flight epics (GF-217, GF-235, GF-302) span several open PR branches, and B40 recorded one branch per item, so the radar watched only one of them. B41 stays within decision 36's design; these points were settled in the build and are listed in the PR:
- **A set of reported branches:** `items.branches` (JSON `[{name, by, at}]`, oldest first, up to 10; migration `0012_item_branches`, one nullable column, no index: the radar reads it by item id). A JSON column was simpler than a table: the set is small, always read whole, and the owner's undo restores it with one update.
- **Replace and clear:** `declare_shared_changes` takes `branches: string[]` (≤ 10) or `branch` (a list of one), not both; either replaces the set, and `[]` clears it (MCP_SPEC §5.15). A branch already in the set keeps who reported it first. The same set again records nothing.
- **Adding one:** `claim_lead` (its `branch`, else `workspace.branch`), `submit_packet` and `set_status` to `done` add their `branch` to the set as reported by the caller, without an event of their own (the call's event carries the branch). A branch already there stays as it is; a name git wouldn't take is left out; past 10, the oldest makes room. A heartbeat's workspace patch doesn't add one.
- **The owner:** the item's Shared changes section lists the reported branches with who reported them, *Remove* on each and one *Add branch* (`POST /api/items/:id/shared/branches` `{op: add|remove, branch}`, undoable; adding an 11th is `validation`). Removing the last lets the radar look again. Event `branch.reported` (data `op`, `branches`, `previous`).
- **The radar:** it trial-merges every reported branch of every in-flight item with the main branch, and pairs of branches of different items that share a declared part or a changed file. Two branches of the same item are not a cross-item conflict: the radar doesn't check or flag them (the agent working the epic merges them). Each branch pair is checked once, even when two items report the same branch. Discovery (B40) still runs only for an item with no reported branch.
- **Naming the branches:** `radar.found` and `radar.cleared` summaries end with "· <own> vs <other>" ("Heading for a conflict with GF-235: 1 file · gf-217-api vs gf-235-b"; a discovered branch adds "(found by the radar)"), the Problems reason ends "(<branch_a> vs <branch_b>)", the item's section shows both, and `get_context.shared.radar` gains `own_branch` ("conflict ahead with GF-217 (gf-235-b vs gf-217-api)").
- **Migration:** each item's B40 reported branch (the newest of its own report or clear, its latest packet's, its lead run's and its latest claim's, the item's own winning a tie) becomes a one-branch set; a newest clear leaves it empty. Read-only as before: the fixture test hashes `.git` around each run.

**B42: one root cause, one problem** (owner decision 37; Gameflow pilot feedback: 13 radar Problems, most of them knock-on pairs from 4 stale epic branches). These points were settled in the build and are listed in the PR:
- **Out of date with main:** a branch that conflicts with the main branch is one finding, "GF-228's branch eps5000/redesign-438-shell is out of date with main: 53 files conflict" (§5.22 explains it).
- **Pairs explained by main are left out:** the run first trial-merges every branch with main, then each related pair. A pair keeps only the files that conflict beyond what either branch's conflict with main explains; when none is left, it isn't a finding (`RadarPlan.suppressed`), and an open finding for it clears. Fixing the out-of-date branch (a rebase) lets the next run check the pair again. Granularity is the file, as `merge-tree --name-only` reports it.
- **Clearing at once:** when an item's reported branches change (`declare_shared_changes`, the owner's add or remove, *Not an active branch*, or the oldest making room past 10), its open findings for a branch the radar no longer checks clear in the same write (`radar.cleared`), not at the next run. For the owner's change the clearing is part of the undo.
- **The radar's note:** a run that opens new findings posts one owner note per item involved, "Docket's conflict radar: <what> <fix>", joining several with " Also: " (event `owner_note.added`, data `from: radar`). A run with nothing new posts nothing.
- **Agent problems:** radar findings are agent problems (§5.22): Problems lists them only with no lead or after the grace period; until then Needs you's `agent_problems`.
- **The Gameflow-like fixture** (`makeStaleRepo`: 4 stale epic branches, 2 current ones) gave 15 findings before (4 with main and 11 pairs) and 6 now: the 4 "out of date with main" and the 2 pairs with a file beyond main (`b42-problems.test.ts`).

**B46: overlaps reach the owner only when they need the owner** (owner decision 39, amending decision 36; Gameflow pilot: 7 overlap questions, all same-file, 6 marked compatible). Rules above that send every overlap to the owner now apply only under *Ask on every overlap*.

For any overlap, Docket asks in order: **(1)** can they safely run at the same time? Then they do. **(2)** If not, or if it's unclear, would running them in order solve it? Then Docket sequences them, and the waiting agent takes other work. **(3)** Neither works, or it changes an approved design? Then it reaches the owner, with the evidence and a recommendation.

**Two independent checks; neither substitutes for the other.** *Text:* do the actual lines collide? Only a git trial merge of real commits can answer (the radar). "Add-only" doesn't prevent a merge conflict: two branches inserting at the same line conflict. *Meaning:* do the changes collide even if git merges them cleanly? Declarations and agents answer that (`domain/overlap-policy.ts`). A clean trial merge never overrides a semantic sequence.

- **Precise declarations.** A change may name a member: `model:Token.expiresAt`, `table:decks.archived_at`. An endpoint key already names one endpoint. A bare part means "could touch anything in it", so existing declarations keep working. `item_shared_changes` gains `member`, `design_impact` (`none`, or `changes_approved_design` with a required `design_note`) and `disputed`. `part_key` stays the key as declared; the registered part is `part_key` without `.member`. A registered key that holds a dot stays a bare part, and the longest registered prefix wins.
- **Classification** runs at the claim, when a declaration changes and at hand-off:

| Outcome | When | What happens |
|---|---|---|
| **Run in parallel** | A file-only overlap, or add-only changes to **different members** | The claim succeeds. State `compatible`, `decided_by: docket` |
| **Sequence** | The same member; a change or removal touching a part the other uses; a bare part overlapping a semantic part; anything unclear (an `other:` part) | A `merged` blocker, first claimed goes first; the claim returns `seam_conflict`. State `sequenced`, `decided_by: docket` |
| **Owner** | Sequencing would create a blocker cycle; `disputed`; the setting asks; or a sequence still unresolved after `DOCKET_OVERLAP_GRACE_HOURS` (24) | A Needs you card with the evidence and a recommendation. **Unclear never goes to the owner by itself** |

- **Reclassifying:** a changed declaration classifies each of the item's pairs again, without revoking a claim. A pair that stops colliding loses the blocker Docket added, and one that stops sharing a part resolves. A pair **the owner decided is never reclassified**. An item already in progress that becomes the later half of a sequence gets one note ("Docket: …").
- **A canceled first item** never merges, so the blockers Docket added from it are removed with it (`link.removed`, recorded as Docket), and the waiting item can start. A blocker the owner or an agent added stays.
- **Line conflicts (the radar):** a real text conflict between two in-flight branches **stops neither agent**. Docket picks a merge order (`radar_findings.merge_first`: the branch already merged, else the earlier claim, then the item ID) and tells both leads through `get_context` and one note, naming the files. The later one rebases. If that can't be done mechanically, or changes the meaning of the other work, the agent uses `propose_resolution`, which reaches the owner. The finding remains an agent problem (§5.22). The radar also runs soon after a branch or commit is reported (`branch.reported`, `commit.reported`, `claim.granted`, `packet.submitted`; debounced 10 s, at most once a minute per project), read-only as before. It sees **committed local branches only**, and a clean trial merge means git can combine them, not that they work together; the UI and Help say both.
- **Undeclared shared files at hand-off** get the same three questions. A safe part joins the declaration, attributed to Docket (`declared_by: docket`, a `shared.declared` event), and doesn't hold. A part that must be sequenced joins it too, with the blocker. One that needs the owner holds as before, and only that part is listed.
- **Settings → Overlap handling** (owner only, no MCP write): a global default in `settings.overlap_handling` and an optional override in `projects.overlap_handling`. *Agents resolve* (default): the owner sees only level 3. *Ask on shared data*: also tables, models and endpoints. *Ask on every overlap*: decision 36's behaviour, including every undeclared part. `GET`/`PUT /api/settings/overlap-handling`.
- **Attribution and audit:** automatic outcomes are recorded as **Docket** (`decided_by: docket`; events with `actor_kind: system` and `data.decided_by: docket`), never as the owner, on both tickets, with reason and evidence (`part_overlaps.outcome`, `reason`, `evidence`). The owner can overrule from the ticket (`POST /api/overlaps/:id/overrule` `{decision: parallel|order}`), with undo; the pair is then the owner's. When an outcome is written inside an owner's own undoable change, Undo reverses it too. Needs you shows one quiet line, "Docket handled N overlaps today" (UTC), which opens them.
- **A change to an approved design always needs the owner** (decision 39). An item that declares `design_impact: changes_approved_design` gets a review, with or without an overlap and in every Overlap handling mode. It is separate from the overlap classification, which neither raises nor clears it:
  - **The owner sees** one Needs you card and a ticket banner: the item, each part with its change, and the note saying which design, decision or acceptance criterion it alters. *Approve the design change*, or *Send back* with a required note (`POST /api/design-reviews/:id/decide` `{expected_version, decision: approve|send_back, note?}`). Both are undoable and recorded as the owner (`design_review.decided`), and each reaches the agent as an owner note and in `get_context`. `expected_version` means the owner approves what they read.
  - **Until it's approved, that item is paused and nothing else is.** `claim_lead` and a start are refused with `design_review`. If the item is already claimed it keeps its claim: closing it as done is refused, the owner can't decide its packet until they decide the design change, and `submit_packet` creates a held packet (`held_design`) whose review gate stays closed. `ready_to_start` and `resumable` leave the item out. The agent is told to pause this item and take other work. Another item that overlaps it is classified on its parts as usual, so it isn't stopped by the review.
  - **An approval covers what the owner read:** each part, its change and its design note. It doesn't ask again unless one of those materially changes (case and spacing in the note don't count). Dropping an approved entry asks nothing.
  - **Only the owner clears it.** No tool decides a review. In local trust an agent's shell can reach the owner API (decision 32), so a request recorded as `via: script` can neither decide a review nor withdraw one through a declaration edit (`forbidden`). This stops a plain script; only protected mode also keeps out a local process that imitates the browser. An agent can't clear an open one, even by taking the flag out of its declaration. After *Send back* (which also withdraws a held packet and returns the item to In progress), the same declaration stays sent back; the agent may rework the item so it no longer changes the design, or declare a materially different change, which opens a new review. The owner's own declaration edit can withdraw a review, and canceling the item withdraws it.
  - An undeclared part at hand-off that another item's unapproved design change covers holds for the owner.
- **Unchanged in every mode:** single-writer leases, Mergify requiring `build` and `e2e`, owner-recorded decisions, and any overlap the owner already decided.
- **Migration** `0015_overlap_autonomy` is additive (no table rebuild). Decided overlaps stay decided, and existing projects follow the default. At startup, open questions from before it get the new rule once (`classifyLegacyOverlaps`).

### 5.22 Problems that say what to do (decision 37)

**Every problem says three things,** in plain words, as `explanation` on its Problems row (B42, optional and additive): `what` (what's wrong), `fix` (what fixes it) and `who` (`agent` or `owner`) with `who_text` ("An agent (the lead of GF-228)", "An agent (GF-228 has no lead yet)", "You (a decision)", "You, or your coordinator (agents can’t restart themselves)"). `domain/problems.ts` writes every kind's text once; the Problems rows, the item's banner, `get_context.problems` and the radar's note use it. Overlap and undeclared-hold cards carry the same `explanation`. Every row also gets a stable `id` (`rdf_…` for a radar finding, else `<kind>:<run, link or item>`).

**Who acts:**
- **Agent problems** are the radar's findings (a branch out of date with main, or two items' branches that conflict). They go first to the leads of the items involved: in `get_context.problems`, and as one owner note per item per radar run with new findings ("Docket's conflict radar: <what> <fix> Also: …"), which `get_item` delivers.
- They reach the owner's **Problems** only when no item involved has a lead (an open lead run whose lease hasn't run out): "Nobody is working on GF-228"; or when the finding is still open `DOCKET_AGENT_PROBLEM_GRACE_HOURS` (default 24) after the radar first found it (`radar_findings.created_at`): "Not fixed by an agent for a day" (`reached_you`). Until then Needs you lists them in `agent_problems` ("Agents are handling N problems", which opens them), not in `problems` or the sidebar count.
- **Decision 41 (B49): `parked_too_long` and `unpushed_work` are routed to agents first,** the same way. They go to the item's live lead (unpushed work), else the run's coordinator (`runs.orchestrator`), in `get_context.problems` and `get_digest`, and Needs you lists them under "Agents are handling N". They reach the owner at once when neither exists ("No coordinator or lead is on GF-280"), when a parked run waits on a person, or when the item is canceled or deferred (only the owner can say what happens to that work); otherwise after the same grace period ("Not handled by an agent for a day"). A canceled item's row says so ("GF-336 was canceled by your decision. Its worktree still has 6 uncommitted files.") and never says to push. "Your decision" means the owner canceled it, or an active owner decision is scoped to it or names it.
- **The badge (decision 41).** `needsYouCount` (shared) counts every card plus `problems`: what the owner can act on. The sidebar badge, the tab title and the page's own count all read it from the same `GET /api/needs-you` response for the current project, so they can't disagree. Before B49 the badge was `counts.for_you`: every project's cards and no Problems, while the page showed one project's cards and its Problems. `counts.for_you` keeps its meaning (cards, all projects), and `counts.for_you + counts.problems` equals the all-projects count.
- **Owner problems** (every other kind) and **owner decisions** (overlaps, undeclared holds) show at once, as before.

**Actions:**
- *Remind the agent* (agent problems) posts "Reminder from Docket's Problems: <what> <fix>" to the item as an owner note (the existing `POST /api/items/:id/notes`; undoable).
- *Open the item*, and every Problems *Open*, goes to `/items/:id?problem=<id>`: the banner, focused on that problem.
- *Not an active branch* (a radar finding, on each side whose branch the item reported) removes that branch from the item's reported branches (`POST /api/items/:id/shared/branches` `{op: remove, not_active: true}`; undoable). The finding clears at once (§5.21 B42), and Undo brings back the branch and the finding. **B45:** the radar won't adopt that branch again by name until Undo or a new report of it (`items.branches` keeps it, marked `removed`), so the next run can't reopen the problem or block the Undo. The Shared changes section's plain *Remove* doesn't do this: the radar may find the branch again.
- *Acknowledge* (every problem not already acknowledged): `POST /api/problems/acknowledge` `{problem_id}` (undoable) stores `problem_acks` (who, when, the kind, the branches and the facts: a radar finding's files, otherwise the items, links and resources involved). The problem leaves Needs you (listed in `acknowledged`, "You acknowledged N") and stays on the banner with "Acknowledged by you <when>". It comes back when it needs a human step again: a proposed resolution arrives after the acknowledgement, or it materially changes (another kind, a branch or a fact the acknowledgement didn't cover). Fewer files keep it acknowledged. Any decision on its proposed resolution counts as acknowledging it. Event `problem.acknowledged`.
- The kind's own actions stay (*Inspect*, *Fix*, *Timeline*, *Mark released*, *Review*; on unpushed work, *Keep for later* and *Safe to discard*, in place of *Handled* and *Acknowledge*, decision 41), and every card and banner links to the Help page "Problems and what to do".

**The problem banner** (UI_SPEC §6.3): the item page shows each open problem of the item (`itemDetail.problems`: those about it, plus the radar findings and cycles it is part of), acknowledged or not, on every tab, until it's resolved, with a warning icon, the three lines, any proposed resolution and the same actions; open overlaps and holds on the item stack there too, with their decisions. Several stack, with a count.

**Proposed resolutions** (`resolutions` table; MCP_SPEC §5.16 `propose_resolution`): an agent proposes `split`, `rescope`, `reorder` or `other`, with `plan_md` and `reason`, for a problem (`problem`) or the item in general (`id`). A newer proposal for the same problem replaces an open one (`superseded`). It's a Needs you card (counted as for you, no desktop notification) and shows on the banner. The owner chooses (`POST /api/resolutions/:id/decide`, undoable): *Approve*, *Go a different way* (`note` required) or *Acknowledge* (fine, proceed). Each choice is posted to the item as an owner note (the item's lead and the proposer read it), shows in `get_context.resolutions`, and acknowledges the problem while it's open. A different way keeps the problem open and the agent may propose again; the new proposal brings the problem back to Needs you. Routine fixes (a rebase, removing an archival branch from tracking) need no proposal: the agent acts and the item's Activity records it (`branch.reported`, `radar.cleared`). Events `resolution.proposed`, `resolution.decided`.

**B42 resolutions** (settled in the build and listed in the PR):
- **Tables** (migration `0013_problem_handling`, additive): `problem_acks` (`problem_id`, project and item, `kind`, `branches` and `facts` JSON, `acked_by`; the newest per problem counts) and `resolutions` (item, `problem_id`, `problem_kind`, `kind`, `plan_md`, `reason`, `proposed_by`, `run_id`, `state` open|approved|different|acknowledged|superseded, `note`, `decided_by`, `decided_at`). Problem kinds are checked in code, so a new kind needs no table rebuild.
- **Routes** sit in the `steer` group. Needs you gains optional `agent_problems`, `acknowledged` and `resolutions`; Problems rows optional `id`, `explanation`, `reached_you`, `branches`, `acknowledged` and `resolution`; the item `problems` and `resolutions`. Overlap and hold rows gain `explanation`. The bootstrap counts: `problems` is the owner's rows only; `for_you` adds open proposals.
- **The banner's decision cards** are the Needs you overlap and hold cards with a warning icon, so a decision taken there is the same call.
- **Who leads** is an open lead run whose lease hasn't run out (a parked lead leads). A pair finding is the owner's at once only when neither item has a lead.

### 5.23 Status follows the work (decision 42)

- **Reaching Docket at launch.** The repo's connection files stay the default. Codex ignores `.codex/config.toml` until the folder is trusted, which is why some sessions had no tools. A per-launch command needs no trust and writes nothing: `codex -c "mcp_servers.docket.url='…'"` and `claude --mcp-config .mcp.json` (`LAUNCH_SNIPPETS`, shown on Agent files). Docket never edits a client's user-level config. The local HTTP API isn't offered as an agent fallback, because it acts with the owner's authority.
- **Coordinator updates (`update_run_status`).** Names the item, never a `run_id`, so it is never the run's own signal and renews no lease. Allowed for the run's recorded `orchestrator.name`, or a name in the project's `coordinators` (the owner sets these in Settings → Projects); others get `forbidden`. It sets the current action on an open or parked run, and the park reason or waiting-on, or resumes, on a parked run. Since decision 44 it can also park a run for a limited time (§5.25). Names are self-declared under local trust, so the event also records the calling client. Event `run.status_updated`, or `run.resumed` naming the coordinator. The run's own next note replaces the coordinator's line.
- **Activity detection** (`domain/run-activity.ts`). Every two minutes, and 5 seconds after startup, for each parked lead and each stale open lead:
  - commits newer than the baseline on the item's reported branches and the run's workspace branch (never the main branch), read by the helper on the host (B76: the git source's `commits`, SHAs and times only; no fetch, `GIT_OPTIONAL_LOCKS=0`, nothing written), never on a read. Without facts that reach back to the baseline, a raised flag stays as it is;
  - for a parked run, item events showing real work (notes, commits, artifacts, documents, plan, step and check changes, child runs, an answer, a packet), and `waiting_on` items that cleared since.
- **The flag** is stored in `runs.park_activity`, and one `run.activity` event marks when it is first raised, so a coordinator watching the change cursor sees it even when the change happened on another item. It never changes the run's state. It shows on the item page, in `get_digest` and in `get_context`, and doesn't add a Problem: the owner sees it only through decision 41's existing routing. A run whose every `waiting_on` item cleared is `resume_ready` as before; Docket doesn't resume it, because the worker may be gone.
- **It clears and doesn't flap.** The check never lowers a flag. It clears when the run resumes or parks again, when the run signals (for a silent run), or when a coordinator updates the status (renewing a time-limited park doesn't count, §5.25). Each of those moves the baseline, so what was already seen isn't raised again.
- **A silent run with new commits** reads "commits while silent… its session may not have Docket". That is the signal for a producer working without tools.
- **Producers.** `claim_lead { producer }` names the stable owner of the story. Under a producer:
  - `release_lead`, `finish_run` and a worker's lease expiry leave the item In progress, held for that producer (`producer_hold_until` on the ended run, `DOCKET_PRODUCER_GRACE` from then). It isn't `resumable` and doesn't move on the board;
  - only a claim naming the same producer can take it, and it is one active lead as always. The seam, design-review and lease checks are unchanged, and each worker's run keeps its own attribution;
  - `release_lead { release_story: true }` gives the story up, and a hold that runs out with no worker returns it to Ready (the sweep, every 15 seconds). The owner's *Release lead claim* and *Return to Ready* still work for tickets. On an In progress Epic the owner uses the separate handoff action above, which leaves it started and lets a different producer claim it. Any move out of In progress ends the hold (a database trigger, so no path can miss it).
  - Runs with no producer behave exactly as before.

### 5.24 The Overview metrics (decision 43)

Every number is defined once, in `domain/overview.ts`, and each drill-down list uses the same set, so a number and its list can't disagree. The routes are read-only and run a fixed number of queries over the scope (SC-013).

| Metric | Definition |
|---|---|
| Completed | Tickets whose `closed_at` is in `(from, to]` and that are still Done. `closed_at` is the latest entry into Done, and reopening clears it, so a reopened ticket drops out and one closed twice counts once. Epics, canceled tickets and imports (`closed_by = imported`: they arrived Done) are excluded. Archiving a Done ticket doesn't remove it. |
| Prior | The same count over the preceding window of equal length, `(prior_from, from]`. |
| Completed per day | 24h: 24 one-hour buckets. 7d and 30d: the server's calendar days (`TZ`), the first and last clipped to the window. The buckets always sum to Completed. Each also returns `tickets`: its newest `OVERVIEW_BUCKET_TICKETS` (6) by ID and title, from the same set (B56), so the response stays bounded. |
| Agents working | Open, non-archived tickets (not epics) whose active lead is current (shown live or reported, lease not expired), or held for their producer between workers (`producer_hold_until` still ahead, status In progress). One per story. Child runs never count. |
| Agents waiting | The same tickets whose lead is parked on a named dependency (items, the coordinator, a person or a date) and isn't ready to resume. A park naming nothing isn't waiting. |
| In flight | Open tickets (not epics, not archived) in In progress or Review. |
| Blocked | Open tickets with an uncleared blocker: the set Work's *Blocked* filter shows. |
| Workload | Open tickets per epic, each in exactly one bucket: Blocked if blocked, else its status. |
| Needs you | `needsYouCount` (decision 41), unchanged. Overview reads `GET /api/needs-you`, the query the badge reads. |

A stale lead or one waiting for the owner's answer is neither working nor waiting: the first is a Problem, the second is on Needs you. Token use and estimates are not reported.

**One count of agents.** `agentsNow` is the only source. `GET /api/needs-you` returns it as `agents_now {working, waiting}` for its scope, and the sidebar's Agents badge, the Overview card and the line on the Agents page all read that field from the same query. **The badge is `working` only**; waiting stories are on the card beside it, and the badge's tooltip says so. It follows the project switcher, and has no number at 0. Agents → Active now still lists raw runs (a lead and each child run), labelled "n runs". `bootstrap.counts.runs` and `agent_counts` remain raw run-state counts, and no badge reads them. The card is labelled **Tickets with agents** (B56) because it counts tickets, not sessions: coordinators, producers, reviewers and helpers don't each hold a ticket, so Orca can show more. No session count is estimated.

**Who an at-risk worktree waits on (B56).** `GET /api/workspaces` adds `at_risk_owner` (null unless `at_risk`), derived with no new state, in this order: `you` when its `unpushed_work` or `orphaned_resources` Problem is on Needs you (decision 41's routing); `kept` after *Keep for later*, with nothing newer reported; `acknowledged` when the owner acknowledged that Problem; `agents` when that Problem is with agents, or the ticket has a live lead, or a coordinator is named while it's Ready, In progress or Review; otherwise `unknown`. `needsYouCount` doesn't read it.

### 5.25 Time-limited coordinator parking (decision 44)

- **The call.** `update_run_status { id, coordinator, park_minutes, park_reason, waiting_on }` parks the item's active lead. No new tool: there are still 51. The authority is §5.23's, and the call is never the run's signal: it moves neither `last_signal_at` nor anything else the run owns.
- **Limits** (`COORDINATOR_PARK` in `shared/src/mcp/limits.ts`): `park_minutes` is 1–240, and the deadline must be at most 1,440 minutes after the run's `last_signal_at`. Over either is `validation`, naming how many minutes are left, and nothing changes. Nothing is clamped. Because the total counts from the run's own last signal, renewing, ending early and parking again can't reset it.
- **A new park** needs `park_reason` and `waiting_on`. It applies to an `open` or `needs_input` lead with a lease still running. A run that parked itself is refused: its park has no limit and stays its own.
- **Renewal** is the same call on a run under a coordinator's park. It moves `until`, keeps `parked_at`, and keeps the reason and waiting-on unless new ones are passed. **It leaves `park_activity` unchanged, baseline and any raised flag, even when it changes the reason or waiting-on,** so renewing can't hide drift: activity from before a renewal is still detected after it. Only a new park sets a fresh baseline. Event `run.status_updated` with `renewed: true`.
- **Ending early** is `resume: true`. The run goes back on the restart-grace lease, as at expiry, so ending a park can't stretch a dead run's claim. A coordinator resuming a run's own park still gives the full lease, as in decision 42.
- **Stored** as `runs.coordinator_park` (`by`, `client`, `at`, `until`, then `ended_at`). Event `run.parked` carries `parked_by` and `until`.
- **Expiry.** Every sweep, and at boot before open runs are kept, a park past `until` returns to `open` (`needs_input` if its question is still open) with `lease_expires_at = now + DOCKET_RESTART_GRACE_MINUTES`, and one `run.park_expired` event. It runs before the lease sweep in the same transaction, so that sweep can't end the run, and a run no longer parked is never processed twice. The claim is never released here: a run that stays silent ends by the normal `lease_expired` path, with its producer hold if it has one. A coordinator's call that arrives after the deadline but before the sweep ends the park first.
- **After expiry** `ended_at` stays until the run signals, parks or is parked again, so the item, the digest and context can say the park ran out. A silent run shows as `stale` by its old signal, but within its short lease that Problem belongs to the coordinator (`who: agent`, as for a restart in §5.22), so it stays off Needs you. Once the lease ends, the normal routing applies.
- **The run's own word wins.** Its `park_run` clears the limit and counts as its signal. Any mutating call with its `run_id` resumes it on the full lease. A read while parked changes nothing. A call after expiry is an ordinary signal on an open run.
- **Part leases are not hidden.** A part lease has its own `expires_at`, and a park neither renews nor suspends it. If a part lease runs out during a park it comes free on time, so another item can take it and the digest stops listing it. Getting it back takes a new `take_lease`, which is a write and resumes the run. Overlaps, holds and producer holds treat the run as any parked lead: it still leads its item.
- **Activity flags and `resume_ready`** work as for any park. A new park sets the activity baseline, and a renewal keeps it. A flag raised during the park survives expiry so the coordinator still sees it, and `run.park_expired` records `resume_ready`.
- **Shown** as "Parked by X until T" on the item's agent bar, in `get_item` and `get_digest` run rows, and as a `coordinator_park` row in `get_context`, all within their token budgets. The digest clips the name to 20 characters and sorts a park that just ran out ahead of other runs.

### 5.26 A parked story's wait (decision 45)

**B86 orchestration liveness.** `waiting_on.wake` may name `{ actor, event, due_at, source_item? }` for an external coordinator relay. Item waits clear only when **every** listed item clears; `until` is a separate time condition. A coordinator-only wait has no automatic Docket wake, even when the named source item changes. A missing, overdue, or cyclic wake is one `wait_missing_wake` Problem in Needs you and the digest, with the next actor. A cycle follows parked item waits and `wake.source_item` up to the existing chain depth. Revising the wait or resuming clears it. Docket does not infer an Orca event from item status.

`update_run_status.dispatch_observation` records a coordinator's bounded external Orca finding against the exact claimed lead run and recorded dispatch: `live`, `failed`, `exited`, `supervisor_unavailable`, `supervisor_disabled`, or `supervisor_missing_target`. Only a verified `live` report may rebind the dispatch as a handoff. A failed or unavailable observation on a parked claim produces one distinct `dispatch_custody` Problem until a live report or the claim's end. The mutation does not signal, resume, release, redispatch, start a supervisor, change a project pause, or act on a host. Docket's container cannot inspect local Orca; the coordinator or a scoped watchdog must inspect Orca and supply the observation. An absent report means **unknown**, never live or dead. Migration `0033_b86_dispatch_observation` adds the nullable run field; existing runs remain unknown until reported.

- **The wait card** (`WaitCard`, `server/src/domain/wait.ts`) is derived on read for a parked lead. No git, and nothing is written.
  - **Waiting for:** each named blocker with status and `clears_when`, uncleared first (three listed, then a count), plus a person, the coordinator or a date.
  - **Waited:** the earliest time this run first named what it still waits on, from its `run.parked` and `run.status_updated` events. Later parks don't move it.
  - **Next action owner:** the live lead of the item that can move, else the run's recorded orchestrator, else the project's first registered coordinator, else the owner, with one short step.
  - **Chain:** follows uncleared blockers, and a parked lead's own `waiting_on.items`, up to `WAIT_FLAGS.chain_depth` (6). A loop ends the walk, and the existing `cycle` Problem owns the fix.
  - **Resumes when:** one sentence, with the same `run_id`, label, client and recorded dispatch.
  - **Scope hint:** when an uncleared named blocker's `links.created_at` is after this run's `created_at`, the card says it was added after work started: confirm it holds the whole story, and if only part is held, split that part out and let the rest proceed. It is one line of advice, with no new link type, flag, event or gate.
- **Delivered** in the `park_run` result, on `get_digest` parked rows (short form), in `get_context` (`wait` on the parked item, `waiting_runs` on the blocker, at most 5 with a total), and on the item page. In `get_context` it travels with the unresolved blockers, so it is never cut, and a wait flag's Problem row is left out there because the card already says it.
- **`wait_no_next_step`** is raised per uncleared blocker when the item that can move has no live lead, no open question, packet, proposed resolution, pending Workflow or agent-file proposal from a run on that item, design review, held hand-off or overlap question, and no **real activity** for `WAIT_FLAGS.grace_minutes` (15). Real activity is the item's activity events, plus create, update, status, claim, question, proposal and design-review events. Docket's own wait events don't count. The step is "dispatch it" for Ready or In progress with no lead, and "shape it or assign it" for Inbox or Planning.
- **`wait_owner_unasked`** is raised when the park reason or a direct uncleared blocker's description or outcome says an owner decision is pending (`saysOwnerDecisionPending`, one sentence at a time). A bare wait on a person never raises it (decision 48): the card says "Waiting on a person". It allows one short word between "owner" and the decision ("owner scope decision"), and reads "remain" or "remains" with an owner decision plus *wait* or *hold* as pending. Text citing `dec_…`, a numbered decision, a recorded decision or a choice already made doesn't count, nor does "code owner". It needs the same 15 quiet minutes, and no owner action on that item. A question or proposal raised or decided since the wait began, or an item-scoped decision recorded since then, means it was asked, so answering or approving doesn't re-raise it.
- **Held by a recorded decision (decision 48; `decision-hold.ts`).** Derived on read from the park reason; `waiting_on` is untouched. A reason citing an active `dec_…` that applies to the item at any scope (item, epic, label or project) never raises `wait_owner_unasked` on the run's own wait, whenever the decision was made.
  - **Owner authority** also fills `WaitCard.held_by` (`{ decision_id, title }`, else null). The card and item page say "Held by your decision: <title>" with a link, and the next step is "Resumes when the owner lifts it". MCP text says "held by the owner's decision", because its reader is an agent. The run raises no wait flag and no `parked_too_long`, and `resume_ready` stays false, so nobody is told to resume it. Flags already raised clear on the next check with one `run.wait_cleared` each.
  - **Agent authority** gets none of that: `held_by` is null, and `parked_too_long`, `wait_no_next_step` and a blocker's pending-decision flag still raise.
  - **Lifting.** When the owner withdraws or supersedes a cited decision, parked, no-next-step and unattended-resume aging all count from that event, so lifting a pause raises nothing at once.
- **The check** runs on every tick of the two-minute job, before its git work and even while git is still busy. Stored in `runs.wait_flags` (migration `0021`). Each raise is one `run.wait_flagged` and each clear one `run.wait_cleared`. A run out of its park keeps its flags for `WAIT_FLAGS.repark_minutes` (15), so a short resume and re-park neither clears nor re-raises them. A check with nothing new writes nothing.
- **Routing** reuses decision 41's: the flag is a Problem (`wait_no_next_step:<run>:<item>`) for the run's coordinator. With none, it reaches Needs you at once ("No coordinator or lead is on GF-243"). Left for `DOCKET_AGENT_PROBLEM_GRACE_HOURS`, it reaches the owner saying so.
- **`run.resume_ready`** is one event per clearing, keyed on the items and when the last one cleared, with `run_id`, `label`, `client`, `orchestrator`, `dispatch_id` and `instruction`. **Docket can't push into a session:** the coordinator relays it, and the text says so. `resume_unattended` stays the 30-minute fallback.

**DKT-38 Docket-only due-wake continuation.** A named coordinator wake becoming due need not create `run.resume_ready`; `wait_missing_wake` is a warning, and its recorded Orca Dispatch may already be completed with capability revoked. The host relay therefore has a separate, opt-in exact DKT Epic producer mapping. It reads Docket and Orca at a one-minute cadence, verifies the parked lead, project/owner hold, completed original Dispatch, parent Orca Run and exact existing worktree, and refuses unknown or active-worker custody. A daemon has no Orca `worker-start` capability in another Run: the relay persists an intent and sends an idempotent action request to that Run's bound coordinator, which must perform its own fresh gates and start at most one follow-up under its own authority. A new coordinator-created same-Run Dispatch recorded on the exact Docket run is the delivery receipt; a subsequent Docket transition or revised park is the acknowledgement. Three bounded request attempts and five-minute no-handoff or no-ack deadlines lead to a bounded escalation visible in relay status. A notification alone never counts as delivery. This path does not resume/release claims, change Gameflow automations, act on the host, or infer owner approval. `tools/docket-relay/README.md` is the operator contract. The existing owner-change relay remains coordinator-pointer-only.
- **Advisory.** Nothing here blocks a claim, a status change, a queue or a delivery, and `satisfied_when` is unchanged.

### 5.27 The answer relay (decision 46)

`tools/docket-relay` is a dependency-free Node process on the host. It isn't in the image, and **the server doesn't change**: it uses two existing reads, so it can go live without a Docket restart.

- **Reads.** `GET /agent/changes/wait` with no `types` filter, because the route refuses a type this build doesn't know and `run.resume_ready` arrives with B54. `GET /api/items/:id` for the runs and each event's `actor_kind`. Local trust serves it without a session, and only MCP `get_item` records a delivery, so this read leaves `read_by_agent_at` and the run alone. In protected mode the relay has no owner session and records `needs_local_trust`.
- **What counts.** Owner-actor events of the kinds in decision 46, matched by type and the fixed start of the summary. A summary can quote the owner, so it is never copied, stored or logged. Priority-only edits, `link.updated`, a withdrawn design review, housekeeping and all agent or system events are ignored, except `run.resume_ready` from Docket. An undo of a counted event is reported as `undo`. An event whose item activity shows another `actor_kind` is dropped.
- **Limit.** An agent using the owner API is recorded as the owner, so the message says "updated from the owner side".
- **Batching,** per ticket: 60 seconds of quiet, at most 2 minutes after the first change. `question.answered` and `run.resume_ready` go at once with whatever is waiting.
- **Target (B55b): the dispatch's Run only.** The only recipient is the Run `orca orchestration worker-show` reports for the live lead's recorded dispatch. Anything else is recorded as undelivered (`no_target`), so a run with no dispatch ID gets no message until a later session-address batch. The relay never sends to a `dispatch:` address, because Orca can reopen a one-shot worker that finished between a check and the send, and it never uses a stored Run ID or session address. If Orca can't answer, the batch waits. `orchestrator.name` and Docket's `session_id` are never addresses. `orca.send` is the one place that builds `--to`, and it refuses anything but a `run:` address before Orca runs. `test-send` takes `run:` only and goes to whatever Run the operator names.
- **Message.** Always the coordinator wording. It names the ticket, the kinds of change and, as information only, the implementer's Docket run and dispatch. It says the notice carries no owner authority, tells the coordinator to decide whether and when to relay it under its own gates, and tells it not to call `get_item` on the implementer's behalf, which would use up the one-time delivery.
- **Sending.** `orca.exe orchestration send --to … --from docket-relay --type status --subject … --body … --retry-request <uuid> --json`, with an argument array and no shell, and without the `ORCA_*` session variables of whoever started it. `orca.cmd` refuses `send`, so it is never used. The UUID is derived from the batch and recipient only. Only the keys of the events in flight are saved before a send. After a hard kill the relay re-reads the lead, re-resolves the coordinator and rebuilds the fixed body. Orca replays an identical repeat and refuses changed text under a used UUID with `request_mismatch`, which the relay counts as already sent. If the coordinator changed, the new one is told.
- **Reliability.** State is written atomically to `%LOCALAPPDATA%\docket-relay`, with what is owed saved in the same write that moves the cursor. The first run starts at the end of the feed, with no replay. After a stop under 24 hours it catches up once, one message per ticket, within the rate limit. Three tries per send. If Orca is unavailable, the batch is held with backoff. Six messages per address per 10 minutes. One instance per state folder, held by a named pipe (a socket on POSIX) that the OS frees on a crash.
- **`hold_reconcile` (B55b).** No event is dropped for its age. The relay enters the hold when its last feed read is **24 hours or more** old (`stale`, also when the host slept or Docket was down that long), a batch has been held that long (`batch_past_window`), the state can't be parsed (`state_unreadable`, the file is kept as `state.json.corrupt-<ms>`), a state invariant fails, such as the anchor differing from the cursor, a seen key ahead of it, a batch under the wrong ticket, an unknown kind or an event past the cursor, or its activity time can't be believed (`state_untrusted`), the cursor is past the end of the feed (`cursor_ahead`), or the row at the cursor has changed (`feed_reset`). Entering the hold is atomic with sending: once it is pending no new send starts, a send in flight finishes or fails and its result is saved, and only then is the hold written. After that nothing settles or moves the cursor. In the hold `start` exits with code 3. `status` reports the reason and how many events wait on how many tickets, with their time range and no content. Nothing leaves the hold automatically.
- **Leaving the hold.** `reconcile --deliver` queues the backlog per ticket, and the next `start` sends it within the rate limit. It is refused when the position can't be proved (`state_unreadable`, `cursor_ahead`, `feed_reset`, or a failed invariant). `reconcile --skip-to-end --reason <text>` moves to the end of the feed. It first appends the reason, cursors, counts, time range and every skipped ticket with its kinds, uncapped and with no content, to `reconcile-audit.jsonl`, and doesn't proceed if that write fails. `state.json` and `relay.log` keep a summary with the audit ID. Both need the relay stopped, and a failed read changes nothing.
- **Process.** The per-user task runs `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -File launch.ps1` in the interactive session with no elevation, and the launcher returns Node's exit code, so Task Scheduler sees it. `docket-relay stop` asks the instance over its single-instance pipe, with a token from the state folder, to stop new work, finish or abort its send, save and exit. `manage.ps1` has Install, Stop, Disable, Verify and Remove. **It never kills a process.** It identifies the relay only by the PID recorded in `instance.json`, with that process's start time and exact executable and script path, and any other process is neither touched nor counted. If the relay doesn't exit in time, Stop reports failure and changes nothing else. Once the PID is gone it waits out the 20-second Orca call timeout. A failed proof exits 1. Remove deletes only known file names and then the empty folders, never recursively, and stops at any link or unexpected entry, leaving it in place.
- **Accepted limits.** `test-send` goes to whatever Run the operator names. Delivery is at-least-once, coalesced where possible: a rare crash or reconcile can repeat a pointer, which only says "go look" and carries no authority. Forged state files are outside the threat model, because the folder is private to this user.
- **Proved only on the real host.** Run ownership, real Orca dedupe of `--retry-request`, Task Scheduler's exit codes and restarts, a graceful stop of the real task, an orphaned `orca.exe` after a hard kill, and the hidden window are required post-install checks in the README.
- **Visibility.** `docket-relay status [--json]` and a capped `relay.log`, with ids, kinds and error codes only, plus the operator's skip reason. Install steps are in `tools/docket-relay/README.md`.
- **Why it changed.** The coordinator-only routing and the hold were required by the shared host coordinator, and the owner accepted them on 2026-11-23 (T26, decision 46 items 5 and 7, spec FR-221 and FR-222).

### 5.28 Questions the owner can read (decision 47)

The owner is not the implementer, so a question must make sense to someone who has not seen the work.

- **Contract.** `ask_owner` requires `question`, `context`, `why_it_matters`, 2 to 4 `options` (`label`, `description`, `consequences`, exactly one `recommended`) and `recommendation_reason`, with optional `details`. Limits and the error wording are in MCP_SPEC §3 and §5.7. An old single-text call gets a `validation` error that teaches the new shape.
- **Plain-language guard.** `findInternalRef` (`shared/src/mcp/question-form.ts`) refuses Docket and tool IDs, commit hashes, code paths and links everywhere but `details`. It is narrow and deterministic, never judges reading level, and allows ticket keys.
- **Storage.** Migration 0022 adds `questions.form` (the contract as JSON) and `questions.answer_choice` (the picked option as JSON). `text` stays the plain question, so every existing reader keeps working. A question with no `form` renders and answers as before.
- **Answer.** `POST /api/items/:id/answer` takes `text`, or `option` (a label of this question) with an optional `note`. A picked option is stored as a choice and as readable `answer` text (`Chose: <label>…`), so text-only clients see it. Undo, delivery once and `read_by_agent_at` are unchanged.
- **What an agent reads.** `get_item` and `get_context` add `choice` when the owner picked an option. The form itself goes only to the web UI (`for_you_now[].form`, `question_form`), so it costs agents no tokens on reads.

### 5.29 Flow trends and the daily brief (decision 48; B59)

Read-only and advisory: nothing here adds a gate, blocks a claim, queue or delivery, or changes `needsYouCount`. No MCP tool changes. Flow metrics are defined once in `domain/flow.ts`, and the brief in `domain/brief.ts`.

**Flow trends** are the `flow` field of `GET /api/overview`, over the same window and buckets as Completed.

| Metric | Definition |
|---|---|
| Finished | The Completed set (§5.24). |
| Merged | Distinct PRs with a `pr` artifact in state `merged` (any case), each at the time Docket **first** recorded it. A PR is its URL, ignoring case and a trailing slash, or the ticket and label when it has no URL, so one PR linked to two tickets counts once. Without the GitHub connection this is the time it was recorded, not the time it merged, and it can be low. With it, see §5.35. It is never estimated. |
| `finished_without_merge` | Tickets in Finished with no merged PR on record. The chart says "N of M finished tickets have none recorded, so the real number may be higher". Some tickets need no PR, so this is a limit on what's known, not a count of missing PRs. |
| Parked | `run.parked` events in the window on tickets in scope. Events on epics are excluded. |

**The divergence note** compares the first and second half of the activity in the window: from the first finished, merged or parked event to now, split into two equal spans. So a project two days old can show a trend in a 30-day window, and a day still in progress can't read as a drop. It needs at least 12 hours of activity and a change of at least 2. If finished fell and parked rose, it says "Parking is up while finished tickets are down". Otherwise, if finished fell and merged held or rose with at least 2 in the second half, it says "PRs are still merging while finished tickets are down". Otherwise there is no note.

**The daily brief** is `GET /api/brief?scope&day`. `day` is `YYYY-MM-DD` in the configured timezone (`TZ`), and defaults to today. A future day reads as today. A day runs from its first local instant, found by search so a clock change at midnight is handled, to the next day's, or to now.

- **Finished:** the Completed definition on that day, newest first.
- **Decisions:** `decision.published`, `.confirmed`, `.withdrawn` and `.acknowledged` events on that day, newest first. A replacement is one line, on the new record. An undone change and its undo are both left out.
- **Stuck, as of now whichever day is chosen,** because Docket keeps no day-by-day record of it: **parked** leads on open tickets, longest wait first (the wait card's `waited_since` and next step); **blockers nobody owns**, open tickets holding up at least one open ticket with no live lead or producer hold, most blocking first; and **held**, parked leads whose wait card has a non-null `held_by` (B58), listed apart from parked. Until B58 lands the card has no such field, and the group is empty.
- **What needs the owner** isn't in this response. The page reads `GET /api/needs-you`, the query the badge reads, so the two can't disagree.
- Each list returns at most `BRIEF_ROWS` (8) rows and the whole `count`.
- **No cost field** exists until measured data does.

### 5.30 A true Ready and what to start next (decision 48)

Read-only and advisory (`server/src/domain/next-work.ts`). The stored status never changes, and nothing here gates a claim.

- **Startable** is the rule `search_items` `ready_to_start` uses: Ready, no uncleared blocker, no active lead, not waiting on the owner's overlap decision or design review. **Waiting** is the rest of Ready. Each Ready row on Work carries `ready_state: { startable, waiting_on }`, where `waiting_on` names up to three blockers then a count, its lead, the overlap decision or the design review. Work's quick filters and counts, the board and Overview all read this one rule.
- **Unlocks** counts the open tickets (never epics) reachable through uncleared `blocks` links. Each walk visits an item once, so a cycle ends it.
- **`next_work`** in `get_digest`: Startable tickets by priority, then unlocks (most first), then age (oldest first), then ID, at most 5 rows, each with a one-line `reason`.
- **`bottlenecks`** in `get_digest`: Inbox or Planning tickets with no live lead that transitively hold up at least one ticket in Ready, In progress or Review, by unlocks, then priority, then age, at most 3 rows, each with the next step "shape it or assign it".
- **Cost:** one `BlockIndex`, and one walk per candidate. With `cursor`, both lists keep only touched items, like every other section.

### 5.31 Critical path (decision 48, B60)

`GET /api/items/:id/critical-path` (`server/src/domain/critical-path.ts`). A read for the owner's Map. It adds no MCP tool, status, link type or gate.

- **The graph** is the unresolved `blocks` links from `BlockIndex`, so it agrees with every other blocked state. A canceled blocker stays on it because it never clears, and a done blocker stays while its link waits for a merge or verification.
- **The goal.** For a ticket, the chain ends at it. For an epic, it ends at any open child, or at the epic if something blocks the epic itself.
- **The longest chain** is found over strongly connected components, iteratively, so cycles and very deep chains are safe. A cycle counts as all its members, and every cycle upstream of the goal is reported.
- **Ties** go to the chain whose first ticket can start now, then higher priority, then lower ID. The order doesn't depend on the order links were read. **Can start now** is B58's `readyStates`, the one Startable rule. Unlock counts stay in B58's next-work ranking and aren't used here.
- **The ticket to move next** is the chain's first. Its reason is the first that applies: `cycle`, `canceled`, `waiting_merge`, `waiting_on_owner` (a verification, an open question, a ready packet, or a Ready ticket held by the owner's overlap decision or design review), `parked`, `active`, `startable`, `unowned`.

### 5.32 Worktree cleanup (decision 48, B60)

`GET /api/workspaces/cleanup?project=KEY[&refresh=1]` (`server/src/domain/worktree-cleanup.ts`). **Docket never deletes or prunes a worktree.**

- **Reading (B76).** Docket runs no git. Every row comes from the helper's `worktrees` source (below), with `GIT_OPTIONAL_LOCKS=0`, content filters and signature checks off, and no fetch. Commit facts for every worktree take a few batched calls; each folder takes a `git status`, two at a time, with 20 seconds per worktree and 2 minutes per pass. `refresh=1` is accepted and changes nothing; the view refreshes every minute. Until the helper reports, the view says it's **waiting for the host helper**. Facts over 10 minutes old count as unknown. The verdict is computed on every read, so a run that starts is In use at once.
- **Verdict, first match wins:** an open or parked run, or the main folder, is **In use**; the owner's *Keep for later* or a git lock is **Kept for later**; any read with no answer, a folder that's gone, or an old scan is **Unknown**; uncommitted files, commits on no remote and not in main, unreleased resources or a run awaiting restart is **Holds work**; a worktree with no run that changed in the last 24 hours is **Unknown**; anything else is **Safe to remove**.
- **Owners** come from `atRiskOwner` (B56) for worktrees Docket has at risk.
- **The command** is `git -C '<repo>' worktree remove '<path>'`, only on Safe to remove and never with `--force`, so git still refuses a folder that changed. A path with characters a shell might act on gets no command.
- **Facts from the host (B68).** Git in the container couldn't follow a worktree whose `.git` file names a Windows path, and since B76 the container reads no git at all. The `worktrees` source of `tools/docket-sync` (§5.35) reads each project's worktrees with the host's git every 3 minutes, under the same rules and limits, and also with no lazy fetch and `safe.directory` left on. It sends only paths, branch names, SHAs, counts, booleans and timestamps. `git status` output is counted and dropped, so a file name is never held, sent, stored or logged.
  - **Storage.** The latest facts per project are bookkeeping in `sync_sources.detail` (`domain/host-worktrees.ts`): no event and no migration. Records are strict, ingest is idempotent, an older scan or one dated over 2 minutes ahead is ignored, and a project's facts go when it's deleted or points at another repository.
  - **Use.** A fact under 10 minutes old is used. An older fact becomes an **Unknown** row with its numbers and lock cleared. Stale, missing or partial facts are never Safe to remove, and live runs still come first in the verdict.
  - **Removal.** A worktree leaves the view only when a newer **complete** scan doesn't list it. A partial scan updates what it read and removes nothing. A scan is complete only if every listed worktree was attempted and arrived.
  - **Unpushed checks (B49).** `checkProjectWorktrees` uses a fresh, fully read fact for the run's worktree, and the git source's check of its commit (§5.16).

### 5.33 Split a ticket and withdraw a question (decision 48; B61)

**Withdraw a question.** `withdraw_decision` takes `question_id` instead of `decision_id`, so there is no new tool. It already means "retract this, with a reason", and `ask_owner`'s required contract stays required.

- **Who.** The run that asked (its own `run_id` and client), that run's recorded orchestrator, or a coordinator registered for the project, named in `coordinator`. Anyone else gets `forbidden`.
- **What it does.** Sets `questions.withdrawn_at`, `withdrawn_by` and `withdrawn_reason`, returns a `needs_input` run to `open`, and records `question.withdrawn`. The reason is shown to the owner, so the plain-language guard applies. An answered or already withdrawn question is a `conflict`, and so is the owner answering a withdrawn one.
- **Open means unanswered and not withdrawn,** everywhere: the one-open-question index, Needs you, `get_item`, `get_context`, recovery and the wait card. `read_by_agent_at` still applies only to answers.

**Split a ticket.** `create_item` takes `split_from`, and the owner uses `POST /api/items/:id/split`. Both call `splitItem` (`server/src/domain/split.ts`) in one write.

- **Criteria.** `move` and `copy` are 1-based positions in the acceptance list. A moved row keeps its ID. The original must keep at least one, and a position can't be in both lists.
- **`also`** carries blockers (with their `satisfied_when`), shared-part declarations and steps, each moved or, with `copy: true`, copied. A blocker Docket added to sequence an overlap can't move, and an agent can't move an owner's step.
- **Steps.** A moved step leaves the original's plan as `set_plan`'s `remove` does: its row stays in the old plan version for history, the original gets a new plan version, and the new ticket gets its own row. The step a live run is on can't move.
- **Relation.** `after_original` (the original blocks the new ticket), `before_original` (the new ticket blocks the original) or `none`. A new ticket has no other outgoing links, so this can't create a cycle.
- **Provenance.** `items.split_from` on the new ticket; "Split into" is the reverse lookup. The epic, labels and priority carry over.
- **A live lead.** The claim, runs, reviews and decisions stay on the original. Only the lead's own run, its coordinator or the owner may split a claimed ticket, and `expected_version` is required.
- **Waits (B58).** A parked run stops waiting on a blocker that moved off its ticket. If that was its last named item, it can resume from the moment of the split (`waiting_on.until`), so the usual `run.resume_ready` tells its coordinator, and a wait held by an owner's decision stays held. A copied blocker changes nothing. A withdrawn question is not an open owner action, doesn't count as the owner having been asked, and isn't a critical path reason (§5.31).
- **Packets.** If criteria moved, an open packet gets `criteria_changed_at` and a `packet.stale` event. Its content doesn't change. Asking for a fresh packet says why.
- **Overlaps.** Moving a declaration re-runs `syncOverlaps` on the original, so a pair that no longer shares a part resolves.
- **Undo.** Each change stores its inverse on the last event (`item.split`), which undo applies first. An owner's split restores both tickets, within the usual 60 seconds and if nothing touched them since. Agent changes stay out of undo.
- **Migration 0023** adds `items.split_from`, `packets.criteria_changed_at` and the three `questions` columns, and rebuilds `questions_one_open`.

### 5.34 Real token use (decision 48; B63)

Advisory and read-only for everything else: nothing here adds a gate, blocks a claim, queue or delivery, or changes `needsYouCount`. No MCP tool changes. The collector is `tools/docket-sync/sources/usage.mjs`, the server side is `domain/usage.ts`, and prices are in `shared/src/usage-prices.ts`.

**The switch** is the `usage_source` setting, `{enabled, coordinator_folders}`, off until the owner sets it (`PUT /api/usage/settings`, an owner mutation that records `project.updated` without folder paths). Off:

- `GET /api/sync/usage` returns `settings: {enabled: false, workspaces: []}`, so the runner never calls `collect`. `collect` checks again before any file call, so **no log file is opened, listed or stat'd**.
- `POST /api/sync/usage` stores nothing.
- Every read returns `enabled: false` and no numbers, and no card, section or placeholder renders.
- Counts already stored are kept and hidden. They return if it's turned back on, and are deleted with their project.

**Status** beside the switch: `off`, `not_running` (on, with no finished pass in 20 minutes) or `running`, with the last read. Last read is the last batch with `run.ok` and not `partial`, so a helper that keeps failing can't look healthy.

**What the collector reads.** Codex `~/.codex/sessions/**/*.jsonl` (`CODEX_HOME`) and Claude Code `~/.claude/projects/**/*.jsonl` (`CLAUDE_CONFIG_DIR`).

- **Privacy.** A line is parsed only if it can hold usage, the allowed fields are copied out and validated (IDs and model by pattern, numbers as safe integers), and the parsed line is dropped. Parse errors aren't logged, because they can quote input. Log lines hold counts only. The saved state holds offsets, hashes of file paths and, for a folder that isn't known, hashes of it and its parents, so its turns can be picked up if it becomes known. The sync body is strict: any other field is a 400.
- **Known workspaces** are the paths on runs in live projects plus the coordinator folders, in `normalizeWorkspace` form (forward slashes, no trailing slash, lower case for a Windows drive path). A subfolder reports as its workspace. Anything else is never sent, and the server refuses it too.
- **Bounds per pass:** 64 MiB, 8 seconds, 1,000 records, 20,000 files, 4 MiB per line (a longer line is skipped without being kept), and a first look at files changed in the last 60 days. It resumes from the byte offset.
- **Incremental.** Offsets advance only past complete lines. A partial last line waits. A file that shrank or has a new inode starts again, which is harmless because keys are stable. The runner saves state only after the post succeeds.

**Counting.**

| Log | Key | Numbers |
|---|---|---|
| Codex | `codex:<session>:<cumulative total>`, so a repeated event is one turn | `last_token_usage` only. Input includes cached tokens unless the reported total shows they were on top. Cumulative totals are never added. |
| Claude Code | `claude-code:<message.id>`, in any file, so subagent logs and resumed sessions count once | `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` (with its one-hour part), `output_tokens`. Across lines of one response, the largest value of each. |

**Attribution** happens when a turn arrives, and each sync looks again at up to 5,000 recent unlinked turns, because a run's workspace can be recorded late.

1. A turn in a **coordinator folder** is that project's **overhead**, even during a run there: the owner said what that folder is for.
2. A turn in a run's recorded workspace, between the run's start and end, with **exactly one ticket** matching, is **linked** to it.
3. Anything else in a known workspace is **not linked to a ticket** for the project, including two tickets sharing the folder at that moment. Its project is that of the latest run started there before the turn, else the first.

Matching by the ticket key in a branch name isn't built: the collector doesn't read branch names, and B62's GitHub links are a separate source.

**Estimates.** Tokens are measured. Dollars are an API-equivalent estimate from `usage-prices.ts`, which is dated and cites its source per model. Prices match on the exact model ID, by prompt-length tier per turn (Haiku 5.5 over 100,000 tokens, OpenAI over 272,000). A model with no price, or a token type with none, stays out of the estimate, and the response says how many tokens that is. OpenAI lists 30-minute and 12-hour cache write prices and Codex logs don't say which applied, so Codex cache writes are unpriced.

### 5.35 The host collector and an optional GitHub connection (decision 49; B62)

Off by default. Docket starts and works fully with no GitHub access, stores no GitHub token, makes no outbound call for this, and adds no gate.

**`tools/docket-sync`** is a dependency-free Node process on the host, separate from `docket-relay`: `start | once | status | stop`, state outside the repo written atomically, one instance, backoff, and no shell. Its README holds the **source contract**: each `sources/<name>.mjs` exports `{ name, intervalMs, enabled(settings), async collect({ state, log, signal, settings, docket }) }` and returns `{ records: [{ key, ...fields }], state }`. The runner posts batches and saves `state` only after every batch succeeded. It's installed by `manage.ps1`, which Docket never runs.

**Ingest.** `POST /api/sync/:source` sits behind `/api`'s guards (Host, Origin, the owner session in protected mode, CSRF from a browser), caps the body at 2 MB while reading it and takes at most 500 records. It writes as the system through the write path. A malformed record is dropped and counted, so one bad record can't stall a source. A secret-looking title or branch is withheld rather than failing the batch. An unchanged batch changes nothing and records no event. A changed one records a single `sync.ingested`, a **quiet** event type: a wait with no type filter doesn't wake for it, so a sync costs no agent a turn. The run's status is bookkeeping in `sync_sources`, with no event. `GET /api/sync/:source` returns its settings and status. A new source adds one entry to `HANDLERS` in `domain/sync.ts`.

**Data.** `project_git` (repository, naming rule, exempt patterns; no row means the defaults), `github_prs` (never the PR body), `github_pr_links` (`primary` or `related`, and the run) and `sync_sources`.

**The git source (B76).** Docket runs no git: `server/src` starts no child process (a guard test), and reading needs no code folder, so `DOCKET_PUSH_ROOT` is only for the push install, which writes. `tools/docket-sync/sources/git.mjs` makes every git read Docket needs, every 3 minutes, on the host:
- **What Docket asks** (`GET /api/sync/git` settings, per project with a repository the host can reach): `items` (each in-flight item's reported branches, or none for discovery, the names the owner said aren't active, its declared parts and its latest packet's changed files), `commits` (branches and the earliest time a parked or silent run needs commits from), `heads` (ended runs' commits for the worktree check), `manifests` (Docket's install manifest paths on main, §5.39) and `constitution` (DKT-60 FR-209: the paths to try for the project's constitution, the recorded `constitution_path`, else `docs/CONSTITUTION.md` then the legacy `.specify/memory/constitution.md` for other projects).
- **What the helper sends** (strict records, idempotent by `key`, closed by one `pass` record): per branch its ref, whether it has merged and its trial merge with main; per related pair of items' branches its trial merge; per discovery item the matching branches; per branch the commits since the time (SHA and time); per commit whether it's on main or a remote and how many commits are on neither; per client the manifest's install ID, keys, version IDs and hashes, parsed on the host; the constitution's state, the asked path that holds it, and the version its "Based on: Docket starter X" line names, parsed on the host. The pass says whether it's `complete`, and `pairs_done` with the count of related pairs sent, so a pair not sent is unrelated rather than unknown.
- **Privacy.** The only file names that leave the host are the conflicting files of a real conflict, from `merge-tree --name-only`: at most 50 per merge, 300 characters each, no control characters, and `more` when some were left out. The files a branch changed are used on the host to judge which pairs are related and are never sent, stored or logged. No file contents and no `git status` names: of the constitution, only the path Docket asked for and the starter version leave the host. Docket refuses a record with any other field, withholds a secret-looking file name, and drops a record naming a secret-looking branch.
- **Read-only and bounded.** The same rules as the worktrees source (`GIT_OPTIONAL_LOCKS=0`, no fetch, no checkout, no lazy fetch, gc, filesystem monitor and signature checks off, a short allowlisted environment, `safe.directory` left alone); a trial merge writes its trees into a throwaway `GIT_OBJECT_DIRECTORY`, removed after the pass. 30 seconds a call, 2½ minutes a pass, two reads at a time, at most 300 pair merges a pass, and after three reads with no answer a project's pass stops asking. What a pass didn't reach is absent, and Docket treats absent as unknown, so an incomplete pass removes nothing. A repository folder or worktree whose path goes through a symbolic link or junction is never read (the link is looked at, never followed). A branch whose changed files can't be listed is trial-merged rather than called unrelated, and one item pair on two branches being unrelated never hides another related pair on them.
- **Storage and use** (`domain/host-git.ts`). The latest pass per project is bookkeeping in `sync_sources.detail`, like the worktree facts: no event, no migration. A pass for another repository or main branch, older than the stored one, dated over 2 minutes ahead, or with no answer is ignored; a deleted project's facts go with it. Facts older than 10 minutes (about three passes) are **stale**: the radar card says so and nothing is decided from them. A trial merge git couldn't do (`failed`) is unknown, never clean, and so is a conflict whose file list the caps cut short (`more`) wherever the cut list could change the judgement: such a finding neither opens nor clears on it. The radar scheduler looks for a new pass every 30 seconds and runs soon after one.
- **Upgrade in either order.** A new Docket with an old helper shows "Waiting for the host helper" for everything only the git source reads, and worktree facts keep working. A new helper with an old Docket gets a 404 for the source and skips it, and a source that isn't asked for something reads nothing for it. Deploy Docket first, then update the installed helper.

**Naming** (`domain/git-naming.ts`). A key is a whole token, ignoring case, after the `<owner>/` segment. Rule **Warn** (the default) or **Off** per project, with exempt patterns where `*` is any text. A claim with no branch gets `branch_hint`. A reported branch that lacks the key adds one `!` warning line for the agent and shows on the ticket. It never refuses anything.

**Matching.** Primary: the branch names exactly one ticket of the repository's projects, by ID or imported Jira key. A branch naming several makes each one related. Keys in the title or body are related only. The link's run is the lead run on that branch, or else the lead active when the PR opened. Mergify's `merge queue:` PRs are excluded by the source and again on ingest.

**The worktrees source** (B68) is described in §5.32.

**The GitHub source** uses GraphQL through `gh`: at most 20 requests per run, repositories in turn, a pause below 500 points left, and no call while Docket is down or the connection is off.

**Status.** `off`, `no_repos`, `helper_not_running` (no report for three intervals, at least 15 minutes), `gh_missing`, `gh_signed_out`, `rate_limited`, `network`, `error` or `connected`. Data past the same limit is `stale`, labeled wherever it shows.

**Merged on Overview.** With a successful sync and a repository in scope, `flow.merged` counts synced merges at their merge time, plus recorded PRs GitHub didn't return, matched on the PR's URL so none counts twice. A recorded PR with no URL in a connected project is left out of the count, because it can't be told from a synced one. Projects with no repository keep recorded merges. `merged_source` is `github`, `github_stale` or `recorded`, and the chart's note says which. Related PRs never count as a ticket's merge.

### 5.36 Installs stay in scope (decision 50; B64)

**Per project only.** `POST /api/installs` refuses `target_kind: user` and a repo install with no project, as `validation`. `prepare` refuses `user` too, so *Restore* on an old drift record can't recreate one. Rows and tokens from before this stay valid: an unexpired user-wide token still downloads its bundle.

**Status.** `GET /api/install-overview` returns the latest install of each client at each folder, for every live project. A removed install hides older ones at that folder. `GET /api/install-state` without a project reports nothing installed. User-wide rows appear only in the install log.

**Legacy rows raise nothing.** A report naming a user-wide or removed install is stored without an install and raises no drift. The push check skips them, and `drift.list` and Problems leave out their records, which stay stored.

**Worktrees.** `worktree` on a state or overview row comes from `runs.workspace`: the latest run in that normalized folder, on a branch other than `main`, `master` or its `base_ref`, in a folder that isn't its own `repo`. `merged` means that run's ticket has a merged PR artifact. It adds no Git read, and Docket can't tell whether the installed files themselves reached main.

**Uninstall.** `POST /api/installs/:id/uninstall` issues a single-use token (stored as sha256, 10 minutes) and returns both commands, the exact scripts and the file list. `GET /uninstall/:token` serves the step once, and the step posts what it did to `POST /uninstall/:token/report`, which accepts only paths that install wrote, once. The step (`uninstall-scripts.ts`):

- stops without removing anything if the manifest there names another install, if a link leads to it, or if a repo install has no recorded folder and no manifest;
- removes a manifest file only while it matches the recorded hash;
- from the instructions file removes only the matching text between the markers, and deletes the file only if nothing else remains. A `@AGENTS.md` line stays;
- removes the `docket` connection entry only if it's in that install's manifest and unchanged;
- never follows a link, never deletes recursively, and removes a skill folder only when empty;
- also removes `docket-check` while it matches this Docket's copy, because the manifest doesn't list it. A different copy is kept and listed;
- removes the on-disk manifest last, and only when no listed file was kept, so a repeat run can finish.

A recorded removal sets `removed_at` and `removal`, closes that install's open drift, and appends `install.recorded` with a `stage`.

**Mark as removed.** `POST /api/installs/:id/mark-removed` is for a user-wide row only. It's an owner mutation with an event and Undo, and changes no file.

### 5.37 Pause project (decision 53; B69)

A pause is an **active decision record** with `pauses_project = 1`: owner authority, project scope, the reason as its text. Nothing else stores it, so it survives a restart, and each project's is its own. `domain/project-pause.ts` is the one reader.

- **Who:** only the owner, through `POST /api/projects/:key/pause` (`{ reason }`, at most 300 characters) and `/resume`. Both are undoable and record `project.updated` with the decision's own event. An agent can't publish, supersede or withdraw the record. Withdrawing it on the Decisions page also resumes the project. Superseding it rewords the pause and keeps the project paused, and its replacement must stay project-wide.
- **The hold (§5.26):** while paused, `decisionHold` returns the pause for every parked run in the project, cited or not. The run has `held_by`, `resume_ready` false, no wait flags and no `parked_too_long`. Flags already raised clear on the next check with one `run.wait_cleared` each. `pause_lifted_at` records the lift, so aging, `resume_unattended` and the wait flags count from it.
- **Refused with `project_paused` (HTTP 409):** `claim_lead` on any item in the project, `update_run_status` with `resume`, and `start_run` under a parked lead. `details` holds `project`, `reason`, `decision_id`, `paused_by`, `paused_at` and `ask`.
- **Kept working:** reads, notes, commits, branch reports, `park_run`, `release_lead`, `finish_run`, and writes from an open run. A mutating call naming a parked run skips the resume hook, records its work, and adds a warning that the run stays parked. A coordinator's time-limited park whose deadline passes during a pause stays parked, and ends at the first sweep after the project resumes.
- **Coordinators:** `get_digest` adds `paused` (one line), with `next_work`, `bottlenecks` and `ready` empty, and leaves out problems whose fix is to start or resume work (`stale_run`, `failed_run`, `resume_unattended`). A parked run in another project waiting on a paused blocker reads "the owner has a paused project to resume", and isn't flagged. Activity flags aren't raised on the project's parked runs.
- **Workers:** `get_context` carries `paused`, one line that a budget can't cut, saying to save work and park at the next safe point.
- **Resuming:** a run that sat through the pause gets one `run.resume_ready` if it is ready, even if it was told before the pause: its `resume_key` includes the lift time.
- **Ready (§5.30):** nothing in a paused project counts as Startable. Its Ready tickets show as waiting on "you to resume the project". A held run's stored flags stop showing at once, before the next check clears them.
- **Needs you:** a pause adds nothing. It is an owner record, so it raises no review card.

### 5.38 Pick next epic (decision 54; B70)

`GET /api/projects/:key/pick-epic` is a read for the owner: no MCP tool, no migration, no gate. `domain/epic-picks.ts` builds it on `BlockIndex`, B58's `readyStates` and B60's `upstreamOf`. It lists each open, non-archived epic in the project that has open, non-archived tickets.

**The chain** is an item's unresolved `blocks` links, plus two rules. A blocker on an epic holds up every ticket in that epic, as the critical path treats it. Waiting on an open epic means waiting on its open tickets. Every walk visits an item once, so a cycle ends it. A cleared blocker is out of the chain. A canceled blocker stays in it, because it never clears (§5.2), and so does a done blocker still waiting for its merge or verification.

- **Can finish on its own** (`self_contained`): open tickets whose whole chain stays inside this epic.
- **Can start now** (`can_start`): B58's Startable tickets, the first three by priority then ID. In a paused project the pause is ignored here and the response sets `paused`, so the page says "once resumed". Work's own Startable answer still honors the pause (§5.37).
- **Waits on** (`waits_on`): the other epics, or "no epic", in the chain, each with its distinct open tickets. An epic with no open ticket, such as a canceled one, counts as 1.
- **Unblocks elsewhere** (`unblocks_elsewhere`): distinct open tickets in other epics that transitively wait on this epic. A ticket with no epic is walked through and not counted. A canceled ticket in this epic isn't a source, because finishing the epic wouldn't clear it.
- **Not shaped yet** (`not_shaped`): open tickets in Inbox or Planning.
- **Being worked** (`worked_by`): a lead run in `open`, `needs_input` or `parked` whose lease hasn't expired, or an unexpired producer hold on an In progress item, on the epic or its open tickets. It names the producer when the run has one, and otherwise the lead.

**Fit.** `being_worked` if anyone holds it. Otherwise `likely_parks` when nothing can start or more than half its tickets depend on something outside it, with `park_reason` in one sentence. Otherwise `available`.

**Order.** Not being worked, has something to start, fully then mostly (at least half) self-contained, most unblocked elsewhere, the higher share self-contained, priority, ID. `best` is the first `available` epic with a one-line reason, or null when none qualifies.

**The indicator.** `epicWaits` adds `waits_on` to Work's epic cards and `epic_waits` to the epic's item detail, for open epics with open tickets only. An empty list means no outside dependencies.
### 5.39 Projects pull their own Docket updates (decision 56; B72)

**Docket publishes a version; the project takes it in.** Docket never pushes an update into a repo.

**The script.** `docket-update.sh` and `.ps1` (`domain/update-scripts.ts`) are manifest entries `script:docket-update.*`, written beside `docket-check` by both install methods, so an install without the current one shows *update available*. Run from any checkout, it finds the repo root with git and the clients with a manifest there (or `--client`), hashes each file exactly as `docket-check` does, and posts only the hashes. It unpacks the answer, runs every client's install step in check-only mode, then installs and prints the plan. The address comes from `--url`, `DOCKET_URL`, the connection file or the default. In protected mode it sends `DOCKET_TOKEN`, on stdin in bash. It never commits, pushes, opens a PR, touches another worktree or writes a credential.

**The routes**, behind the Host and Origin guards and, in protected mode, the same bearer as `/mcp` (`/agent/*`):

- `GET /agent/update/docket-update.sh` and `.ps1`: the current script, as `text/plain`. Any other name is `404`.
- `POST /agent/update` with `{ project, client, from?, files: [{ key, sha256, sent?, version_id? }] }`, at most 64 KB and 64 files. It returns a tar.gz under `docket-update/`: `plan.txt` and, when anything changes, the files to write, the new manifest and the normal `install.sh` and `install.ps1`. It carries only that project's agent files and connection entry, which never holds a secret.

**Classifying a file** (`prepareUpdate`). Equal to the current version: *same*. Equal to what the local manifest says was sent, or absent: *updated* or *added*. Anything else: *kept*, never written, and its manifest entry keeps the version and hash Docket last sent, so drift still shows it. A file on disk that the manifest doesn't list counts as edited unless it already matches. A skill Docket stopped shipping is *retired*: listed and left in place. `docket-check` isn't in the manifest, so a copy is replaced only if its hash is the current one or in `SHIPPED_CHECK_SHA256`; **a change to that script must add the old hash**. The install step skips a section or connection entry the bundle doesn't carry. Damaged markers stop every client before anything is written. A run with nothing to do writes nothing and records nothing.

**The install row.** A real update adds an `installs` row with `method: command` and no token, an *unconfirmed* install: the log and the state skip it, and drift can still compare against it. The same manifest from another run reuses the row. It becomes the repo's install (`token_used_at` set, `install.recorded` stage `update_on_main`) when the scheduled drift check finds its ID in the manifest on the main branch, or when an agent's report names it from a run on that branch. No migration.

**What's on main** (`domain/install-main.ts`). The helper's git source (B76; §5.35) reads each client's manifest with `git show` from `origin/<main_branch>`, else the local branch, read-only with no fetch, and sends only its install ID, keys, version IDs and hashes. Without fresh facts it's `unknown`. `GET /api/install-state` returns `repo_main` (`current`, `behind`, `absent`, `unknown`) and `update_on_branch`, and where main can be read its versions decide `update_available`. `unknown` is shown as "can't tell". The All projects table has no git read, so it follows the recorded install.

**The notice.** While an install is behind, `get_digest` (full snapshots only) and `claim_lead` (when its report names that install) carry `agent_files_update`, one line of about 150 tokens with both one-liners. It isn't shown for a branch merely behind a main that has the update, or for files the owner already sees as edited or kept. No MCP tool was added.

**Agent files.** An available update reads "Your project's coordinator will take this in", with the command to copy. The Install dialog has no button that writes it. Push stays for first-time setup, and to reinstall a client that's current.

### 5.40 Queued instead of Blocked (decision 57; B73)

A display and wording change. The stored status, `claim_lead` (any open blocker refuses it), the `blocked` and `blocked_by` safety facts, `search_items` `blocked` and `dependency_subgraph` are unchanged. No migration, no MCP tool, no new token budget.

**One classification.** `domain/wait-kind.ts` (`WaitKinds`, one per read) classifies an open item with an open blocker (`BlockIndex.state(id).blocked`) as one of `queued`, `blocked` or `held` (`shared/src/wait-kind.ts`, `ItemWait`: `kind`, `reason`, `after`, `more`, `on`, `text`). It reuses B54's `WaitReader` facts (the live lead, last real activity, an owner action in front of the owner, whether the owner was asked) and decision 48's `decisionHold`. Its chain is every open blocker, then theirs, each visited once, nearest first.

1. **Held, paused** when the item's project is paused (§5.37), whatever else is true.
2. **Blocked** when a blocker in the chain needs attention. The most pressing reason wins, and the nearest blocker with it names it:
   - `canceled`: a canceled blocker, which never clears (§5.2);
   - `cycle`: a loop reachable from the item through open blockers;
   - `owner_unasked`: B54's rule on the blocker: its description or outcome says an owner decision is pending (`saysOwnerDecisionPending`, so a cited decision is settled), nothing has moved on it for the grace period, nothing is in front of the owner for it, and the owner was never asked about it since it was created;
   - `stalled`: a blocker's parked lead has waited `DOCKET_PARK_MAX` (the `parked_too_long` threshold; 24h) since it parked or since the owner lifted a decision, and isn't held by an owner decision;
   - `no_next_step`: B54's `wait_no_next_step` condition with or without a parked run: a blocker that has no open blocker of its own, isn't Ready, has no live lead and nothing in front of the owner, and nothing has moved on it for the grace period (15 minutes). That covers an unowned Inbox or Planning ticket, an In progress one whose lead is gone, and a done one nobody is merging or verifying.
3. **Held, decision** when nothing needs attention and an owner decision holds a parked lead on the item or in its chain.
4. **Queued** otherwise: every open blocker is being worked (a live or parked lead within the threshold), in review with a packet before the owner, Ready, or Queued itself.

`after` is the item's own open blocker likeliest to clear first (done, review, progress, ready, planning, inbox, canceled, then ID) and `more` how many others it has. `text`: "Starts after RCP-12 and 2 more"; "RCP-9 has no next step: nobody has shaped or assigned it", "RCP-9 needs an owner decision nobody has asked for", "RCP-9 was canceled, so it never clears", "Its blockers loop back through RCP-9, so none of them can start", "RCP-9's agent has been parked for 2d"; "Held by your decision “<title>”".

**Where it shows.** Work rows and the epic's children carry `wait`; the item detail carries `item_wait` (its `wait` is still B54's card). Work's quick filters gain `queued`, and `blocked` means `wait.kind === 'blocked'` (`shared/src/work-filter.ts`); an old `filter=blocked` link follows. Epic cards' `children` and Pick next epic's rows add `queued` and `blocked` counts over open, non-archived tickets. Overview adds `queued`, `blocked` counts only Blocked, the workload gains a `queued` bucket (a Held ticket stays in its status), and the drill-down rows carry `wait`. The brief's `stuck` adds `blocked` (rows with `reason` and `why`) and a `queued` count. Critical-path steps carry `wait`. `get_digest`'s `blocked` rows add `wait` and `why` and sort Blocked, Held, Queued; `get_context` adds `wait_kind`, never cut. The map bar and legend split Ready into `queued` and `blocked`.

**Display.** No new colour: B47's palette has no room for a ninth status colour that stays 20 apart (12 under colour-blindness) from the rest in both themes. Queued uses Ready's tokens, dashed on chips, card edges and map outlines and hatched in bars, as Canceled is hatched. Blocked keeps `--st-blocked`. Each chip has a glyph and words, so no status is told by colour alone.

### 5.41 An epic starts only when its tickets are ready (decision 58; B74)

**Inbox** is an idea nobody is ready to plan; **Planning** still has structural or definition-of-done gaps. So an epic may start only when every one of its tickets is at least Ready: Queued, In progress, Review and Done count, and canceled tickets don't matter. `domain/epic-readiness.ts` holds both halves; `shared/src/epic-readiness.ts` the shapes and words.

**Known gaps.** A ticket can carry up to 6 **known gaps** (`items.known_gaps`, migration 0028, JSON `{ gaps: [{ gap, settled, settled_by, settled_at }], approved: { decision_id, at } | null }`): things implementation will settle. `update_item known_gaps` (up to 6 of `{ gap ≤ 200, settled? ≤ 500 }`) replaces the list in Inbox or Planning, and changing a gap clears the approval. Past Planning the gaps are fixed: the same gaps in order, each with a `settled` note (left out, it keeps the old one). A ticket already Ready can't gain gaps. A gap with a `settled` note counts as shaped; the rest are **open**.

- **Proposing.** An agent's `set_status ready` on a Planning ticket with open, unapproved gaps is refused with `forbidden`, after the Ready gate (§5.21) passes. The refusal (`GapsRefusal`) asks the owner in a write of its own, as `set_status`'s `not_declared` hold does: a question through decision 47's form, "Approve moving GF-1 to Ready with these gaps?", context listing the gaps, options *Approve with these gaps* (recommended) and *Keep it in Planning*, and `form.ready_with_gaps: { gaps }`. It asks for the caller's lead run if it has one. It never asks twice: with that question open, another question open, or an answer unread, the refusal says so and writes nothing. No MCP tool was added, and `ask_owner`'s schema is unchanged.
- **Approving.** Picking *Approve with these gaps* approves them when the ticket is still in Planning with the same open gaps; otherwise the answer is just delivered. On the item page the owner's *Approve gaps and move to Ready* is `PATCH /api/items/:id` with `status: 'ready', approve_gaps: true` (without it, open gaps are `validation`), and it answers Docket's open question for them. Either way Docket records an **owner-authority decision on the ticket** ("Ready with known gaps: GF-1", the gaps listed, the owner's note as rationale), sets `approved`, and moves the ticket to Ready when its shared changes are declared (otherwise the approval stands and the agent moves it). One Undo reverses the decision, the approval and the move. A label's *Move to Ready* refuses while any of its tickets has open gaps, to be approved on their own pages.
- **Clearing.** Moving back to Planning (agent or owner) clears `approved`, so the next Ready needs it again.
- **The implementer** reads `known_gaps` in `get_context` right under the acceptance, never cut ("known gaps to shape (2 open · approved by the owner dec_…; record how each was settled with update_item known_gaps)"), and in `get_item`. The item page shows **Known gaps** (in Planning) or **Known gaps to shape**, each gap with its settled note.

A ticket fully shaped with no open gaps moves to Ready as before, with no owner step.

**Claim versus start (2026-11-30 owner restatement of decision 58; DKT-142).** A producer may `claim_lead` on a Planning or Ready epic to coordinate and review it. The claim creates a lead run and leaves the epic's status unchanged; that run can parent a verifier's `start_run` and `add_note` readiness result for its tickets. The epic page shows the held lead. Releasing or handing off that lead preserves the epic's Planning or Ready status. The epic run is excluded from the ticket run cap; the producer still cannot lead its tickets with solo mode off (§5.48).

**Epic Ready authority and interim ticket start gate (DKT-148; dec_01M8QZBTECNRFVKSQ029MVND13).** Only the owner moves a Planning epic to Ready, regardless of the Workflow Ready authority switch. An agent gets `ready_owner_only`; the owner still passes the existing shared-change and shaping gates. The switch continues to govern tickets. Until DKT-118 moves planning and release work into the epic, only Design and Exploration tickets may be claimed or moved from Ready to In progress while their epic is neither Ready nor In progress. Implementation, Bug and Release receive `epic_not_ready` with the epic's ID and status and the ticket type. This applies to a claim resuming an In progress ticket as well as a new claim. A ticket without an epic is unaffected. After DKT-118, no ticket may start until its epic is Ready.

**The epic start check (DKT-142 producer clarification under the owner's delegation).** An explicit `set_status` Ready → In progress on an epic is refused with `epic_not_ready` (409) while any non-archived ticket in it is in Inbox or Planning, listing them (`details: { epic, unshaped: [{ id, title, status }], ways_forward }`) and the four ways forward: finish shaping, propose known gaps for the owner's approval, move the ticket to the epic it belongs in, or take it out. A missing Release also refuses the explicit start. Once the epic is Ready, a ticket's lead claim or Ready → In progress move may proceed even if the full epic start gate fails. If that gate passes (every ticket Ready, no design-review hold and no open dependency), the ticket start atomically moves the epic to In progress before moving the ticket. Otherwise the ticket starts while the epic remains Ready; DKT-122 flags an unstarted epic with an active child run. The epic's explicit start stays gated. This records the start for mid-flight triage and the Release gate when the epic does start. Design and Exploration tickets may run during planning to settle gaps. An empty epic with a Release can start. The check runs after the pause, lead and producer-hold checks; it does not block an epic claim.

**Active work before epic start (DKT-122).** The epic detail shows a warning when an Inbox, Planning or Ready epic has a non-archived, open child with an active or parked lead run. It gives the total and up to five child IDs. It changes no status and never bypasses the start check.

- **Already started.** An epic In progress (or in Review) is never blocked: resuming its claim works. An epic that went back to Ready (released, or its lease expired with no producer hold) is starting again and is checked.
- **Ordinary tickets** are unchanged.

**Visible before choosing.** One readiness rule (`readinessOf`): an epic not yet started (Inbox, Planning or Ready) with unshaped tickets is `not_ready`; one In progress or in Review is `started_unshaped`; otherwise neither.

- **Pick next epic** (§5.38) adds `readiness` and a fourth fit, `not_ready`, decided after *being worked* and before *likely parks*: such an epic sits in its own group, "Not ready to start: N unshaped tickets" with each ticket linked, and is never Best next.
- **Epic cards** (`readiness`) and **the epic page** (`epic_readiness`) say the same in words; the page links each ticket with its status.
- **`get_digest`** adds `unshaped_epics` (at most 3) for epics already started: "started unshaped 1: - GF-1 started with 2 unshaped: GF-3, GF-5", a quiet flag for the producer. With a cursor, only epics whose own events, or their unshaped tickets' events, came after it.

**Budgets.** The text-only tool list stays under its 11,800 tokens (11,793, from 11,796): the new `known_gaps` field and the `set_status` and `update_item` sentences are paid for by trimming wording elsewhere. `epic_not_ready` joins the server instructions' error list; its message carries the ways forward, so `claim_lead`'s description doesn't repeat it.

### 5.42 Implementers report how they finished (decision 61; B78)

A synthetic version of the real case: an implementer merged and deployed its ticket, but one acceptance item (a check that needs a flag another ticket turns on) couldn't be done inside it. It parked waiting on that ticket and its session ended. Its run still said "PR open, CI running, reviewer running", and nobody upstream was told. `domain/exit-reports.ts` holds the rules; `shared/src/exit-report.ts` the shapes and words.

**Truthful summaries.** A run's `summary` is its "doing" line while it works. Once it parks, is released or ends, it says that, never an earlier line:

- **Parked:** `Parked: <reason>`, derived when the run is read (so a coordinator's park and older rows read right too); a park clears the stored line, and a resume clears it again, along with the park's exit report.
- **Ended:** written by every ending: `finish_run`'s own summary; `Released: <reason>`; `Closed RCP-14 as Done` (set_status), `Gave up the lead: <reason>`, `Ended: RCP-14 was canceled`; `Lease expired: the run stopped reporting`; `Ended: the owner released the lead claim`; `Finished: the owner approved the review`; `Ended: no signal after the Docket restart`; and after a coordinator's park runs out, `<coordinator>'s park ran out; waiting for the run to call`.
- **A partial exit leads:** `Finished partly: 2 items left · Parked: <reason>` (or `· Released: …`, `· <finish summary>`).

Every place that shows a run's line reads it from there: the item page's Lead and runs, cards, Work, Overview, Agents, `get_item`, `recovery_report` and the digest's run rows; `get_context` gains the exit below.

**Exit reports.** `park_run`, `release_lead` and `finish_run` take an optional `exit: { outcome: 'complete'|'partial', left?: [{ text, why, needs, item? }] }` (each text ≤ 300, at most 10 items; `partial` needs at least one, `complete` none; `item` must exist). It is stored on the run (`runs.exit_report`, migration 0029, JSON `{ outcome, left, via, at, seq }`, `seq` being the event that recorded it). Closing a ticket as Done through `set_status` records a complete exit (`via: 'done'`). A lead's `finish_run` without one succeeds with the warning `No exit report: pass exit, …`. No MCP tool was added; the text-only tool list stays within its budget (below).

**A partial exit goes back to the producer.**

- **The event.** A partial exit appends `run.finished_partly` (`data: { run_id, via, left, producer? }`, the named tickets among its objects).
- **Settled,** derived and never stored: the first event on the ticket after the exit's `seq`, by anyone but the run itself, that is an acceptance edit or a split (`moved`), a link from or to it (`linked`), a new lead (`started`), a question to the owner on it or its epic (`asked`), a note or owner note (`noted`), or the ticket moved to Done or canceled (`closed`). `Run.exit.settled` says how, when and by whom.
- **`get_digest`** adds `finished_partly` (at most 4 rows, first in the text): each lead run whose partial exit is the ticket's latest exit, the run parked or ended, and not settled. It is on every digest, with or without a cursor, until someone acts.
- **The relay** (§5.27) mails the producer: `run.finished_partly` from an agent is an immediate batch whose target is the newest lead run with a partial exit (live or ended), resolved through its recorded dispatch to the coordinator's Run, as for any other notice. The message is a pointer: "GF-12 finished partly in Docket: its implementer left items … Read them under Finished partly in get_digest, and resolve each …". With no dispatch it is recorded as undelivered.
- **The owner** sees "Finished partly: N items left" on the card (`WorkItem.finished_partly: { left, reasons }`, reasons in its tooltip) while it waits, and on the item page each item with its why, what would finish it and the named ticket, then "Settled: <how> (<who>)" once someone acts.
- **The next implementer** reads it in `get_context` (`finished_partly`), never cut: "finished partly: 1 item left by w3 (finish 10:40Z); settle each before closing as Done:".

**Done waits for the items.** An agent's `set_status done` is refused with `validation` (`details.reason: 'items_left'`, the items and `ways_forward`) while the ticket's latest partial exit is unsettled, unless the caller is the run that reported it. Move the items to the ticket that will do them (`move_acceptance` or a split), link that ticket, or ask the owner, then close (DKT-60 FR-111: the refusal never suggests removal; `ways_forward: ['move_acceptance', 'split', 'link', 'ask_owner']`). The owner may always close it, which settles it.

**Check before starting.** `docket-worker` checks each acceptance item against what its own ticket can do before implementing, and asks (the producer, known gaps, or moving the item) when one depends on another ticket's deploy, a flag, a cutover or an environment. `docket-planner` doesn't write such items, and `docket-producer` reads Finished partly in every digest.

**Budgets.** The `exit` field costs about 290 tokens across the three tools. The text-only tool list stays under its 11,800 (11,791, from 11,793) because `inputSchema` now also leaves out what validation already reports for values Docket, git or an encoder produce: an opaque ID's length limit (`objectId`, marked `x-docket-id` in the zod schema and stripped from what clients receive), the commit-SHA and base64 patterns, and a date's regex, which becomes `format: "date"`. Some descriptions are shorter too.

### 5.43 Open bugs hold back an epic's release (decision 64; B81)

Bugs found mid-epic are filed into the epic with no links. An epic already can't close while a ticket in it is open (§5.1), but its **release ticket** is an ordinary ticket: without this rule it could be finished, and the work shipped, while bugs were still open. `domain/finish-line.ts` holds the rule; `shared/src/finish-line.ts` the shapes and words.

**The finish line.** A ticket in the epic that depends on (is blocked by) another ticket in the epic, and that no other ticket in the epic depends on: in practice, the release ticket.

- Bugs and canceled tickets are never the finish line. A canceled ticket on either end of a link is ignored; a done dependent still counts, so the finish line stays put once the work behind it is done. A bug waiting on a ticket doesn't make that ticket "not last".
- Exactly one such ticket: that's it (`how: 'detected'`). Several, or none: **No finish line**, with the `candidates`, until the producer or the owner marks one.
- **Marking** (`items.finish_line` on the epic, migration 0030): `update_item finish_line` on the epic, or *Mark as finish line* on the epic page (`PATCH /api/items/:id` with `finish_line`). It must be a ticket in the epic that isn't a bug or canceled, else `validation`; `null` clears it. A mark wins over detection, and stops counting once its ticket leaves the epic, is canceled or becomes a bug. Activity records it.

**Every open bug in the epic holds the finish line,** implicitly, with no link. While any non-archived bug in the epic is open (not Done or canceled), the finish line can't move to Review or Done:

- `set_status done` and `submit_packet` are refused with **`bugs_open`** (409), `details: { epic, finish_line, open_bugs: [{ id, title, status }], ways_forward: ['fix', 'move', 'cancel'] }`. The message lists the bugs (five, then "and N more") and the three ways forward: fix it (Done); move it to another epic as a follow-up (`update_item epic`); or cancel it with a reason.
- The owner's review approving the finish line moves it back to In progress instead of Done, as with an epic's open tickets, saying which bugs are open; once they're settled its lead closes it.
- Bugs **outside** the epic don't count, and tickets that aren't the finish line are unaffected. A bug that's also a real dependency keeps its `blocks` links and blocks as before.

**Shipping without a bug is deliberate.** The bug leaves the epic: moved to another epic (Activity says "bug left GF-1 for GF-7, so it no longer holds GF-1's release") or canceled with a reason. Canceling a bug that is in an epic needs a `reason` from agents and the owner alike (the item page's Cancel asks for one). This fits triage: a triaged bug either goes to Ready in this epic, and then holds the release, or leaves it.

**Where it shows.**

- **The epic Map tab** (UI_SPEC §6.3.4): a **Bugs** column left of everything stacks the epic's bugs with no drawn link, with their status and no arrows; its header counts the open ones. A bug in the chain (a ticket waits on it, or it waits on one) stays in its wave with a "bug" marker. No arrows run from the Bugs column to the finish line: its card says **Finish line** and, while bugs are open, **Waiting on N bugs**. Hide implied links (decision 60) works on the arrows that remain. Work → Map and label pages are unchanged.
- **The epic page** names the finish line (or "No finish line") and links each open bug with its status, with the control to mark or clear it. **Epic cards** say "Finish line waiting on 2 bugs" or "No finish line · 1 bug open" while bugs are open; **Pick next epic** shows the same with the finish line's ID. Neither changes an epic's fit or Best next.
- **The finish line's page** says what holds it; **an open bug in an epic** says it holds that epic's release.
- **`get_context`** on the finish line adds `release_hold: { epic, open_bugs }`, right after the known gaps, never cut. **`get_digest`** adds `release_bugs` (at most 3 rows): each open epic with open bugs, its finish line (or none) and the bugs. With a cursor, only epics whose own events, their finish line's or their bugs' came after it.

**Budgets.** No MCP tool was added. `update_item` gains `finish_line`, paid for by trimming `get_digest`, `get_changes`, `declare_shared_changes` and `set_plan` wording: the text-only tool list is 11,791 of 11,800 tokens after merging B78 (which also trimmed `get_changes` and `get_digest`; this PR also shortens `get_item`). `bugs_open` joins the server instructions' error list.

### 5.44 Tickets agents create arrive shaped or ask for a planner (decision 65; B82)

**Shaped** means an outcome, at least one acceptance criterion and the shared changes declared (parts, or none). `domain/shaping.ts` holds the rule; `shared/src/shaping.ts` the shapes and words.

- **Creating.** `create_item shared` (part keys, or `'none'`) declares in the same write, through the same `declare` as `declare_shared_changes`: each key a `change`, a key that isn't registered registered with it. In a split the keys join the parts `split_from.also` carries; `'none'` with carried parts is `validation`.
- **Needs shaping.** When an agent's `create_item` (or split) leaves a Story, Task or Bug without all three, Docket stores who asked in `items.shaping` (migration 0031, JSON `{ asked_by: 'agent' | 'owner', by, at, note }`), written in the same transaction, so the ticket's version stays 1. An Epic is never marked, and neither is anything the owner creates. The ticket **needs shaping** while the column is set, it is in Inbox or Planning and not archived, and something is still missing: shaping it ends it without anyone clearing a flag. Every move to Ready (an agent's, the owner's, a label's, approving known gaps) clears the column.
- **Where it shows.** `ItemSummary.needs_shaping` (`{ missing, asked_by, by, at, note }`), so search rows, `get_item`, epic children and map cards carry it; it isn't one of the `fields` an agent can pick, to keep the tool list in budget. An epic's readiness (§5.41) marks each such ticket, and its words add "· Needs shaping: N". `get_digest` adds `needs_shaping` (at most 5, highest priority first, listed while paused too): the producer's queue for planners.
- **No gate.** Ready still needs only the declaration (decision 36) and approved known gaps (decision 58). The Ready gate's refusal lists everything missing (`details.missing`): agents hear "…then move it to Ready. It also has no outcome and no acceptance criteria."; the owner hears "GF-12 can't move to Ready: its shared changes aren't declared. It also has … Ask a planner to shape it, declare none if it changes no shared part, or give a reason to move it anyway." with `details.ask_planner`.
- **Ask a planner.** `PATCH /api/items/:id` with `request_shaping: { note? }` (≤ 500, never with `status`) sets `items.shaping` to the owner's request, on an Inbox or Planning Story, Task or Bug that still lacks something (else `validation`). Activity: "You asked a planner to shape GF-12 (no outcome and shared changes not declared): <note>", with Undo.

**Budgets.** The text-only tool list stays under 11,800 tokens: `create_item`'s `shared` and its sentence are paid for by trimming the `get_digest`, `search_items`, `get_item`, `declare_shared_changes` and `claim_lead` descriptions.

### 5.45 New work mid-epic, idle tickets and acknowledged problems (decision 62; B79)

Three gaps the owner found running epics with agents. `domain/midflight.ts` and `domain/idle.ts` hold the rules; `shared/src/midflight.ts` the shapes and words. No migration, and no MCP tool: everything is worked out on read from items, runs and events.

**Tickets added after an epic started.** An epic *started* when work on it began: the later of its first move to In progress (its first `item.status_changed` to `progress`, or its creation for an import) and its first ticket's. Until a ticket has started, nothing is mid-flight, so an old-style breakdown (claim the epic, then create its tickets) isn't new work. A ticket *joined* the epic at its `item.created` event, or at its latest `update_item epic` into it; one with neither (imported or seeded) never counts. One that joined after the epic started was **added mid-flight**; a split keeps its original's place, and canceled or archived tickets don't count. New tickets land in Inbox, as before, so one still in Inbox is **untriaged**. Nothing enters a running epic as Ready without triage: the producer triages.

- **Bugs:** the producer starts a short, read-only reproduction agent (a subagent, never an implementer) that confirms the bug, finds whether this epic's work caused it, and leaves the steps or a failing test, fixing nothing. Real and belonging here: the producer sets severity and moves it to Ready in this epic. Belonging elsewhere: it moves the bug there (a flaky test to the project's test-reliability epic). Not reproducible: it records that and asks the owner whether to close it.
- **Stories** add scope, so they need the owner: one structured question (decision 47's form): add it to this epic, defer it to a follow-up, or drop it.
- **Visible:** `get_digest` adds `untriaged_epics` (at most 3, listed first): "added mid-flight 1: - GF-1 added since this epic started: 2 untriaged: GF-9 bug, GF-10 story". Epic cards (`midflight`), the epic page (`epic_midflight`) and both maps (`WorkItem.added_midflight`, and the epic's own list on its Map tab) mark every ticket added mid-flight, triaged or not.
- **Done is refused** (`validation`, before the open-children check) while the epic holds untriaged tickets added mid-flight, listing them and how to triage each (`details: { reason, untriaged }`).
- **Skills:** `docket-producer` runs the triage loop; `docket-worker` files bugs it finds into Inbox with how to reproduce them, and doesn't fix them in its own ticket unless they block its acceptance; `docket-planner` knows the rule.

**Idle In progress tickets.** A ticket (never an epic) is **idle** when it is In progress, has no run that is open, parked or waiting for input, and has had no work event by an agent or the owner for `IDLE_AFTER_DAYS` (3). A work event is a substantive item, run, note, plan, evidence, question, decision or review action. Docket bookkeeping never renews activity, regardless of actor attribution: radar and overlap events, radar-generated owner notes, discovered branches, problem acknowledgements, stale packets, rejected claims, detected drift, automatic holds, wait and run activity flags, partial-exit notices, service restarts and sync ingestion. A later work event or live run makes it live again. The work map's `last_activity_at` and wait activity checks use this same work-event predicate; digest cursors still report every change, including bookkeeping.

- **One owner problem**, `idle_ticket:<id>`: "GF-1 is In progress but nobody has worked on it since Nov 20", with the ways forward. `POST /api/items/:id/idle` (`items.settleIdle`, undoable) moves it to Ready, Planning (clearing a known-gaps approval) or Inbox, cancels it (the owner's cancel, reason "idle since ..."), or clears its branches (every reported branch marked not active, as B45's *Not an active branch*, and the discovered one forgotten, clearing their findings). It is refused with `conflict` once a run is open again.
- **No conflicts against it.** The radar's in-flight items leave idle tickets out (`inFlightItems`, also for B76's host request), so their branches aren't checked; a claim's overlap check (`inFlightFor` with `now`) doesn't count them as in flight. Each sweep (`idleOnce`) clears radar findings and undecided or Docket-decided overlaps already open against an idle ticket, with `radar.cleared` or `overlap.decided` on both tickets saying why ("No longer heading for a conflict with GF-1: the other ticket is idle"), and removes a sequence Docket added for such a pair. The radar never clears them itself (an idle ticket counts as changed in `recordRadar`), so the reason is always recorded. Owner-decided overlaps stay.

**Acknowledged problems aren't open.** Acknowledging still takes a problem off Needs you (decision 37). Now the item and epic banner don't count it under "n open problems" either: acknowledged problems fold into one quiet line, "You acknowledged N problems", that expands to show them, and the Work filter *Has problems* leaves them out. One comes back as open only under decision 37's rules: a material change (another kind, a branch or a fact the acknowledgement didn't cover) or a new proposed resolution.

**Budgets.** The text-only tool list is unchanged: no tool, input field or description changed, and `untriaged_epics` is output only. The digest stays within `DIGEST_MAX_CHARS`.
### 5.46 Skills keep a core and load references on demand (decision 66; B83)

**Why.** Two size budgets were full: `docket-worker` at 4,799 of its 4,800-token cap (decision 40) and the text-only tool list at 11,796 of 11,800. Every new rule forced trims elsewhere.

- **Layout.** A skill is `SKILL.md`, the core every run needs, plus optional `references/<topic>.md` files with the rare paths: recovery and stale state, exit reports, shared-changes detail, epic readiness, the status moves, takeovers and so on. Each reference starts with two gate lines, `**Read when:** …` and `**Don't read when:** …`, and the core ends with a **References** table listing every reference with the same two gates. An agent reads a reference only when its gate says so. A skill small enough to read whole has no references and no table. **A gate never hides a safety rule:** "never" rules stay in the core.
- **The lint** (`server/tests/contract/skills-lint.test.ts`): every `SKILL.md` stays within 500 lines and 4,800 tokens, and after the split within 3,600 (headroom); every reference within 300 lines and 3,000 tokens, with both gate lines, no frontmatter, listed in its skill's table with the same gates, and every table entry exists; the tool, field and enum name checks cover references; the project-agnostic checks cover the delivery and producer references; and each core keeps a listed set of its safety rules.
- **Agent files.** Each reference is an agent file keyed `skill:<name>--<topic>` (the stored key already allows `a-z0-9-`, so no migration; a skill or topic name never holds `--`). The bundled loader reads `references/*.md` next to each `SKILL.md`. A reference has versions, edits, proposals and drift like any skill, is listed right after its skill and named `docket-worker/references/exit-reports.md`. **A reference the image no longer ships is retired:** its bundled layer loses its current version, so it stops being listed and installed (an owner's edit of it stays in effect); shipping it again adds a new version. Skills themselves keep their bundled layer, as before.
- **Install, update and uninstall.** Installs write references to `.claude/skills/<name>/references/<topic>.md` (or `.codex/…`) with a manifest entry each. The install step (bash and PowerShell), which `docket-update` also runs, compares the manifest already there with the new one: a reference the old one recorded and the new one doesn't list is removed while it matches its recorded hash, with its `references/` folder once empty, and an edited one is kept and reported. `docket-update` hashes references, plans one Docket no longer ships as `removed` (or `kept` when edited locally), and counts it as a change. A push install does the same through the push-root guard (`removeRecordedFile`). Uninstall removes each skill's empty `references/` folder before the skill folder.
- **Reports and drift.** `docket-check` reports a reference only when it differs (with its text), so a typical claim stays as small as before; Docket reads a reference left out of an agent's report as unchanged, and only the push check and the copy-paste check command record one as missing. `claim_lead.instructions.files` and the check's cap go from 20 to 60, and `POST /agent/update` takes up to 128 files. The main-branch manifest the host helper reads (decision 56, B76) already accepts these keys and up to 200 files.
- **Tool descriptions.** Long explanations moved out of 44 tool descriptions into skill references, each description keeping what the tool does, its key fields and a pointer ("Details: docket-worker reference shared-parts."). Validation is unchanged. The text-only list is 10,492 tokens (from 11,796) and the structured list 14,069 (from 15,373); the budget stays 11,800. The `get_agent_files` listing budget went from 300 to 720 (595 measured with 25 files), then to 760 when six DKT-82 planning references raised the 37-file listing to 902 tokens (912 with the 20% test margin).

**Budgets.** Cores after the split: `docket-worker` 3,451 (from 4,799), `docket-coordinator` 3,028 (from 4,788), `docket-producer` 3,022 (from 3,074), `docket-planner` 2,433 (from 2,950), `docket-delivery` 2,137 (from 2,089, for its table), `docket-review-packet` and `docket-lead-subagents` unchanged with no references. 16 references, the largest 1,107 tokens.

### 5.47 Ticket types and the mandatory Release (owner decision 67; B84)

**Types.** An item is Epic, Exploration, Design, Implementation, Bug or Release. Design includes documentation. A spike meant to learn is Exploration; a spike whose code will remain is Implementation. Exploration may run before its epic is Ready, needs no shared-changes declaration or PR, and closes with written findings and a recommendation linked to the tickets that use them. The blocker type tells a dependent what it waits for: Exploration's findings to shape or start, Design before building, Implementation or Bug before starting, and another epic's Release before its dependent epic starts. An epic link is summary only.

**Release.** Creating an epic creates exactly one `Release <epic title>` ticket in the same write. It is part of shaping and the epic cannot start while its Release is in Inbox or Planning. The Release may be renamed but cannot be separately canceled, archived, moved out or retyped while the epic is open. It automatically waits for every other ticket in the epic, including bugs and tickets added later, without persisted links. A ticket moved out or canceled with a reason stops holding it. Review and Done are refused with `release_gates` until every other ticket is Done, canceled or moved out, every bug is closed, known gaps and partial exits are settled, and the Release's own steps and checks are done. A fully approved packet settles a single partial-exit item explicitly assigned back to that Release; partial exits assigned elsewhere still hold it. The refusal names each remaining gate. Done on Release closes the epic in the same write. The Map places it alone in the last column, after the Bugs column and waves, with no artificial arrows.

**Rollout.** An intermediate deploy, data cutover or flag change in a shared environment that other work depends on is its own Implementation ticket marked `rollout`, linked from dependents and marked on the Map. A Release means the epic's outcome reaches real users. Two such releases mean two epics.

**Migration and import.** Migration 0032 rebuilds `items` for the six types, adds `type_info`, `rollout` and `findings_md`, and changes Story and Task to Implementation with an inferred mark and original type. At startup, each existing open epic without a Release gets one: an explicitly marked or uniquely titled release ticket is converted; a clear absence gets a generated ticket; ambiguous candidates cause a generated Release marked Needs shaping for the producer. Jira imports keep their original type as a reference, map Story and Task to inferred Implementation, and create the Release for each open imported epic. Tools temporarily accept Story and Task, store Implementation and report the conversion. The digest and UI count inferred types so producers can correct them.

**Surfaces.** Create and edit, Work filters, the epic page, Map, Pick next epic, daily brief, importer and Help name the types and Release. Type icons and the rollout marker use words or shapes as well as colour. The planner, producer and worker skills keep the new detail in B83 reference files with explicit reading gates.

### 5.48 The default workflow's guardrails, slice 1 (DKT-60; owner decision 69)

The rules Docket's default workflow says a project "may not override" are enforced here, not left to prose (DKT-60 spec FR-101–FR-115; DKT-57 guardrails.md; MCP_SPEC §5.17). The contract (DKT-63) landed first, switched off: each field below answers `unavailable` "<field> is not available yet" and changes nothing until the ticket that owns its rule lands (DKT-65 switches and Problems, DKT-66 review items and commitless packets, DKT-67 the acceptance snapshot, DKT-68 the producer).

**Workflow switches.** Three owner settings live in a fixed `## Switches` block of the project's saved Workflow notes: `Ready authority` (owner\|producer\|planners), `Solo mode` (off\|on) and `Epic run cap` (1–20). One parser (`shared/src/workflow-switches.ts`) serves the server (`server/src/domain/workflow-switches.ts` resolves it for a project), the Workflow notes editor and the tests, and returns each switch with its source:
- only lines under the first `## Switches` heading count, up to the next heading; keys match without regard to case; unknown keys are ignored; the first line for a key wins;
- no notes, or only whitespace: owner, off, and `DOCKET_EPIC_RUN_CAP` (default 4) — the "owner-only defaults";
- notes without the block: Docket's default, producer, off, 4; at startup such a project gets one proposal adding the block (DKT-65);
- a key missing from the block: Docket's default for that key;
- a value it can't read: the strict default (owner, off, 4), and the owner Problem `workflow_switch_unreadable` naming the line.

Only the owner saves Workflow notes (agents propose, §5.19), so a switch is owner authority and a pending proposal changes nothing. `get_context` prints `rules: <switches and source>` in its always-kept header (`rules: Workflow notes v3 · Ready by producer · solo off · epic run cap 4`; `rules: none · owner-only defaults apply`), and the Workflow notes editor shows the same line (UI_SPEC §6.7b).

**No Workflow notes.** A project with no non-empty notes and a ticket Ready or In progress raises the owner Problem `workflow_missing` (`item_id: null`): a Problems row with *Open Workflow notes*, a digest problems row and owner row, and a warning in the install dialog. An acknowledgement holds until the notes become empty again; saving notes clears it. Deleted and archived projects are skipped.

**Human review items stay put.** `hr_items.kind` is `release_accept` on an existing Release accept item. DKT-146 removes automatic creation: a Release with no declared review item has none and may close without a packet. At startup, Docket still marks an existing item with accept-or-defer wording as `release_accept`, preserving its protection without adding one. An agent's `update_human_review` `remove` or `text` is refused with `review_item_protected` (403) when the item is that accept item, existed when its ticket moved to Ready (any Ready move, from `item.status_changed` events), or was added by the owner; an agent may still change an item it declared itself before Ready, matched by client and label. `move_to_check: { check, reason }` files a `review_moves` row instead (event `review_move.filed`), shown on Needs you; the owner approves it (the item removed as the owner and `check` added as a pending agent check, one undoable write), keeps it, or approves every pending move in a project at once (`review_move.decided` per move). It is refused for the accept item.

DKT-66 details: "existed at a Ready move" compares the item's `human_review.declared` event with the Ready events by sequence (by time for an item with no such event, such as an imported one). Failing an item with the exact text, the startup step marks the first one that already asks to accept or defer (a Release's own wording, "Accept or defer the pilot Release after DKT-9"). It doesn't bring back an accept item the owner removed (a not-undone owner `human_review.removed` with `kind: release_accept`). `move_to_check` is refused for an item in the open packet, a decided one, one in an earlier round (`validation`), and while the item already has a pending move (`conflict`). Approve adds the check as the owner (`added_by: owner`, state `todo`), records the move, then removes the item, so undo restores all three; the owner removing the item by hand settles its pending move as kept. *Approve all* skips a listed move decided since the page loaded and refuses one from another project. Pending moves join `GET /api/needs-you` and the shell's for-you count through `services.ts`.

**DKT-146 review policy.** Declare human review only for substantial UI change, a relatively complex feature, or a risk the owner must judge personally, in that tie-break order. Each has use and don't-use guidance in the Workflow starter and producer reference. Ticket count alone is not a reason. `submit_packet` validates that `how[0]` names a verify target URL or document version, rejects the production URL from the server's configured hosts and port, and on a Release requires the first step to name `docket-dev`, its URL and candidate version. `docket-deploy stage` uses the existing backup, dev restore and smoke stages, then exits before the production swap; it refuses `devStage: skip`. Production is updated only after owner acceptance, through the owner's Update button or an authorized producer deploy.

**Acceptance set at Ready.** Every move from Planning to Ready, by anyone, stores `items.ready_acceptance`. An agent's `update_item` (or `apply_batch` operation, which then refuses the whole batch) that drops or rewords a stored line is refused with `acceptance_protected` (400), comparing without regard to case, spacing and trailing punctuation; adding and reordering pass. Owner edits are free and replace the snapshot; going back to Planning keeps it unless the owner moved the ticket. `update_item { move_acceptance: { lines, to } }` moves lines and their snapshot to another open ticket in the project and settles a matching partial exit as `moved`; a split carries the moved lines' snapshot; a partial exit naming snapshot lines isn't settled by a note alone.

**The producer doesn't implement.** `update_item { id: <epic>, producer }` records `items.producer`, `producer_at` and `producer_session` (event `item.producer_recorded`). An agent may set it while empty, when it names itself again, or once the recorded producer's session is silent past the producer grace; otherwise `conflict` names the current producer. The owner sets or clears it with `PATCH /api/items/:id` `producer`. Fallbacks when unset: the label of an open lead run on the epic, then the newest `producer` on runs of its tickets. With solo mode off, `claim_lead` on a ticket that isn't an Epic or Release is refused with `producer_cannot_lead` (403, writing `claim.rejected`) when the claimant is the producer of any open epic in the project, by label (normalising case, `-` and `_`) or by naming itself as its own `producer`. A claim from the recorded producer's session under another label is allowed, its `claim.granted` carries `producer_session: true`, and the digest gives the owner a row. The owner's claims and unlabelled claims are never checked.

**Commitless packets.** `submit_packet` takes `built_from_documents: [{ name, version }]` instead of `built_from_commit` for a Design or Exploration ticket, or a Release whose epic changed no code; `packets.built_from_documents` stores each `{name, version, document_version_id}`, and the packet screen lists them. Commit packets are unchanged. Each named version is looked up on the ticket, then its epic, then (for a Release) another ticket in the epic: an unknown name or version is `not_found` naming the versions there are, the same name and version on two of the epic's tickets is `validation`. "Changed no code" means no commit reported on the epic or any ticket in it. No commit is recorded for the packet, and a commit reported on the ticket afterwards marks it out of date ("built from documents").

**Migration 0037** adds the columns and `review_moves` with `ALTER TABLE` only: the two new checks (`hr_items_kind`, `items_producer`) are column constraints, so neither `items` nor its search and producer-hold triggers are rebuilt. No rows change.

### 5.49 The default workflow, slices 2 to 4 (DKT-60; owner decision 71)

Onboarding modes, the readiness gate before Ready, and the epic's record of how it went (DKT-60 spec FR-201–FR-209, FR-303–FR-308, FR-401–FR-409; DKT-55 planning-pipeline.md, DKT-56 onboarding-modes.md, DKT-57 guardrails.md and feedback-loop.md; MCP_SPEC §5.18). No tool is added. The contract (DKT-73: fields, codes, routes, enums and lists) and the data (DKT-81: one migration, config and UI_SPEC) landed first, switched off: each field answers `unavailable` "<field> is not available yet" and changes nothing, and each new owner route answers `501`, until the ticket that owns its rule lands (DKT-74 to DKT-78 onboarding, DKT-83 readiness, DKT-88 mid-flight, DKT-89 postmortem, DKT-90 relayed decisions, DKT-91 admission).

**The kit's templates.** `template:workflow` (the default Workflow notes, "Workflow (Docket default 1.0)"), `template:constitution` (the starter, "starter 1.0.0"), `template:agents-paragraph` and `template:reconciliation` are bundled agent files of kind `template` (`AGENT_FILE_KEY_RE` and the `agent_files` key check accept exactly these four). The owner edits them as the default on Agent files; they are never installed, drift-checked or proposed. Notes whose first line is "Workflow (Docket default X)" are based on default X (`notesDefaultVersion`); each notes version records the default it was based on.

**Onboarding modes.** `onboard_project` returns `kit` (the default versions, the project's notes version, its own agent-file copies). `finish_onboarding` takes `kit { mode, signals, constitution_path, inputs? }` (`onboardingKitInputSchema`): any workflow material makes the project `existing`, otherwise `fresh`; in existing mode the server creates the reconciliation Design ticket (fixed text from `template:reconciliation`, standalone, priority 1, in Planning) and stores its ID on the session (`OnboardingSession.kit`). DKT-77 built it (`domain/reconciliation.ts`): the kit is stored on the session's `onboarding.finished` event (`data.kit`, with `reconciliation_item_id`), and `OnboardingSession.kit` adds the session's `kit-constitution.md` and `kit-agents-paragraph.md` documents and the time of `onboarding.kit_approved`. The ticket is written as Docket (`docket`, so its creator never readies it) from the template's sections: title, outcome, description (the inventory as `path · kind · version` lines, the default versions it compares against and `Source: onboarding <session>`), the five acceptance lines, three agent checks, the human review "Decide each proposal in `reconciliation.md`", `shared: none`, and the `reconciliation.md` skeleton as its planning document. Its `item.created` event carries `data.reconciliation` (`onboarding` or `upgrade`); a project with an open one keeps it rather than get a second. The Transition section (DKT-56 §3.2, about 500 characters, or a compact form of about 230 when the notes are nearly full) naming the ticket is added to the session's pending notes proposal; notes with no room for it are `validation` and the finish is undone. **On upgrade,** a one-time startup step gives each live project whose notes are non-empty and not based on a default (no `default_version`, and no "Workflow (Docket default X)" title line at run time) its ticket in Planning, where the owner's Planning queue on Needs you lists it first; a project that ever had one, and one with empty notes, gets none. The onboarding guide carries the three default texts (§5.20), so `onboard_project`'s budget row is 10,000 (MCP_SPEC §3.2). The review card's *Approve and install* is `POST /api/onboarding/:id/kit` `{ mode?, constitution?, agents_paragraph? }`: it approves the notes proposal, records the project's `workflow_mode`, `kit_approved_at` and `constitution_path`, readies the reconciliation ticket as the owner (event `onboarding.kit_approved`), and returns the install prefill with `seeds`. A mode switch is allowed before approval only. Not undoable. `POST /api/installs` takes `seeds: { constitution?: { path, content }, agents_paragraph?: { content } }`: the constitution is written only if its file is absent, the paragraph only if the file has no text outside the Docket markers, for push and command installs; seeds are kept out of the manifest, drift and `docket-update`. **Built (DKT-78; `domain/onboarding-kit.ts`):** owner only, on a finished session whose agent reported a kit (else `validation`; in progress is `conflict`). A `mode` that differs from the reported one is the card's *Treat as fresh* / *Treat as existing*, applied in the same write as the approval: to existing, Docket creates the reconciliation ticket (or keeps an open one) and adds the Transition section to the pending notes proposal; to fresh, it cancels the ticket this onboarding made (its description names the session; another one is left with a warning) and removes the section. Then the pending notes proposal is approved (saved notes lift the default's owner-only switches), the project's three fields are set, and the ticket in Planning is moved to Ready by the owner (a refusal leaves it in Planning with a warning). The owner's `constitution` and `agents_paragraph` edits are saved as new versions of the session's kit documents and become the seeds; the seeds are the constitution (at `constitution_path`, when a constitution document or edit exists) and the paragraph. `onboarding.kit_approved` records `mode`, `switched_from`, `reconciliation_item_id` and `proposal_id`, and `OnboardingSession.kit` reads its mode, ticket and time. After approval a different `mode` is `conflict` (no switch), and the same call writes nothing and returns the prefill again. *Mark reviewed* never approves a kit. `GET /api/documents/:versionId/content` also takes a document ID and serves its latest version (the card previews the kit documents). **Seeds** (`installs.ts`, `install-scripts.ts`): checked before anything is prepared (a constitution path must be a plain repo-relative `.md` path outside `.claude`, `.codex`, `.agents` and `.git`, and not an instructions file; a paragraph may not hold a Docket marker; else `validation`). The constitution goes with the install's first client, the paragraph with each client's instructions file. Push writes the constitution only where no file is (listed `created`, or `unchanged` with "it exists"), and puts the paragraph above the merged section only when the file was absent, empty or held nothing but the section, never into a new CLAUDE.md that imports AGENTS.md. A command install keeps its seeds on the first client's `install.recorded` (`command_issued`) event; the bundle carries `seeds.txt`, `seed/<path>` and `seed-paragraph.md`, and the install step applies the same rules (step 3c and step 4). The constitution file ends with one newline. Neither seed is in the manifest, so the check, drift and `docket-update` never see them, and an install without seeds is unchanged.

**No notes, and a newer default.** A project without notes of its own gets Docket's default notes in `get_context` (`workflow.source: 'default'`, labelled), with the switches held at owner-only until the kit is approved; the digest's `workflow` line says so, Agent files shows "Using Docket's default 1.0" (`GET /api/projects/:key/workflow` `source`), and the install dialog warns (`GET /api/install-state` `workflow: none|default|project`). When the default is newer than the one the notes were based on, Agent files shows "the default changed" with *Compare* (`default_changed`) and the digest gives the producer `workflow_default_update`. **Built (DKT-75):** `get_context` takes `effectiveNotes` (`source`, `default_version`; a cut or left-out default is marked `workflow notes Docket default 1.0`), and `rules:` reads `Docket default 1.0 (no notes of its own) · owner-only until the kit is approved · Ready by owner · solo off · epic run cap 4`: the default's own switches never apply until saved notes do. Every notes save and approved notes proposal records `default_version` from the title line ("Workflow (Docket default 1.0)", a suffix allowed); a rewrite under another title records null. Versions compare part by part (1.10 > 1.9). The digest's `workflow` (full snapshots) says the project has no notes and agents use the default, or that its notes aren't based on the default with the reconciliation ticket (`type_info.kind: 'reconciliation'`, else the template's title; "no reconciliation ticket yet"); `workflow_default_update` names a newer default notes text and a newer starter constitution. The starter comes from the git source's `constitution` record (§5.35), read-only from main, and says nothing without fresh facts. `GET /api/projects/:key/workflow` adds `reconciliation` and `constitution { path, based_on, current, changed }`; `GET /api/install-state?project=` fills `workflow`. `get_agent_files` gives the default text as the notes in effect (`source: default`). `propose_agent_file_change` refuses a `template:` key in the service too. An existing project's Transition section that outlives its Done reconciliation ticket raises the owner Problem `workflow_transition_stale` (`workflow_transition_stale:<KEY>:v<notes version>:<ticket>`, the ticket in `related`; acknowledging it holds until the notes change).

**Ready.** With `Ready authority: owner` (and for a project with no notes), an agent's move from Planning to Ready is refused with `ready_owner_only` (403). With `producer` or `planners`, it needs the ticket's newest readiness result to be `pass`, newer than its last change to outcome, acceptance, type, known gaps or shared declaration, and recorded by a label other than both its creator and the mover; otherwise `readiness_unchecked` (400) with `why` (`missing`, `gaps`, `stale`, `same_actor`). A current result must also come from a session other than the creator's and mover's. When a verifier records under a child run, that run must belong to its own session, distinct from the producer lead's session. Session fingerprints in new creation and readiness events make this comparison without storing raw session IDs or adding a migration; an earlier result without session provenance needs a fresh check before an agent moves a ticket to Ready. Older creation events retain the label check when their session is unavailable. `add_note { readiness: 'pass'|'gaps', tickets? }` records a result; it must be labelled, and on an epic `tickets` stores one result per named ticket at its current version while the note stays the readable summary. No switch turns the check off; the owner's moves are never checked. A ticket added mid-flight and readied by the label that created it shows in the digest owner section (`self_readied`), as a Needs you card (`self_readied` rows: *Acknowledge*, *Back to Planning*, *Cancel*) and on the epic page, until the owner acknowledges it with `POST /api/items/:id/self-ready/acknowledge` (undoable; event `item.self_ready_acknowledged`). It never blocks a claim. The flag is worked out from events (the agent label on `item.created` equals the one on the newest move to Ready; an owner create or move never flags) and drops when the owner acknowledges it, or while the ticket is back in Inbox or Planning; undoing the acknowledgement brings it back (DKT-88). An agent's `create_item` into a started epic is stored in Inbox, and the reply says so.

**Mid-flight reasons.** `update_item { midflight_reason, midflight_note }` sets why a ticket joined its epic after it started: `known_gap`, `new_scope`, `external`, `planning_miss` or `defect` (`shared/src/postmortem.ts` `MIDFLIGHT_REASON_GUIDANCE`, each with "use when" and "don't use when", and `MIDFLIGHT_TIE_BREAK`: owner decision → `new_scope`, earlier record → `known_gap`, outside cause after planning → `external`, right criteria → `defect`, otherwise `planning_miss`). The note is required; `known_gap` must cite the earlier record and `new_scope` needs an owner decision or owner-created ticket. Until one is set, a `coverage-gap` Bug defaults to `planning_miss` and a ticket whose description or outcome contains the text of an owner-approved known gap on its epic or a ticket in it defaults to `known_gap`, each shown as a default for the producer to confirm; a default counts as a reason. The owner corrects a reason with `PATCH /api/items/:id`, recorded as an event (`item.midflight_reason_set`, `data.correction: true` when it changes an existing reason, so corrections can be counted). `domain/midflight.ts` holds the rules (DKT-88); the epic page, its Map tab and `get_context` show each reason. The Release gate `midflight_unclassified` refuses Review or Done while a mid-flight ticket has no reason.

**The postmortem.** `update_item { id: <epic>, postmortem: { lessons?, answers? } }` (`epicPostmortemInputSchema`) stores the epic's postmortem as rows (`epic_postmortems`, `epic_lessons`; event `item.postmortem_set`). Docket fills in the mid-flight summary, the coverage-gap count and other signals from the record. Up to 5 lessons, each `{ text (≤ 400), cause_step, tags? (≤ 3), evidence?, route: note|project, proposal_id? }`, with `LESSON_CAUSE_STEPS`, `LESSON_TAGS` and `LESSON_ROUTES` carrying use when and don't use when; `other` needs a sentence saying why, and `project` needs this project's proposal. Each planning miss is answered by a lesson or a reason. The Release gate `postmortem_incomplete` refuses Review or Done until the postmortem is set and complete; an empty postmortem passes without planning misses. Editable until the epic closes, then owner only (`PATCH /api/items/:id` `postmortem`). A lesson citing an earlier epic shows as recurring. `domain/postmortem.ts` holds the rules (DKT-89): each set replaces the whole postmortem (lessons are rows at positions 1-5) in one undoable event without changing the epic's version. `midflight_summary` stores `{counts: {<reason>|none: n}, planning_misses: [{item, note}]}` from the live mid-flight record (kept as stored once the epic is no longer started); `coverage_gap_count` counts the epic's non-canceled Bugs labelled `coverage-gap`; `signals` is a flat map of the non-zero counts on the epic and its tickets: `refusals.<kind>` (refused lead claims, by the kind their event records: `lead_held`, `producer_cannot_lead`, `seam_conflict`…), `partial_exits`, `readiness_reruns` (results beyond the first per ticket), `parked_hours` (each park until its run resumed or ended) and `send_backs` (owner reviews with a changes verdict). A planning miss is covered when a lesson's evidence names it or an answer gives a reason or an existing lesson; the gate reads the live planning misses, so a ticket that becomes one after the postmortem was written holds the Release until it is answered. `other` needs the text to say why no listed step fits (it must contain "because", "since", "none of", "doesn't fit" or similar). A `project` lesson's `proposal_id` is an agent-file proposal (`afp_…`) or an amendment ticket in the epic's project; its state is read live (pending, approved, declined, or the ticket's status). The gate applies to every Release, including those of epics started before it shipped.

**Relayed decisions and admission.** `publish_decision { provenance: 'relayed', relayed_from (≤ 200) }` records an owner instruction an agent passed on: it goes to the owner's decision cards whatever its scope ("Relayed owner instruction: is this what you said?"), shows `(relayed, unconfirmed)` in `get_context` and `list_decisions` until confirmed, gets an owner digest row (`relayed_decision`) after 24 hours, and never unlocks a protected action. The per-epic run cap is the `Epic run cap` switch, else `DOCKET_EPIC_RUN_CAP` (4), counting active runs; every digest carries one `admission:` line naming each limit's source.

**Data** (DKT-81's migration): `projects.workflow_mode`, `kit_approved_at`, `constitution_path`; `project_workflows.default_version` (backfilled from the title line); the widened `agent_files` key check; per-ticket readiness results; `items.midflight_reason`, `midflight_note`; `epic_postmortems`; `epic_lessons`; decision `provenance`, `relayed_from`.

**Tool list.** The fields and their copy measured +242 text-only (12,136 → 12,378) and +274 structured (16,310 → 16,584); `finish_onboarding.kit` and `update_item.postmortem` are lean in the list (the service checks their full shapes), and the caps rose by exactly the measured amount (decision 70).

### 5.50 Updating Docket from its UI (DKT-100; owner decision 72)

The owner updates a local Docket to a newer release from its UI. A **host updater** the owner installs (`tools/docket-deploy serve`, like docket-sync and docket-relay) does the work: it backs up, proves the release on a dev copy, swaps the container and rolls back on failure. Docket only records the owner's request and shows the updater's reports. The container gets no Docker socket, no host mount and no command channel, and Docket starts no agent and messages none (constitution I).

**Routes** (`shared/src/api/updater.ts`, `server/src/domain/updater.ts`; all behind `/api`'s guards):
- `GET /api/updater` → `{running, newest, available, check, updater, request, attempt, history, census}`: the running version (`APP_VERSION`), every reported release still newer than it (newest first), the last release check, the updater's presence (`connected` while its last report is under 3 minutes old, `last_seen_at`, version, host), the pending request (`state: pending|expired`), the current or last attempt, every attempt in newest-first history, and the runs census. Settings → Updates and the Update notice read it.
- `POST /api/updater/request` `{version, when: quiet|now}` (default `quiet`): **the owner's browser only**. A request made with no browser headers (`via: script`, decision 32) is `forbidden`. `conflict` while a request waits or an attempt runs; `validation` for a version the updater didn't report, or one not newer than the running version (no downgrade: a rollback is the only way back). It stores the request (`upd_…`, expiring after 10 minutes) and writes `update.requested` with `via: browser`.
- `POST /api/updater/cancel` `{}`: withdraws a request the updater hasn't started, or clears an expired one, with `update.canceled`; `conflict` once the attempt has started or when there is nothing to cancel.
- `POST /api/updater/acknowledge` `{}`: dismisses a finished attempt that didn't update (bookkeeping, no event); `conflict` otherwise. The failure stays on the notice until then (FR-026).
- `GET /api/updater/next` → `{running, request, census}`: the updater's poll. `request` is the pending request, or null when there is none or it expired.
- `POST /api/updater/report` `{updater: {version, host}, available?, check?, attempt_id?, version?, from_version?, requested_by?, requested_at?, reported_at?, when?, seq?, stage?, state?, detail?, outcome?, restore_point?, runs_ended?, parked_kept?}`: every report records presence; `available` and `check` replace the stored release check; an attempt report names the request it runs (`attempt_id` is the request ID) with `version`, `seq`, `stage` (`wait_quiet`, `verify`, `gates`, `backup`, `dev_copy`, `pull`, `swap`, `readback`, `rollback`) and `state` (`running`, `passed`, `failed`, `skipped`, `held`); `outcome` (`updated`, `held`, `rolled_back`, `rollback_failed`) ends it. The updater sends one at least every minute while it runs, so presence stays current.

**Lifecycle.** A request is pending until the updater's first report for it, which turns it into the attempt (the request is then gone and can't be canceled). A request no updater starts within 10 minutes is shown `expired`, `/next` stops serving it, and nothing changes; a new request replaces it (FR-027). One request or running attempt at a time; an attempt with no report for an hour counts as `stalled` and no longer blocks a request.

**Idempotent reports.** A report whose `attempt_id` and `seq` are already recorded, or a second outcome for a finished attempt, changes nothing and answers `recorded: false`. Every stage is kept in `seq` order, without a cap. The final report writes **one** `update.finished` as the system (the updater's report, not the owner's action) with the outcome, failing stage and reason, restore point, the runs the restart ended and whether every parked run was kept (FR-029). A rollback restores Docket's database to before the request, so the updater's state file keeps every attempt and re-reports missing records in order, including the requester, source and target versions, request and stage times, stages and outcome. Docket upserts by attempt ID and sequence; replay records `update.finished` once for each restored attempt (SC-005).

**Census.** `{open, open_total, parked, parked_total}`: open runs (`open`, `needs_input`) and parked runs, each with ticket, title, label and client, at most 50 listed per half. Open runs hold "Update when quiet" (the updater waits up to its quiet wait, then reports `held`); "Update now" proceeds and open runs continue with the same run after the restart (decision 41). Parked runs never block (FR-028).

**Storage, no migration.** `settings` keys `updater.request`, `updater.attempt` (the current or last attempt), `updater.history` (every attempt, without a cap) and `updater.available` (the last release check), and a `sync_sources` row `updater` for presence. A request records `requested_by: owner` and `from_version`; the attempt and history keep both, including after rollback replay. Stage reports, presence, the release check and acknowledgement are bookkeeping with no event, like the sync status; the progress view polls `GET /api/updater` while an attempt runs. No secret is stored: every report is checked like any write (`validation` "Looks like a secret").

**Events.** `update.requested`, `update.canceled` and `update.finished` are **quiet** (an unfiltered wait doesn't wake for them), are not work on a ticket in Activity, and invalidate the `updater` query family (Settings → Updates and the notice).

**Trust.** In local trust "browser only" can be imitated by any local process (decision 32); that is accepted because the updater applies only a published release newer than the running one whose image digest matches its `release.json`. In protected mode the updater has no session and reports `needs_local_trust`, like the other helpers, until DKT-21 brings the host-helper credential.

**Host install (DKT-107, FR-021).** The owner installs the updater outside the container. On Windows it is a per-user, limited Scheduled Task at logon, copied to `%LOCALAPPDATA%\docket-updater`; on Linux it is a systemd service under a user in the `docker` group. Both restart on failure, log on the host, copy a source host config to an owned installed config and state directory, stop cooperatively, and can be verified and removed without killing a process. Identical repeat installs are no-ops; changed settings replace only an owned installation. Uninstall removes the owned executable, config and state, but keeps the documented logs and any source config outside the installation. The updater does not self-update. The container receives no Docker socket.

**No MCP change.** The updater uses `/api` routes; no tool, field or tool-list token is added.

## 6. MCP tool contract

**Overview only.** [MCP_SPEC.md](MCP_SPEC.md) is authoritative for the server instructions, every tool's description text, input and output schemas, error messages and worked flows. It defines 51 tools (`get_digest` from decision 40 and `propose_resolution` from decision 37 bring it from 48; 38, plus `get_step` from decision 33, plus `get_agent_files` and `propose_agent_file_change` from decision 30, `onboard_project` and `finish_onboarding` from decision 31, `apply_batch` from decision 34, and `declare_shared_changes`, `list_shared_parts`, `take_lease` and `release_lease` from decision 36), and one prompt (`onboard`), including `unlink_items`, `update_check` and `update_human_review`, which are paired with their siblings below.

Tools are snake_case, with input and output schemas defined in `shared/` with zod, and every result returns `structuredContent`. Lists are paginated with `cursor` and `limit` (default 25, max 50) (A02).

- **Mutating tools:**
  - take an optional `expected_version`; a mismatch returns `conflict` with the current record (A07);
  - take an optional `idempotency_key`; a replay with the same key and arguments returns the original result, while a replay with different arguments returns `validation`.
- **Every call carrying `run_id` is a signal** (§5.4).
- **Lean responses** (MCP_SPEC §3): `get_item` takes `view: summary|standard|full`, and read tools take `fields` to return only what's asked. The text block of every result is a complete compact rendering of the result (MCP_SPEC §3.1), not JSON, while `structuredContent` carries the JSON. Contract tests enforce token budgets.
- **Errors** return `isError: true` and `structuredContent: {code, message, details?, current?}`, where `code` is one of `validation`, `conflict`, `not_found`, `forbidden`, `unavailable`, `internal` (A10). The message is one sentence that says what to do next.

| Tool | Purpose | Key inputs → output | Req |
|---|---|---|---|
| `whoami` | Connection check | → `{client, session_id, server_version, limits, time}` | A01, A10 |
| `list_projects` | | → `[{key, name, counts}]` | A02 |
| `search_items` | Bounded search | `project?, text?, status?[], type?[], label?, epic?, filter?: ready_to_start\|resumable\|blocked\|waiting_for_review\|mine\|deferred_review, include_archived?=true, cursor?, limit?` → items with `id, title, type, status, priority, blocked_by[], lead, run_state, version` | A02, A05 |
| `get_item` | Full item | `id, view?, fields?` → fields, acceptance, labels, links (blocks/blocked_by/relates, each with status), checklist (work with plan version, agent checks, human review with states), lead and recent runs, open question and answer, `unread_owner_notes` (marked read), documents (latest versions), packets (summary), commits, artifacts, 20 most recent events | A02, H13 |
| `create_item` | | `project, type, title, description?, outcome?, acceptance?[], priority?=2, epic?, labels?[], status?: inbox\|planning (default inbox), planned_start?, planned_end?, effort?` → item | A03 |
| `update_item` | Edit fields | `id, expected_version, title?, description?, outcome?, acceptance?[], priority?, epic?, labels?[], planned_start?, planned_end?, effort?` → item. Dates record `dates_set_by` = the caller. | A03, A18 |
| `set_status` | Transition | `id, status, reason?` → item, or `validation` listing the allowed transitions | §5.1 |
| `link_items` / `unlink_items` | | `from, to, type: blocks\|relates, satisfied_when?: done\|merged\|verified` → link (calling it again on an existing link updates `satisfied_when`); a cycle returns `validation` with the path | A04, §5.2 |
| `upsert_label` | Agents may create labels | `project, name, brief?` → label | decision 13 |
| `claim_lead` / `release_lead` | | `id, agent_label?, workspace?, orchestrator?, brief? \| brief_document_version_id?, external?` → `{run_id, lease_expires_at}`, or `conflict` with the claimant / `id, run_id, reason?` | A15 |
| `start_run` | Child run under a lead | `id, parent_run_id, agent_label?` → `{run_id}` | A06 |
| `heartbeat` | Explicit signal, run updates | `run_id, current_step_id?, note?, workspace?, resources_started?, resources_released?, external?` → `{run_state, lease_expires_at, resources}` | A06, §5.16 |
| `park_run` | Wait without losing the claim | `run_id, reason, waiting_on?` → `{run_state, resume_ready, wait?}` | §5.16, §5.26 |
| `finish_run` | | `run_id, result: finished\|failed, summary, error?` → run | A06 |
| `set_plan` / `update_step` | Work checklist | `id, steps:[{text, state, id?}], reason` → plan version / `id, step_id, state, note?` | A16 |
| `log_subagent` | | `id, step_id?, name, outcome, evidence?, provenance: observed\|relayed, child_run_id?` | A17 |
| `set_checks` / `update_check` | Agent review | `id, checks:[{text, state, evidence?, provenance}]` / `id, check_id, state, evidence?` | H06 |
| `declare_human_review` / `update_human_review` | | `id, items:[text]` / `id, hr_item_id, text?, remove?` (rejected while `ready`) | decision 13 |
| `submit_packet` | Hand off | `id, built_from_commit, estimate, hr_item_ids?, how[], checked[{text, provenance, evidence}], gaps[], attachments[{document_version_id, caption}]` → packet | decision 13 |
| `get_review` | Read decisions | `id` → rounds with per-item decisions and notes | A09 |
| `ask_owner` | | `id, run_id?, question, context, why_it_matters, options, recommendation_reason, details?` → question | H02 |
| `add_note` | Progress note / comment | `id, text, run_id?` → event | A08 |
| `put_document` | | `item_id? \| project, name, kind, content_text? \| content_base64?, mime?` → `{document_id, version_no, document_version_id}` | H10 |
| `link_artifact` | | `id, kind, label, url?, state?` | A08 |
| `report_commit` | | `id, sha, branch?, message?, pr_url?` → commit, plus `stale_packets[]` if any went stale | decision 13 |
| `get_changes` | Read changes; optional bounded wait (decision 40) | `cursor?, project?, limit?, wait_s?` → `{events[], next_cursor}` | A13 |
| `get_digest` | One compact coordinator snapshot (decision 40) | `project, cursor?` → capped sections and the change cursor | A13 |
| `dependency_subgraph` | | `id, depth?=2 (1–5), direction?: up\|down\|both` → nodes with status and dates (each date labelled `entered` or `none`) and edges, plus the downstream items whose dates are at risk | A11 |
| `deferred_reviews` | Cleanup list | `project?` → deferred items with follow-up status | decision 13 |
| `recovery_report` | Restart list after a crash | `project?, since?, include_briefs?` → interrupted, stale and parked runs, workspaces, orphaned resources | decision 26 |
| `get_context` | Working context in one call | `id, budget?: small\|medium\|large` → bundle (§5.15), including the project's Workflow notes (decision 29) | decisions 19, 29 |
| `publish_decision` | Record a decision | `project, scope: {kind, id?}, title, decision, rationale?, supersedes?` → record (`authority=agent`) | decision 19 |
| `list_decisions` | Read decisions | `project, scope?, include_inactive?=false` → records | decision 19 |
| `withdraw_decision` | Withdraw an agent decision | `decision_id, reason` → record | decision 19 |

**Tool descriptions** (the text agents read) must state the workflow in one or two sentences each:
- claim from Ready;
- publish the plan as checklist Work steps, not as new tickets;
- declare human review during Planning when the owner must verify something;
- report commits for the ticket they belong to;
- submit a packet when the work is built and the agent's own checks pass;
- start each item with `get_context`, and respect owner decisions.

These descriptions are the agents' only manual, so write and review them as product copy.

---

## 7. UI JSON API

Every route requires the owner session (§3). JSON bodies **and query strings** are validated with the shared zod schemas, strictly: unknown keys get `validation` with the same did-you-mean message as MCP. **Request and response shapes are authoritative in `shared/src/api`**, which B4 derived from this table and UI_SPEC. Errors use one envelope, `{error: {code, message, details?}}`, with the MCP error codes; unimplemented routes answer `501` with code `unavailable`. Responses carry the version numbers the client needs for its next write. List endpoints accept `scope` (`all` or a project key).

**Receipt writes:** heartbeats, run signals and delivery receipts ("notes delivered") change run or delivery state **without** appending events, through a separate receipt path (B4). Every other mutation goes through the event-appending write path.

| Method & path | Used by |
|---|---|
| `POST /api/session/unlock` `{key}` · `POST /api/session/lock` · `POST /api/session/rotate-key` | Unlock screen, Settings. Rotate-key writes a new owner key (0600), ends every owner session including the caller's, clears the cookies, and returns `{rotated: true}`. It never returns the key; the owner reads it with `docket owner-key` (decided in B2). |
| `GET /api/bootstrap` | Shell: projects, labels, sidebar counts, settings, health |
| `GET /api/needs-you?scope` | Needs you: `for_you_now[]` (packets, questions), `problems[]`, `deferred[]`, `planning_queue[]`, `agent_counts{}` (raw runs), `agents_now{working, waiting}` (stories; §5.24) |
| `GET/POST /api/sync/:source` | The host collector (decision 49, §5.35): a source's settings and status; an idempotent batch of records |
| `GET/PUT /api/settings/github`, `PUT /api/settings/github/projects/:key` | Settings → Connections → GitHub: the switch and status; a project's repository and naming rule |
| `GET /api/items/:id/github` | The ticket's GitHub panel |
| `GET /api/updater` · `POST /api/updater/request` `{version, when}` · `POST /api/updater/cancel` · `POST /api/updater/acknowledge` · `GET /api/updater/next` · `POST /api/updater/report` | Updating Docket from its UI (DKT-100, §5.50): Settings → Updates and the Update notice; the request is the owner's browser only. The host updater polls `next` and posts `report` (idempotent by `attempt_id` and `seq`) |
| `GET /api/brief?scope&day` | The daily brief (decision 48, §5.29): one day's finished tickets and decision changes, and what's stuck now. Read-only |
| `GET /api/usage?scope&window\|day`, `GET /api/usage/items/:id` | Token use (decision 48, §5.34): a window or day with linked, overhead and not linked; a ticket, or an epic with its tickets, by kind, model and session. Read-only |
| `GET`/`PUT /api/usage/settings` | The token use switch, its status and the coordinator folders. Owner only |
| `GET`/`POST /api/sync/usage` | The `docket-sync` collector: `{name, settings, status}` and `{records, run}`. Strict records of numbers and identifiers only |
| `GET /api/overview?scope&window` · `GET /api/overview/items?scope&window&metric` | Overview (decision 43, §5.24): the metrics for `24h`, `7d` (default) or `30d`, and the tickets behind a number no Work filter can show (`completed`, `agents_working`, `agents_waiting`, `in_flight`, `no_epic`; at most 500 rows, with the full `count`) |
| `GET /api/work?scope&epic&label&quick&has&show&layout` | Work board/list/map; Timeline adds dates and forecast. B43 (UI_SPEC §6.2): `quick` (`active`, `blocked`, `progress`), `has` (checks, comma-separated) and `show` (`done`, `canceled`) filter the items, and `filter_counts` counts the chips and the menu; the old `filter` still works when none of the three is given (mapped by `legacyWorkFilter`; none of the four keeps the old All). Each item carries `lead_parked: {waiting_on, since, resume_ready} \| null` (optional; B20), so a parked card's run line says what it waits on |
| `GET /api/burndown?scope&epic&label` | Timeline burn-down card |
| `GET /api/items/:id` | Ticket or epic page (all four tabs; small enough to load at once). An epic's `children[]` carry `lead_parked` (optional; B20) for the Tickets list's run line |
| `POST /api/items` | Quick capture: `{title, type, project, epic?, notes?}` → item in Inbox |
| `PATCH /api/items/:id` | `{expected_version, priority?, status?: planning\|ready, title?, description_md?, outcome_md?, acceptance?: string[]}`. Text edits use the same limits, secret checks and conflict handling as agents, are undoable, and are recorded with `actor_kind=owner` (decision 22). |
| `GET /api/diagnostics/calls?days=7` | Settings → *Download diagnostic log*: JSONL of agent calls (time, tool, client, label, run, duration, result code), never arguments or results (FR-108) |
| `POST /api/items/:id/archive` · `/unarchive` · `POST /api/archive` `{ids[]}` | Archive, Archive all |
| `POST /api/items/:id/cancel` `{expected_version, reason?}` | *Cancel item…* (owner decision 23); returns a `mutation_id` for Undo |
| `POST /api/items/:id/work` · `DELETE …/work/:stepId` · `PATCH …/work/:stepId/details` `{details, expected_version}` | Owner work steps, and the step dialog's *Edit details* (decision 33): `expected_version` is the step's `details_version`, a stale one is `409` with `current`, and the edit is undoable |
| `GET /api/items/:id/work/:stepId` → `{step, history, jira_site}` | The step dialog's contents (decision 33; B34): the step with its details and its history, read by the same code as `get_step` (any step on the item, a removed one included; `404` otherwise), plus `jira_site`, the normalised origin (`https://host`, nothing else) that the project's latest Jira import recorded, or null, so a Jira key in `source` links to its issue. Read-only |
| `POST /api/items/:id/checks` · `DELETE …/checks/:checkId` | Owner agent-review items |
| `POST /api/items/:id/human-review` · `PATCH`/`DELETE …/human-review/:hrId` | Human review items |
| `POST /api/items/:id/notes` `{text}` | Note for the agent |
| `POST /api/items/:id/answer` `{question_id, text}` | Answer a question |
| `POST /api/items/:id/split` `{expected_version, type, title, move, copy?, relation, also?}` | Split a ticket (decision 48; undoable) |
| `POST /api/items/:id/release` · `POST /api/items/:id/return-to-ready` | Lead and runs actions |
| `POST /api/items/:id/handoff-epic` `{expected_version, reason?}` | Owner's immediate Epic producer handoff; keeps the Epic In progress, ends the old lead, no Undo |
| `DELETE /api/links/:linkId` | Cycle fix, and removing a canceled blocker |
| `GET /api/review/:id?round` · `POST /api/review/:id/decisions` · `POST /api/review/:id/refresh` | Packet screen |
| `POST /api/deferred/:hrId/follow-up` | *Create test ticket* |
| `POST /api/review-moves/:moveId/decision` `{decision: approve\|keep, expected_version?}` · `POST /api/projects/:key/review-moves/approve-all` `{move_ids}` | Review-move cards on Needs you (decision 69, §5.48; undoable). `GET /api/needs-you` lists pending moves as `review_moves`. `PATCH /api/items/:id` also takes `producer` (an agent label, or null) on an Epic |
| `POST /api/onboarding/:id/kit` `{mode?, constitution?, agents_paragraph?}` → `{session, install: {project, seeds}, reconciliation_item_id}` · `POST /api/items/:id/self-ready/acknowledge` `{expected_version?}` | *Approve and install* on the onboarding Workflow kit (not undoable) and the self-ready card's *Acknowledge* (undoable) (decision 71, §5.49). `GET /api/needs-you` lists `self_readied`; `POST /api/installs` takes `seeds`; `GET /api/install-state` adds `workflow`; `PATCH /api/items/:id` also takes `midflight_reason`, `midflight_note` and `postmortem` (owner corrections). Each answers `501` or `unavailable` until its ticket lands (the kit route and seeds: built, DKT-78) |
| `GET /api/labels/:project/:name` · `POST /api/labels/:project/:name/move-to-ready` | Label page |
| `GET /api/agents?scope` | Agents → Active now and Recent. Each row carries `lead_parked` (optional; B20): what a parked run waits on. UI API only; agents read `Run.parked` through `get_item` |
| `GET /api/settings` · `GET /api/settings/agent-token` → `{token}` · `PATCH /api/projects/:key` `{default_satisfied_when}` · `DELETE /api/projects/:key` `{confirm_key}` | Settings. The agent-token route backs *Reveal token*: owner session only, `Cache-Control: no-store`, and the value is never written to any log. |
| `GET /api/decisions?project&scope_kind&scope_id&include_inactive` · `POST /api/decisions` · `POST /api/decisions/:id/confirm` · `POST /api/decisions/:id/withdraw` `{reason}` · `POST /api/decisions/acknowledge` `{decision_ids}` (decision 38) | Decisions sections (ticket, epic, label), the project Decisions page, and the Needs you cards. `GET /api/needs-you` adds `project_decisions` and `project_decision_groups` (decision 38; optional). |
| `GET /api/install-state?project&path` → `{project, target_kind, clients: [{client, state, install, outdated, drift_ids, markers}], defaults}` | Each client's install state (decision 34; §5.17b): `not_installed`, `up_to_date`, `update_available` or `changed`, from the latest install and open drift; `markers` and the dialog's `defaults` from the repo folder when it's inside the push folder. Read-only |
| `GET /api/install-overview` → `{rows: [{project, client, state, install, outdated, drift_ids, worktree}]}` · `POST /api/installs/:id/uninstall` → `{install_id, command, script, files, expires_at}` · `POST /api/installs/:id/mark-removed` → `{mutation_id, install}` (undoable) · `GET /uninstall/:token` (the step, single use) · `POST /uninstall/:token/report` `{removed, kept, gone}` | Decision 50, §5.36. The two `/uninstall` routes use the token as their credential, like `/install/:token`. |
| `GET /api/search?q` | Command palette (items, labels, views). Items include archived ones, each with `archived: boolean` for the palette's *Archived* tag (UI_SPEC §4). B35: a one-word query that appears as a whole token in a current-plan work step's `source` (a Jira sub-task key: "GAMEFLOW-227" matches "GAMEFLOW-227" and "Jira GAMEFLOW-227", not "GAMEFLOW-2270") also finds the parent item, with `matched: "step_source"` and `step: {id, text, source}`. Order: an exact item ID or `jira_key` match, then step-source hits, then full-text matches. The MCP `search_items` tool doesn't share this code and is unchanged. |
| `GET /api/documents/:versionId/content` | Document viewer, attachments |
| `GET /api/items/:id/activity?cursor&limit` | Older Activity rows in descending event-sequence order; omit cursor for newest, then pass the last row's cursor. Limit defaults to 100 (maximum 200). `next_cursor` is null when exhausted. The item detail keeps its first 200 rows. |
| `POST /api/import/jira/dry-run` · `GET /api/import/jira/:id` · `POST /api/import/jira/:id/commit` · `DELETE /api/import/jira/:id` | Jira import (§9) |
| `POST /api/mutations/:id/undo` | Undo toast |
| `GET /api/workspaces?scope&state` | Agents → Workspaces (decision 26): every recorded worktree with its state, `at_risk_owner` (B56, §5.24), branch, item, last activity and unreleased resources |
| `GET /api/agent-files?project` · `GET /api/agent-files/:key?project` · `PUT /api/agent-files/:key` `{layer, project?, content, expected_version, note?}` · `POST /api/agent-files/:key/revert` `{layer, project?}` | Agent files (§5.17; UI_SPEC §6.7b): the effective set, each layer, history and diffs, the bundled-updated flag |
| `GET /api/projects/:key/workflow` · `PUT /api/projects/:key/workflow` `{content_md, expected_version, note?}` | The project's Workflow notes. `default_version` and `current_default_version` name the current Docket default; each history row's `based_on_version` names the default its notes used (and retains `default_version` for existing clients). Each version carries its `wf_…` `id` (optional; B27a), the ID `get_agent_files` and proposals name, so the proposal review finds its base |
| `POST /api/installs` `{client, target_kind, project?, path?, method}` → `{install_id, command?, check_command?, result?}` · `GET /api/installs?project` · `POST /api/installs/:id/check` · `GET /api/push-target` · `POST /api/push-target/test` | Install, the install log, local-edit checks, the push folder status |
| `GET /install/:token` (no session; single-use, 10 min, loopback) | The install bundle the copy-paste command downloads. No session, CSRF or bearer: the token (32 random bytes, base64url) is the credential, behind the Host and Origin guards; unknown, expired and used tokens all answer `404` (B21) |
| `GET /api/agent-file-proposals?project&state` · `POST /api/agent-file-proposals/:id/approve` `{content?, note?}` · `POST /api/agent-file-proposals/:id/decline` `{note?}` | Proposals on Agent files and in Needs you (decision 30) |
| `GET /api/drift?project&state` · `POST /api/drift/:id/adopt` · `POST /api/drift/:id/restore` · `POST /api/drift/:id/keep-local` | Drift review and remedies (decision 30). Shapes in `shared/src/api/agent-proposals.ts` (B26). *Approve* and *Adopt* are undoable; *Decline*, *Restore* and *Keep local* are not. Needs you gains `agent_file_proposals` (a count), Problems a kind `agent_files_drift` (with `drift_id`), and the ticket `run_instructions`, all optional. |
| `POST /api/projects` `{key, name, color?, default_satisfied_when?}` · `GET /api/onboarding?project&state` · `POST /api/onboarding/:id/reviewed` | New project; the onboarding review card (decision 31). Shapes in `shared/src/api/onboarding.ts` (B29); neither POST is undoable. Needs you gains `onboarding_reviews` (the sessions ready for review) and project rows `created_by`, both optional. |
| `GET /api/projects/:key/shared-parts?include_archived` · `POST /api/projects/:key/shared-parts` `{key, kind?, paths?, single_writer?, note?}` · `PATCH /api/shared-parts/:id` `{expected_version, paths?, single_writer?, note?, archived?}` · `GET`/`PUT /api/items/:id/shared` `{changes \| none, new_parts?}` · `POST /api/items/:id/shared/branches` `{op: add\|remove, branch}` (B41; B40's `PUT …/shared/branch` is gone) · `POST /api/overlaps/:id/decide` `{decision: sequence\|compatible, note?}` · `POST /api/overlaps/:id/overrule` `{decision: parallel\|order}` (B46; undoable) · `POST /api/design-reviews/:id/decide` `{expected_version, decision: approve\|send_back, note?}` (B46; undoable) · `GET`/`PUT /api/settings/overlap-handling` `{mode, project?}` (B46) · `POST /api/undeclared-holds/:id/decide` `{decision: add\|send_back, note?}` · `POST /api/leases/:id/release` · `GET`/`PUT /api/projects/:key/radar` `{repo_path, main_branch?}` · `POST /api/projects/:key/radar/run` | Shared changes and the conflict radar (decision 36; §5.21; UI_SPEC §6.3.6). Shapes in `shared/src/api/shared-changes.ts` (B38). Registry and declaration edits are undoable. `PATCH /api/items/:id` takes `override_reason` with `status: ready`. Needs you gains `overlaps`, `undeclared_holds` and `radar_findings`, all optional. |
| `POST /api/resources/:id/release` `{note?}` · `POST /api/runs/:runId/unpushed-handled` | Problems actions: *Mark released* on an orphaned resource; *Keep for later* or *Safe to discard* on work left in a worktree (`{outcome?: keep|discard}`, decision 41) |
| `POST /api/problems/acknowledge` `{problem_id}` · `POST /api/resolutions/:id/decide` `{decision: approve\|different\|acknowledge, note?}` | Decision 37 (§5.22): *Acknowledge* a problem, and the owner's choice on a proposed resolution (`note` required for `different`). Both undoable. Shapes in `shared/src/api/problems.ts`. |
| `GET /api/stream` | SSE: `event: change`, `id: <seq>`, `data: {seq, type, objects:[{kind, id}], for_you}`, where `for_you` is true only for `packet.submitted`, `question.asked` and `onboarding.finished` (used for the badge and desktop notifications; specs/001-task-lite-v1/contracts/events.md). The client invalidates matching TanStack Query keys. Supports `Last-Event-ID`. Sends a heartbeat comment every 25 s. |
| `GET /healthz` (process up) · `GET /readyz` (database writable, docs dir writable, migrations current) | Compose healthcheck, sidebar health line |

---

## 8. Seed data

`design/sample-data.json` is the prototype's dataset in shorthand. The seed loader (`docket seed sample`, or `DOCKET_SEED=sample` when the database is empty) maps it into the schema:

- **Time shift:** the prototype's clock is `2026-11-06T11:00` local. Shift every date and time by `now − that clock`, so relative states ("silent 47m", "lease expires in 13 min") look current on the day you run it. Times like `'09:10'` mean that day; `'Nov 5'` means a date.
- **`items[]`:**
  - `prio` → `priority`;
  - `blockedBy` → `blocks` links;
  - `relates` → `relates` links;
  - `hr` → `hr_items`: `state` maps directly; `epicLevel` marks a review on an epic; `last` → `last_decision`;
  - `lead` → `client · label` of an open lead run, and `run` sets the run state;
  - `start`/`end`/`setBy` → planned dates;
  - `actual` → events;
  - `pts` → `effort`;
  - `question` → `questions`;
  - `closedBy` → `closed_by`;
  - `imported` → `imported`, with a made-up `jira_key` (or `jira`, its own key; B35).
- **`detail{}`:**
  - `outcome`, `acceptance`;
  - `work` → `work_steps`: `s` is state, `t` text, `who`/`when` the state author and time, `was`/`why` the revision, `from` the review link, and `contrib` → `subagent_logs` as `[provenance, name, source, outcome]`; `details` and `source` → the step details (B35);
  - `checks` → `agent_checks` as `[text, provenance, evidence, state, by]`;
  - `history` → `plan_versions`;
  - `docs` → `documents`: `[name, version, by, when]`. Generate the bytes: a short Markdown stub for `.md`, a placeholder for binaries;
  - `activity` → events as `[time, summary]`;
  - `runs`, `conflict`, `error` → runs and events.
- **`packets{}`** → `packets` and `review_decisions`: `rounds[].decided.verdicts[]` uses `k` for kind.
- **`changes[]`:** historical events. "Since you looked" was removed from the UI, so use them only as Activity rows.
- **Decision records:** not in `sample-data.json`. The loader adds these three, so the decision UI, `get_context` examples and token budgets have data:
  - `dec_1`: epic RCP-1, owner, "Units are metric internally; convert on display";
  - `dec_2`: project DOC, agent (codex), "API reference pages show one request and one response example per endpoint";
  - `dec_3`: label `ui-refresh`, agent (claude), "Use design tokens v2 spacing (8 px grid)", active.
- **Blocker rules:** every project defaults to `done`. Set the `RCP-19 → RCP-16` link to `merged`, so the stricter-dependency examples have data.

The seed exists so the acceptance tests (§10) run against a known state. Keep the loader deterministic.

**The stress project (B35).** The prototype data has short, tidy titles and few labels, so two board bugs from the Gameflow pilot (cards overflowing, empty epic bars) passed CI. With `DOCKET_SEED_STRESS=1` (the e2e instance and CI set it), the sample seed also loads `STR`, generated by `server/src/db/seed/stress.ts` with a fixed-seed generator (deterministic, and the RCP and DOC rows are unchanged):

- 300 items: 10 epics and 290 tickets, in every status except Planning;
- titles of about 120 characters, some with one long unbroken URL or path;
- every seventh card has 6 to 8 labels, including names of up to 37 characters;
- epics with 0 children (STR-1 In progress, STR-6 Inbox), 1 child (STR-2), and 30 or more in mixed states (STR-3, STR-5); STR-4 is In progress with every child still to do;
- blocked chains (STR-160 → STR-161 → … → STR-164; five blockers on STR-170; STR-18 → STR-19 → STR-20);
- steps with long Markdown details (about 2,500 characters);
- imported items STR-201 … STR-210 (Jira keys STRESS-101 … STRESS-110) whose sub-task steps carry their own keys as `source`; STR-203's step "Prove SVG admission…" is STRESS-227.

It never needs the owner: no runs, questions, packets, Planning items, canceled blockers, cycles or dates on blocked items, so Needs you is the same with or without it.

---

## 9. Jira import

O05; owner decision 17 puts it in V1.

**Flow** (UI in UI_SPEC.md §9.2):
1. The owner enters the Jira site URL, account email, API token, Jira project key, and a target Docket project (new key and name, or an existing empty project).
2. **Dry run:** the server reads the Jira Cloud REST v3 API (search with JQL `project = X ORDER BY key`, then issue links, comments, attachments metadata and fields). It builds the mapped records **in memory** and produces a report. It writes nothing except the report.
3. The owner reviews the report, then *Import* commits everything in one transaction. Attachment bytes download after the commit, and failures are reported per file.
4. The API token is held in memory for the import session only (expires after 1 hour or on cancel). It's never stored, logged or written into the report.

**Signing in** (B32). Atlassian has three kinds of credential: a personal API token (id.atlassian.com → *Create API token*), a personal API token with scopes (*Create API token with scopes*), and an organization API key (admin.atlassian.com → organization → API keys). Only the first two can read Jira. Scoped tokens are refused (401) on the site itself and must go through Atlassian's gateway, `https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3/…`, with the same Basic credentials. Organization keys are for the admin APIs only and never work for the Jira REST API.

- **The site address** is normalised first, in the dialog and again on the server: `https://` is added when missing, and any path (`/jira/…`, `/browse/…`), query, fragment and trailing slash is dropped, leaving the origin. It must then be `https`, with no user name and a dotted host name.
- **The probe,** in this order, before anything is read:
  1. `GET <site>/_edge/tenant_info`, **without credentials**, for the site's `cloudId`. Unreachable, not JSON, or no `cloudId` → "Site not found: check the URL (https://yoursite.atlassian.net)." Nothing else is sent anywhere.
  2. `GET <site>/rest/api/3/myself` with Basic auth. **200** → a classic personal token; the session stays on the site.
  3. On a **401**, the same request through the gateway: `GET https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3/myself`. **200** → a scoped token, and the session's base URL becomes the gateway for **every** later call: the project, fields, count, search, comments and attachment downloads (`/rest/api/3/attachment/content/<id>?redirect=false`, built from the attachment's ID under the base, so the bytes come with the same credentials). A full URL that isn't under the session's base is refused.
- **The error mapping:**

  | Result | Message |
  |---|---|
  | tenant info fails or has no `cloudId` | Site not found: check the URL (https://yoursite.atlassian.net). |
  | 200 on the site | (signed in: classic token, site base) |
  | 401 on the site, 200 on the gateway | (signed in: scoped token, gateway base) |
  | 401 on both, and the token looks like an organization key | That looks like an organization API key from admin.atlassian.com. Those can't read Jira. Create a personal API token at id.atlassian.com instead. |
  | 401 on both, otherwise | Wrong email or API token. The token must belong to <email>'s Atlassian account. |
  | 403 (sign-in, the project or a later read), or the gateway's 401 "Unauthorized; scope does not match" | Signed in, but this account can't browse that project (or the token's scopes don't include reading Jira work items). Through the gateway it adds: A scoped token needs the read:jira-work and read:jira-user scopes. |
  | 404 on the project | Project ABC not found or not visible to this account. |

  "Looks like an organization key" uses only what can be checked: a value starting `Bearer ` (organization keys are Bearer tokens), or the `ATCTT` prefix (Atlassian's admin and access keys; personal API tokens, scoped or not, start `ATATT`). Length alone doesn't tell them apart, since current personal tokens are long too.
- **Egress:** only the owner-entered site and `api.atlassian.com`. The e2e fixture answers under both names on the test network (its certificate covers both), and the no-egress allowance lists both (`jira-fixture.test,api.atlassian.com`).
- **The token** is still never logged, stored or echoed: messages name the email, never the token; the log line for a failed dry run gives only the error kind and status.

**Mapping** (what changes appears in the report as "Imported with changes", grouped by these rows):

| Jira | Docket | Changes |
|---|---|---|
| Epic | Epic | — |
| Story, Task, Bug | same type | — |
| Sub-task | Work step on the parent (decision 33; built in B34): text = the title (≤ 500), state from the status category (To Do → todo, In Progress → current, Done → done; no category → todo, noted), `source` = its key, and `details_md` = a header line, a blank line, then its description through the ADF converter. The header is `Jira GF-123 · assignee Sam Lee · start Nov 2, 2026 · due Dec 4, 2026 · 3 pts`, leaving out parts the sub-task doesn't have (dates as `Mon D, YYYY`; `1 pt`). The description follows the item rules: secret-looking text is dropped and listed, and it's shortened to fit the 10,000-character details limit with the header, and listed. What the conversion simplified is listed and also noted inline, as a last line `---` / `From Jira: panel simplified or dropped in the description`. A sub-task with nothing beyond its key has no details; otherwise `details_version` = 1. Its comments, under the imported-comment rules (secret-looking ones dropped, each shortened to 4,000 characters, all listed), go to the parent as owner notes: "Comments from Jira sub-tasks", one section per sub-task headed `GF-123 Title`, each comment as `author · YYYY-MM-DD` and its text, packed into notes of at most 4,000 characters, numbered "(1 of 2)" when split, a carried-over section repeating its heading with "(continued)", nothing cut. They're unread owner notes (the agent's next `get_item` delivers them), with `owner_note.added` events "Note imported from Jira: …". An import always targets a new or empty project, so they can't be added twice | Always "Imported with changes": "n sub-tasks → checklist steps on their parent. Kept: title, done or not done, description and dates (in the step’s details), comments (in a note on the parent). Not kept: attachments, labels and links on sub-tasks (each one lists what it had)." Each sub-task's reason lists its real losses (`not kept: 1 attachment, labels, links`); its description, comment and date notes group under those reasons. *By field* counts a sub-task's description, comments, assignee, dates and story points as mapped, and its attachments, labels, links and other fields as skipped. A sub-task whose parent isn't imported is **skipped**, with the reason |
| Other issue types | Task | Yes: the original type is noted in the description |
| Status category To Do / In Progress / Done | Inbox / In progress (no lead claim, no run) / Done (`closed_by=imported`) | Status names are noted when not standard |
| Priority Highest, High / Medium / Low, Lowest | P1 / P2 / P3 | — |
| Parent epic | `epic_id` | — |
| Blocks link | `blocks` | — |
| Relates, Duplicates, Clones, other links | `relates` | Yes: the link type name is noted |
| Labels | Labels (created) | — |
| Description (ADF) | Markdown | Yes: unsupported nodes are listed |
| Comments | Events (`imported comment`, author display name, date) | — |
| Attachments | Documents (≤500 MB each) | Larger files are skipped and listed |
| Due date / start date field / story points field | `planned_end` / `planned_start` / `effort` | Field IDs vary by site: auto-detect by name, and list the field used |
| Assignee, reporter, sprint, fix version, components, other custom fields | not mapped (a sub-task's assignee is kept in its step's header line) | Yes: counts appear in the report |

Every imported item keeps `jira_key`, which search finds, and has `imported = true`. Cycles found in Jira links are imported as they are and show up under Problems.

**The report** (JSON, also rendered in the UI) contains:
- counts by type, mapped, skipped and lossy, per field;
- the list of lossy items with reasons;
- detected cycles;
- the attachments total size;
- **B32:** `groups`, the changed and skipped issues grouped by reason, in the mapping table's order. Each has `outcome` (`changed` | `skipped`), `reason` (`subtask`, `other_type`, `status`, `priority`, `parent`, `link_type`, `link_dropped`, `title`, `labels`, `description`, `comments`, `attachments`, `dates`; `skip_subtask`, `skip_secret`, `skip_no_summary`), `summary` ("42 sub-tasks → checklist steps on their parent"), `kept` and `not_kept` (whole sentences; null for skips), `count` and the `items` (key, title, that issue's details).

The UI never says "lossy" (B32): it shows a legend, **Imported as is**, **Imported with changes** and **Skipped (not imported, with the reason)**. The JSON keeps its field names: `totals.lossy`, `lossy_items` and the `lossy` columns count "Imported with changes", every sub-task included. The stored report adds `legend` with those three phrases. The commit button and the summary name both what is created: "Import 328 items and 57 checklist steps".

After import, the report is stored as an `import_report` document on the project.

---

## 10. Testing and acceptance

### Unit (Vitest)
Every rule in §5 has tests:
- status guards;
- blocked/ready derivation and cycle rejection, including across projects;
- claim races (two concurrent `claim_lead` → exactly one succeeds);
- displayed run states at window boundaries, including the restart sweep;
- packet decision outcomes (approve all, any changes, defer with or without follow-up, mixed);
- stale packets (ticket-level and epic-level);
- undo windows and conflicts;
- archive guards;
- burn-down replay and forecast thresholds;
- Jira mapping of every row in §9;
- `satisfied_when` (done, merged and verified; project default vs link override; verified with deferred items; re-evaluation on change);
- decision records (scope inheritance, authority rules, supersede and withdraw);
- context bundle ordering and budgets;
- recovery (§5.16): parking (no stale; lease suspended; resume_ready; PARK_MAX), derived workspace states, end reasons for every path, orphan and unpushed Problems, and `recovery_report` after a simulated crash. Decision 41: a run continues with the same `run_id` after a restart; the backup catch-up (missed night, restart in the window, sleep and clock jumps, failure, no double run); the git check (read-only, on main, unverified); the six Problem shapes from the pilot; and the badge invariant.

### Integration
- Drive `/mcp` with the official MCP client SDK.
- Two simultaneous clients, conflict responses, idempotent replays, structured errors for every error code.
- A full lifecycle: create → plan → claim → subagent log → checks → declare review → commit → packet → owner decision through `/api` → done.

### End to end (Playwright against a seeded container, Chromium)
Port the prototype's scenario checks; the list below matches what the prototype verifies today. Each bullet is a test:

- **Needs you:**
  - "3 for you" (2 packets + 1 question); only action cards plus the Problems, Deferred and Planning queue cards (no Coming up, no Since you looked);
  - answering a question clears it, and the ticket shows "Waiting for codex to read it";
  - *Inspect* on a stale run opens the Activity tab; *Fix* on a cycle opens Dependencies; *Timeline* on a date risk opens Work → Timeline;
  - *Create test ticket* for a deferred item, and undo removes it.
- **Packets:**
  - opens on the latest round;
  - submit is disabled until every item is decided, and the button names the outcome;
  - "changes" needs a note, and sending back returns the ticket to In progress with the item coming up again;
  - a finding becomes a checklist step or a new Bug linked back;
  - defer offers *Close ticket (1 deferred)*, the closed ticket says "deferred, not verified", and a follow-up test ticket in Inbox carries the item;
  - an out-of-date packet shows its built-from commit and a banner, and *Ask for a fresh packet* clears it from For you;
  - approving all closes with owner provenance and unblocks dependents;
  - past "needed changes" decisions render amber, not green;
  - attachments open in the viewer;
  - undo works for send-back, defer and refresh.
- **Tickets and epics:**
  - four tabs (Details, Checklist, Dependencies or Map, Activity), with counts and attention dots;
  - epics open on Details, and Details doesn't hold the checklist;
  - the Checklist tab has three collapsible sections, and collapse state carries across tickets;
  - human review items can be added, edited and removed, but packet items are locked;
  - work steps and agent checks can be added and removed;
  - a child ticket says "reviewed with its epic";
  - Dependencies shows the 1-hop view with *See it on the epic map*;
  - Activity has Lead & runs, History and the note box, and notes are logged;
  - releasing a stale claim confirms with focus on Cancel, and undo restores it;
  - breadcrumbs return to the epic on the tab you left.
- **Map:**
  - waves plus an "Outside this epic" column;
  - done items and the done count;
  - arrows drawn and kept on resize and zoom; hover highlights links;
  - overflow shows "More" pills and a drag hint; drag pans; Fit, reset and zoom steps work;
  - the person icon on cards: filled = packet ready, outlined = review later, none = no review.
- **Work:**
  - Board, List, Map and Timeline layouts;
  - the Epics row opens epics;
  - the filters are Blocked, For you, Human review later, Deferred review, Live run, and Archived (shown once anything is archived); the agent query shows as a tooltip;
  - a Review card with a packet ready opens the packet;
  - Done cards have Archive and the column has *Archive all*; archived items leave every view, open from search with *Unarchive*, and fold into "+ N archived" on an epic; undo restores them.
- **Decisions:**
  - a ticket's Details lists its own, its epic's and its labels' decisions, and "N project decisions also apply · View" for the rest (decision 38);
  - an agent record can be confirmed and becomes "Owner";
  - withdrawing hides it from Details but keeps it in Activity;
  - recording a decision on an epic shows it on its child tickets;
  - the project Decisions page confirms, supersedes and withdraws project records, each with Undo, and filters to *Needs your review*;
  - an agent's project decision is a Needs you card until confirmed, withdrawn or acknowledged; older ones share one grouped card (decision 38).
- **Stricter dependencies:**
  - setting a project to "PR merged" turns a done-but-unmerged blocker back into a blocking one, with the chip "Blocked by RCP-12 (needs merge)";
  - reporting the merge clears it.
- **Labels:** the label page groups items across epics; *Move N to Ready* works and then disappears; *Show on the board* filters Work.
- **Shell:**
  - the sidebar is Needs you, Work, Agents and Settings;
  - open-item tabs open, switch and close (closing the active tab moves to a neighbour), with at most 8;
  - quick capture: + New focuses the title, a title is required, and the item lands in Inbox and opens; *+ New item in this epic* prefills the epic;
  - the command palette finds items and labels, and Esc closes it;
  - Settings holds projects and connections.
- **Cross-cutting:**
  - axe finds no serious or critical violations on each screen, in both light and dark themes;
  - at 1024×900 the packet's decision panel sits under the queue;
  - at 1024×900, on the sample screens and on the stress project's (§8, B35), no page scrolls sideways, no element is wider than its container unless something between them scrolls or clips, board cards keep their text inside, and progress fills have height;
  - the UI sweep (`pnpm sweep`, `docker/smoke/ui-sweep.mjs`, B35) runs clean against the disposable instance, sends no writes, and each of its checks fails on a page built to fail it (`--self-test`);
  - every visit starts at All projects (a new browser context sees scope All);
  - **notifications** (with the permission granted in the browser context): a new packet and a new question each produce exactly one notification, a click opens the right place, the tab title shows `(N) Docket`, and already-pending items don't notify on load;
  - **inline editing:** edit and save an outcome, see it in `get_context`, and undo it; a conflicting agent edit shows the conflict callout.

### Smoke test with real clients (O07)
`docker/smoke/` holds a script and a checklist. For each surface (installed Codex, installed Claude Code, an Orca worker running Codex, and an Orca worker running Claude):
1. Configure the client with the snippet from Settings.
2. Run `whoami`.
3. Claim a disposable sample ticket, publish a plan, log a step and read it back.
4. Confirm that the UI shows the client name correctly and the run as live.

Record the results in the Settings compatibility matrix. A surface that can't connect gets "Not verified" and a note. Do not build a bridge unless a required surface fails.

---

## 11. Planning and delivery

The project's Workflow notes, supplied by `get_context`, set the roles, readiness rules, checks and merge path for current work. The [`docket-planner` skill](../skills/docket-planner/SKILL.md) shapes an epic through its gated [`planning-spec`](../skills/docket-planner/references/planning-spec.md), [`planning-clarify`](../skills/docket-planner/references/planning-clarify.md), [`planning-plan`](../skills/docket-planner/references/planning-plan.md), [`planning-breakdown`](../skills/docket-planner/references/planning-breakdown.md) and [`readiness-check`](../skills/docket-planner/references/readiness-check.md) references. The approved plan assigns shared contracts first, followed by bounded implementation tickets and a Release. Docket owns ticket state and decisions; GitHub owns PRs, checks and merges.

The original V1 milestones and batch order are retained in [`specs/`](../specs/README.md) as history. They do not govern new Docket work.

---

## 12. Things to verify during the build

These can't be settled on paper. Each one has a default already, so none of them blocks starting.

| # | Question | Default until verified | Where |
|---|---|---|---|
| V1 | Do Codex and Claude Code keep their MCP session open, and do they answer server `ping`? This decides whether *live* is reachable or every run shows as *reported*. | The §5.4 rules. If pings aren't answered, *live* relies on requests alone, and the UI is still truthful. | M2, M8 |
| V2 | Does an Orca worker running Claude inherit the user's MCP configuration? (The Codex one was verified in discovery.) | Show "Not verified" in Settings until the smoke test passes. | M8 |
| V3 | Client config. Checked against the docs on 2026-11-07 (MCP_SPEC §11): Codex `bearer_token_env_var` and the Claude `mcp add --transport http --header` form are confirmed. Still open: whether Claude expands `${DOCKET_TOKEN}` in user-scope config (it does in a project's `.mcp.json`). | Use the user-scope `mcp add` form, which stores the expanded token. | M8 |
| V4 | Field IDs for start date and story points on the owner's Jira site. | Detect them by field name, and let the dry-run report show which field was used. | M7 |
| V6 | Which part of a tool result each client gives the model: the text block, `structuredContent`, or both. This decides where the token savings land. | The text block is a complete compact rendering, so a text-only client loses nothing. If a client forwards both, measure, and consider an option to send a short text block. | M2, M8 |
| V5 | SQLite WAL performance on a Docker Desktop named volume on Windows. | Named volume (not a bind mount). If writes are slow, measure before changing anything. | M1 |
| V7 | Where each client loads skills from (Claude Code `~/.claude/skills/`; Codex `~/.codex/skills/` and its project path), and whether an Orca worker sees user-wide skills. | Document the paths that work in `skills/README.md`; fall back to pasting the skill into the worker's brief. | M8 |

**V6 update (decision 40, B48):** measured with real clients against a local mock model and throwaway config. Codex 0.171.0 (`codex-mcp-client`) gives the model `structuredContent` when present, so it joins the text-only default; with text-only results its model reads the text block. Neither Codex nor Claude Code 2.1.326 sends `outputSchema` to the model. Claude Code drops an HTTP tool call at 60 s, and Codex ran a 200 s call to completion, so `get_changes` `wait_s` is capped at 45 s.

### Results (B18, 2026-11-17)

What ran unattended on the build machine (Windows 11, Docker Desktop 29.9, installed Claude Code 2.1.318), and what is still the owner's. Each owner step is in `docker/smoke/OWNER-CHECKLIST.md`. Nothing below was run with the owner's own client configuration or data.

| # | Status | What was observed |
|---|---|---|
| V1 | **Partly; owner to verify** | Headless Claude Code (`claude -p`) showed *live* while it ran, from request activity. Its session ends with the process, so headless can't say whether an interactive session stays open and answers `ping`. Owner: interactive Claude Code and Codex, idle past the 2-minute live window. |
| V2 | **Owner to verify** | Needs an Orca worker running Claude from the owner's account. |
| V3 | **Partly; owner to verify** | `"Authorization": "Bearer ${DOCKET_TOKEN}"` in an `--mcp-config` file (the `.mcp.json` format) is expanded from the environment. Still open: what user scope (`claude mcp add --scope user`) stores. |
| V4 | **Fixture only** | Field-ID detection (start date, story points) is verified against the synthetic Jira fixture (`docker/compose.jira-fixture.yaml`, B17), not a real Jira site. The dry-run report shows which field was used. Owner: a dry run on their own site before the pilot (ROADMAP §1.4). |
| V5 | **Verified** | SQLite WAL on a Docker Desktop named volume on Windows: in the container's call log, every write tool had p50 ≈ 1 ms and p95 ≤ 5 ms over 280 writes. At scale (20 projects, 5,000 items, 100,000 events) every owner view rendered in under 1 s against the container (T143). The named volume stays. |
| V6 | **Resolved by owner decision 28 (B19): text-only results for Claude Code** | B18 found, from the stream-json transcripts of headless Claude Code 2.1.318, that the model's tool result is the `structuredContent` JSON, not the text block: on typical reads about 3.5× the compact text's tokens (6,494 against 1,836 over eight calls; a 25-item search 2,045 against 325). So clients that do this now get text-only results: no `outputSchema`, no `structuredContent` (MCP_SPEC §3 Results). Claude Code sends `clientInfo.name` `claude-code`, the default of `DOCKET_TEXT_ONLY_CLIENTS` (§2). Measured in B19 with headless Claude Code 2.1.318 (sonnet) on a throwaway instance, through the SC-001 opening (`search_items`, `claim_lead`, `get_context` on RCP-17): from Claude Code's usage, the three results added 1,246 tokens to the model's context before and 659 after, per-call framing included; the results themselves fell from 2,219 characters of JSON (≈ 555 tokens) to 944 of compact text (≈ 236), the text-block budget. Codex: still to verify which part it forwards; it stays structured until then. |
| V7 | **Partly; owner to verify** | Claude Code loads skills from a project's `.claude/skills/` (the B18 eval: `docket-worker` and `docket-coordinator` invoked headless). Still open: `~/.claude/skills/`, Codex's paths, and whether Orca workers see user-wide skills. |

**Settings compatibility matrix:** every surface stays *Not verified* (`server/src/domain/compat.ts`). Claude Code's note says the headless smoke passed and that the user-scope setup is still to verify. Since B19 it also shows each surface's result mode (MCP_SPEC §3 Results): text-only for Claude Code, structured for Codex.

---

## 13. Definitions the UI and MCP share

These must be byte-for-byte the same on both sides, so put them in `shared/`:
- status names and order;
- run-state names and one-line meanings;
- provenance kinds and labels;
- item types;
- filters and their agent-query strings: `status:planning`, `status:ready -is:blocked`, `is:blocked`, `is:queued` and `is:blocked -is:queued -is:held` (decision 57: Work's Queued and Blocked chips; `search_items` `blocked` still returns every item with an open blocker), `needs:human`, `has:human-review`, `review:deferred`, `run:live`, `is:archived`, and the agent-only `status:progress -has:lead` (`resumable`). Each saved filter's tooltip shows its query, and `search_items` accepts the same filters. Work's filter model (B43: quick filters, checks, shows, the old-link mapping) is `shared/src/work-filter.ts`;
- the MCP description strings and result-summary templates (`shared/mcp-copy.ts`, MCP_SPEC §9);
- end reasons, workspace states and resource kinds (§5.16), with their UI labels;
- the compact text renderers (MCP_SPEC §3.1). The UI uses none of them, but they live in `shared/` so tests can render seed data;
- `satisfied_when` labels (Done / PR merged / Verified by you) and decision authority labels (Owner / Agent).

---

## 14. Decisions log

Owner decisions are marked **(owner)**. Every other entry is a technical choice made in this spec. Change one by editing this table and the section it points to.

| # | Decision | Section |
|---|---|---|
| 14 **(owner)** | Stack: TypeScript end to end. Node 22, the official MCP SDK, Hono, SQLite with Drizzle, React with Vite. | §2 |
| 15 **(owner)** | Requirement O11 (project-level approval policies) is **superseded** by decision 13. Gates are per-ticket human review items declared according to the project's workflow, and the tracker enforces only "can't close while a review item is undecided". H06's "project with a required owner gate" becomes "ticket with human review items". | §5.1, §5.6 |
| 16 **(owner)** | One agent bearer token. Identity comes from the MCP `clientInfo`, plus an optional `agent_label`. | §3 |
| 17 **(owner)** | V1 also includes the Timeline layout, Label pages, burn-down and forecast, and the Jira import (dry run and import). | §1, §5.9, §9 |
| 18 **(owner)** | Docket coordinates; it doesn't dispatch. Orca, or the owner, starts agents (decision 2 reaffirmed after the 2026-11-14 "control plane" review). Revisit after the pilot (ROADMAP.md). | §1 |
| 19 **(owner)** | V1 adds four coordination features: the context bundle, decision records, lean responses, and stricter dependency rules. | §1, §5.2, §5.14, §5.15, MCP_SPEC §3 |
| 20 **(owner)** | TERSL / Tourbillon is a reference to learn from, not a dependency: no TERSL format or TERSL/DB in V1. The learnings applied are in ROADMAP.md. | ROADMAP.md |
| T16 | Blocker satisfaction is `done`, `merged` (agent-reported) or `verified` (all human review approved), as a project default with a per-link override. | §5.2 |
| T17 | Decision records: owner records are authoritative and can't be changed by agents; agents can supersede or withdraw only agent records; nothing goes to Needs you. | §5.14 |
| T18 | Tool results: the text block is a complete compact rendering, and `structuredContent` is JSON. | MCP_SPEC §3.1 |
| T19 | Context bundle budgets of 1k, 3k and 8k tokens, with visible truncation. | §5.15 |
| T20 | CI runs on GitHub Actions hosted runners. The repo went public on 2026-11-14, so standard runners are free, and no Namespace runners are needed. | §2 |
| 21 **(owner)** | Opt-in desktop notifications for new for-you events only (packet ready, question asked), plus the for-you count in the tab title. Browser-generated, nothing off-machine. | UI_SPEC §6.7a |
| 22 **(owner)** | The owner edits an item's title, description, outcome and acceptance criteria inline. Dates, effort and blocker links stay agent-edited in V1. | §7, UI_SPEC §6.3 |
| T21 | Diagnostic call log: JSONL, one line per MCP call without arguments, rotated daily, kept 7 days, downloadable from Settings. | §2 volume layout, §7 |
| 26 **(owner)** | Recovery support: runs record their workspace, orchestrator IDs, brief and declared resources; runs can park; `recovery_report` gives the restart list; Problems flag orphaned resources and unpushed work. Prompted by an Orca crash that pruned worktrees holding in-flight work. Docket records; the coordinator acts. | §5.16, MCP_SPEC §3 and §5.9 |
| 27 **(owner)** | Ship five agent skills as plain files in `skills/`: `docket-worker` and `docket-coordinator` (core), `docket-planner`, `docket-review-packet` and `docket-lead-subagents` (optional). They teach workflow, never restate schemas, and are lint-checked against the tool contract in CI. Owners may edit them. Serving them as MCP prompts is on the roadmap. | `skills/README.md`, ROADMAP §2 |
| 28 **(owner)** | Per-client result modes: clients known to give the model `structuredContent` (by default Claude Code, `clientInfo.name` `claude-code`) get text-only results, with no `outputSchema` and no `structuredContent`, so the model reads the complete compact text; every other client keeps structured output. Configured by `DOCKET_TEXT_ONLY_CLIENTS`. Resolves V6. | §2 Configuration, §12 V6, MCP_SPEC §3 Results and §11 |
| 29 **(owner)** | Help center and agent setup: Help articles in the app; the agent files (skills and AGENTS.md block) viewable and editable in three layers (bundled, service-wide, per project) with history; per-project Workflow notes in `get_context`; install by copy-paste command or opt-in push into a mounted host folder; every install logged with exact versions, and installed copies checked for local edits. Serving the files over MCP stays on the roadmap. | §5.17, §5.18, §7, UI_SPEC §6.10–6.11 |
| 30 **(owner)** | Agents change agent files only by proposing (`get_agent_files`, `propose_agent_file_change`); the owner approves, edits or declines, with proposer and approver recorded. Drift detection for edits made outside Docket: scheduled checks of push installs, and instruction hashes agents report on `claim_lead`; drift shows as a Problem with *Adopt*, *Restore* and *Keep local*; runs record their instruction versions. | §5.19, MCP_SPEC §5.10, UI_SPEC §6.7b |
| 31 **(owner)** | Onboarding without installed files: *New project* in Settings; the MCP tools `onboard_project` (create or adopt, returning the guide) and `finish_onboarding`; the editable onboarding guide, also served as the first MCP prompt; reconcile-before-create with imported Jira items; everything created in Planning; one review card with *Install agent files*. Agents can't change project settings or delete projects. | §5.20, MCP_SPEC §5.11, UI_SPEC §6.7d |
| 32 **(owner)** | Local trust by default: no owner unlock and no agent token; Host and Origin guards kept; owner actions record browser or script. Opt-in protected mode restores both. The install writes secret-free project connection files (`.mcp.json`, `.codex/config.toml`), so connecting needs no commands. Supersedes the default-on parts of decision 16 and T2. | §3, §5.17a, constitution VI (v1.2.0) |
| 33 **(owner)** | Checklist steps carry `details_md` and `source`; a step dialog in the UI (no inline expansion); agents read one step in full with `get_step`, and item reads show a marker; the Jira import keeps sub-task descriptions in step details and collects their comments in one note on the parent. | §4, §5.5, §9, MCP_SPEC §4, §5.5, UI_SPEC §6.3.1a |
| 34 **(owner)** | Install and onboarding follow-ups from the Gameflow pilot: one install for several clients (checkboxes, defaults from the repo's markers, one summary; the API's `clients`, with `client` still accepted); each client's install state (up to date, update available, changed outside Docket, not installed) from the manifest and drift, with nothing new stored; a new `CLAUDE.md` imports an existing `AGENTS.md` with `@AGENTS.md`; the MCP tool `apply_batch` (up to 100 operations, atomic per operation) for large onboardings; agents may add details to steps imported from Jira. | §5.5, §5.17b, §5.20, §7, MCP_SPEC §5.5, §5.13, UI_SPEC §6.7b |
| 35 **(owner)** | Approve with notes: *Looks good* takes an optional note and `keep` (`item`, `epic` or `project`). The note is stored on the verdict and posted as an owner note; kept for the epic or the project it also becomes an owner decision there (title from the note, "From your review of …" rationale), in the same transaction, so Undo reverts it. *Needs changes* and *Defer* are unchanged. | §5.6, §5.14, UI_SPEC §6.4 |
| 37 **(owner)** | Problems that say what's wrong, who fixes it and what to do: every problem (radar findings, stale or failed runs, cycles, date conflicts, overlaps, undeclared holds and the rest) carries a server-written explanation (what's wrong, what fixes it, who acts); agent problems (radar findings) go to the items' leads first (`get_context`, one note per item) and reach the owner only with no lead or after `DOCKET_AGENT_PROBLEM_GRACE_HOURS` (24), saying why, with "Agents are handling N problems" on Needs you; owner decisions stay immediate; *Remind the agent*, *Not an active branch* and *Acknowledge* (undoable; back on a proposal or a material change); a problem banner on the item page (`?problem=`); one root cause, one problem (pairs explained by a branch's conflict with main are left out; findings clear when a branch stops being reported); agents' proposed resolutions (`propose_resolution`: split, rescope, reorder, other) with *Approve*, *Go a different way* and *Acknowledge*, each posted to the item; a "Problems and what to do" Help page. | §5.22, §5.21 B42, §5.15, §7, MCP_SPEC §5.16, UI_SPEC §6.1, §6.3 |
| 38 **(owner)** | Project decisions off tickets, onto a project Decisions page: a ticket lists its own, its epic's and its labels' decisions, an epic its own and its labels'; project decisions are one line ("N project decisions also apply · View") linking to `/projects/:key/decisions` (*Confirm*, *Supersede*, *Withdraw*, *+ Record a decision*, a *Needs your review* filter; linked from the switcher, Settings → Projects and Help). An agent's new project decision is a Needs you card (*Confirm*, *Withdraw…*, *Acknowledge*, *Open*) until handled; `decision.acknowledged` (owner only, undoable); older agent project decisions share one grouped card per project (migration 0014). Agents and MCP descriptions unchanged; the event type enum gains one value. | §4, §5.14, §7, MCP_SPEC §4, UI_SPEC §6.1, §6.3.5, §6.3.7 |
| 39 **(owner)** | Overlaps reach the owner only when they need the owner (amends 36). For any overlap: can they safely run together, would running them in order solve it, or does it need the owner? Two independent checks: text (a git trial merge of real commits) and meaning (declarations and agents); add-only doesn't prevent a merge conflict, and a clean merge doesn't make work safe. Declarations name members and `design_impact`; Docket runs safe overlaps in parallel, sequences the rest with a `merged` blocker, and sends the owner only cycles, disputes and what stays unresolved after `DOCKET_OVERLAP_GRACE_HOURS`. A declared change to an approved design always reaches the owner, with or without an overlap and in every mode: that item pauses until they approve it, and everything else continues. Text conflicts get a merge order and stop nobody. Settings → Overlap handling (*Agents resolve*, *Ask on shared data*, *Ask on every overlap*), global and per project. Automatic outcomes are recorded as Docket, on both tickets; the owner can overrule them, with undo. | §5.21 B46, §7, MCP_SPEC §5.15, UI_SPEC §6.1, §6.3.6, §6.7 |
| 36 **(owner)** | Shared changes and conflict guardrails: shared-part registry and per-item declarations (required for Ready); overlap check at claim (`seam_conflict`) with an owner question (sequence or compatible); single-writer leases; changed-file check at hand-off; a read-only conflict radar (git merge-tree with a temporary object directory); in-flight declarations in `get_context`. | §5.21, MCP_SPEC §5.15, UI_SPEC §6.3.6, §6.1 |
| R1 **(owner)** | The product is renamed Docket (formerly Task Lite; B28), mechanically: packages, CLI, `DOCKET_*` settings, MCP server name, Docker image, container and volume, skills, markers and manifest. Old names keep working: `TASKLITE_*` settings with a warning, the old markers and manifest, `skill:tasklite-*` keys, old backups and the old database file name. The one deletion is old skill folders Docket installed and recorded, when unmodified. The GitHub repo URL is unchanged. | §5.17 |
| T22 | Parked runs keep their claim indefinitely and are only flagged after `PARK_MAX` (24 h); they are never auto-released. | §5.16 |
| T23 | Workspace state is derived per worktree path from reported data (`dirty`, `head_sha`, `pushed_sha`, resources), never by inspecting the host. | §5.16 |
| T24 | API errors use the envelope `{error:{code,message,details?}}`; queries are strict; `shared/src/api` holds the authoritative request and response shapes (from B4). | §7 |
| T25 | Event-less receipt writes for heartbeats, signals and delivery receipts (from B4). | §7 |
| T1 | One port (7420) for MCP, API and UI, published only on 127.0.0.1, with Host and Origin allowlists. | §2, §3 |
| 23 **(owner)** | The owner can cancel any open item from the UI, with an optional reason and Undo. | §5.1, UI_SPEC §6.3 |
| 24 **(owner)** | Backups stay in the data volume by default; the owner can opt in to an extra copy in a host folder. | §5.13, §2 Configuration |
| T2 | A separate owner key and browser session, so agents can't record human approval through the API. Confirmed by the owner in the 2026-11-14 clarification (30 days from last use). | §3 |
| T3 | Displayed run state is derived from session signals (requests and pings) using `LIVE_WINDOW` 2 m, `STALE_AFTER` 30 m and `LEASE` 60 m. A restart keeps open runs open (decision 41). | §5.3, §5.4 |
| T4 | IDs are `<KEY>-<n>`, numbered per project. | §4 |
| T5 | Optimistic concurrency with `version`; idempotency keys kept for 24 h. | §4, §6 |
| T6 | Owner undo is server-side, within 60 s, by inverse event. The UI toast lasts 6 s. | §5.11 |
| T7 | Canceled blockers still block until someone removes the link. | §5.2 |
| T8 | Agent checks are recorded but don't gate Done. Only human review items do. | §5.1 |
| T9 | Document limits: 25 MB through MCP, 500 MB through bearer HTTP upload. Fixed list of preview formats. | §5.10 |
| T10 | Live UI updates by SSE plus query invalidation. Agents read `get_changes`, and wait with `docket-wait` (decision 40). | §5.11, §7 |
| T11 | Forecast: last 4 weeks, at least 8 completed estimated items, 10,000-trial Monte Carlo, P50 and P85. | §5.9 |
| T12 | Jira import reads the Jira Cloud REST API with a token held in memory only. No CSV path. | §9 |
| 40 **(owner)** | Coordinators get what they need with far fewer tokens: wait with `docket-wait` and a long-poll instead of polling, `get_digest` instead of a round of reads, compact tool definitions under a contract budget, Codex text-only (measured), and skills that teach the cheap path with a line and token cap. | §5.11, MCP_SPEC §3, §5.2, §11 |
| 41 **(owner)** | Survive restarts, never miss a backup, and make Needs you truthful: open runs stay open through a restart with a lease of at least `DOCKET_RESTART_GRACE_MINUTES`; the backup scheduler compares the wall clock, catches up once, and a failed or overdue backup is a Problem; parked and unpushed Problems go to agents first; unpushed work is checked read-only against git, commits and uncommitted files separately; *Keep for later* and *Safe to discard* replace *Handled*; the badge equals what the owner can act on. | §5.3, §5.13, §5.16, §5.22, MCP_SPEC §5.9, UI_SPEC §6.1 |
| 42 **(owner)** | Status follows what agents are really doing: per-launch Docket connections with no user-level config, `update_run_status` for a named coordinator, automatic activity flags after a park, a stable producer across worker handoffs, and only work (never a read) resumes a parked run. | §5.16, §5.23, MCP_SPEC §5.4 |
| 43 **(owner)** | Overview replaces Needs you at `/`: four numbers, the owner's actions first with every card kept, Health, completed per day, workload by epic, and the Planning and Deferred lists. Every number links to its view; agents are counted by story at producer level, and the sidebar's Agents badge is that same working count; the window is 24h, 7d or 30d; no token or estimated metric; a place for Radar insights, not built. | §5.24, UI_SPEC §6.1 |
| 44 **(owner)** | A coordinator can park a run for a limited time through `update_run_status`: at most 4 hours per park and 24 hours since the run's last own signal, refused rather than clamped. At the deadline the run returns to open on the restart-grace lease, so a live agent continues and a dead one ends by lease expiry. The run's own park stays unlimited and replaces the limit. | §5.25, MCP_SPEC §5.4 |
| 45 **(owner)** | A parked story's wait is visible and has a next step: a wait card derived from stored facts, advisory `wait_no_next_step` and `wait_owner_unasked` flags routed to agents first, and one `run.resume_ready` the coordinator relays to the same run, because Docket can't push into a session. Nothing here gates work. | §5.26, MCP_SPEC §4, §5.4 |
| 46 **(owner)** | A host process, `docket-relay`, tells the coordinator of a ticket's live lead through Orca when the ticket changes from the owner side (narrowed by T26). It sends a pointer naming the kinds of change, never the content; batches edits (60 s quiet, 2 min at most) and sends answers at once; never sends to a dispatch address; and never writes to Docket. No server change. | §5.27, `tools/docket-relay` |
| 47 **(owner)** | Questions the owner can read: `ask_owner` requires a plain question, background, why it matters, 2 to 4 options with consequences and one recommendation; internals go in `details`. Answered in a dialog, in two actions for the recommendation. Skills tell agents to ask less and write for someone who hasn't seen the work. | §5.28 |
| 48 **(owner)** | Coordination tooling (`docs/design/coordination-tooling.md`), advisory, with no new gates. B59: flow trends on Overview (finished, recorded merges and parks, with a quiet note when they diverge) and a read-only daily brief; merges are never estimated, and cost appears only once measured. B58: a bare person wait is not an unasked decision; a wait citing an active decision is settled; an owner decision holds the run without escalating until it is lifted, and aging restarts then; expired part leases end with one event to the holder's coordinator; Work splits Ready into Startable and Waiting; `get_digest` adds ranked next work and bottlenecks. B60: a critical path to a ticket or epic on the Map with the one ticket to move next, and every worktree of a repository with a plain verdict. Advisory and read-only: Docket never deletes or prunes a worktree. B61: agents retract an outdated question through `withdraw_decision`, and a ticket splits in one undoable write through `create_item` `split_from` or the item page. No criterion is lost, a live lead keeps its claim, and an open packet is marked out of date, never changed. B63: real token use per ticket and epic from the agents' local logs, off by default behind a Settings switch with the owner's note; only numbers, model, session ID, time and working folder are kept; attribution never guesses; dollars are a labelled API-equivalent estimate from a dated, sourced price table. | §5.29, UI_SPEC §6.1, §6.1b, §5.21, §5.26, §5.30, §5.31, §5.32, UI_SPEC §6.3.4, §6.6, §5.33, UI_SPEC §6.3, UI_SPEC §6.1c, §6.7, §5.34 |
| 49 **(owner)** | An optional GitHub connection, changing the earlier "no GitHub dependency" rule. Off by default; Docket stores no token and a host process reads through the existing `gh` login, read-only. A shared collector (`tools/docket-sync`), a branch naming rule that warns and never blocks, exact primary links with related mentions kept apart, a ticket panel, Merged from GitHub when connected, and Settings → Connections → GitHub. | §5.35, MCP_SPEC §5.4, UI_SPEC §6.1, §6.3, §6.7 |
| 50 **(owner)** | Installs are per project, changing the user-wide install in decision 29. New user-wide installs are refused. All projects shows each project's real state and asks which to install into; a worktree install says so, from recorded runs only. Legacy user-wide rows stay in the log, count for no project and raise no drift or Problems, with *Mark as removed* and Undo. A generated, reviewable uninstall removes only unchanged files, only the Docket section, and only an unchanged connection entry. | §5.36, §7, UI_SPEC §6.7b |
| 51 **(owner)** | CI is fast and stays on free GitHub-hosted runners. Test types run as parallel jobs and browser e2e in four isolated shards, behind `build` and `e2e` aggregates that fail on any failed, cancelled or unexpectedly skipped job. PRs run the affected browser specs; nothing merges until `full-suite` passes on the exact combined code in Mergify's queue. A `main` push with an already-proven tree skips the duplicate tests, and every `main` commit still publishes an image. | §2 Stack |
| 52 **(owner)** | A sixth bundled skill, `docket-delivery`, adding to decision 27's five: how to take work through PR, CI, merge and deployment. It is project-agnostic, subordinate to each project's rules, and grants no authority to merge, deploy or touch production. It installs, lints, drifts and uninstalls like the others, and existing installs show "update available". `docket-worker` and `docket-coordinator` each point to it once. No MCP tool. | §5.17, spec FR-285–FR-289 |
| 53 **(owner)** | Pause project: an owner-only action that publishes a project-scope decision with a reason, and Resume withdraws it. Every parked run in the project is held by it with no alerts, and aging restarts when it lifts. `claim_lead` is refused with `project_paused`. Reads, notes, commits, parking, releasing and finishing keep working, and a write on a parked run leaves it parked. `get_digest` offers no next work. A plain banner and a Paused marker show it. No new MCP tool. | §5.37 |
| 54 **(owner)** | Pick next epic: a read-only owner view on Work, per open epic: can finish on its own, can start now, waits on, unblocks elsewhere, not shaped yet, and being worked. It marks one Best next with a plain reason, keeps epics that would likely park apart, and puts an outside-dependency indicator on epic cards and the epic page. No MCP tool, migration or gate (§5.38). |
| 55 **(owner)** | A seventh bundled skill, `docket-producer`: one session owns one epic version and dispatches independent implementers. It teaches the role and points to the coordinator, planner, worker and delivery skills for mechanics. The project's Workflow notes and own skills take precedence, it works with any orchestrator or none, and it grants no authority. It records the owner-approved hard and soft dependency rules using today's links. It installs, lints, drifts and uninstalls like the others, and existing installs show "update available". `docket-coordinator` points to it once. No MCP tool. | §5.17, spec FR-302–FR-306 |
| 56 **(owner)** | Projects pull their own Docket updates. An installed `docket-update` script fetches the project's current files under the existing trust rules, using the install's own layout and merge rules, keeps files edited locally, and never commits, pushes or touches another worktree. Old installs get a one-line bootstrap from `get_digest` and `claim_lead`. Coordinators take an update as one small PR before dispatching. Agent files says so, and status follows the repo's main branch where Docket can read it. No new MCP tool. | §5.39 |
| 57 **(owner)** | Queued instead of Blocked: a Ready ticket whose open blockers are moving (being worked, Ready or Queued) shows calm "Queued · Starts after GF-12". Red Blocked is kept for a wait that needs attention (no next step, an owner decision never asked, a canceled blocker, a loop, a lead parked past the stall threshold), and says which. A held decision or a paused project keeps "Held by your decision". One server classification for every view and agent text. Display only: status, claiming and the safety facts are unchanged; no migration or MCP tool. | §5.40 |
| 58 **(owner; restated 2026-11-30; DKT-142 producer clarification)** | An epic starts only when its tickets are ready: Inbox is an unplanned idea and Planning still has gaps. A producer may claim a Planning or Ready epic without starting it, to coordinate and host verifier runs. An explicit move of the epic to In progress is refused with `epic_not_ready` while any ticket is in Inbox or Planning, listing them and the four ways forward. DKT-148 narrows ticket starts under an unready epic to Design and Exploration until DKT-118; a Ready epic still starts opportunistically when its full start gate passes. An epic already In progress is never blocked and shows "Started with N unshaped tickets" instead, also in `get_digest`. Pick next epic, the epic card and the epic page mark "Not ready to start", never Best next. A ticket can carry up to 6 known gaps; moving a Planning ticket with open gaps to Ready needs the owner's approval, asked through the question form or given on the item page, and recorded as an owner decision on the ticket. The implementer sees Known gaps to shape and records how each was settled. Migration 0028 was for known gaps; the restatement needs no migration or MCP tool. | §5.41 |
| 59 **(owner)** | Status colours that show progress: Planning takes In progress's violet, and In progress becomes Done's green, striped, in Queued's pattern (on its way to Done, as Queued is to Ready). Planning's orange is retired. One shared stripe rule and the B47 tokens change every surface together; In progress has no tokens of its own. Never colour alone: stripes plus words, with contrast held in both themes and a minimum width for striped segments. Display only; no migration or MCP tool. | UI_SPEC §5, §6.2.1 |
| 60 **(owner)** | The dependency map hides implied links: an arrow a longer chain of drawn arrows already shows isn't drawn (the transitive reduction of what's drawn), behind a *Hide implied links* switch that is on by default, remembered per browser and shows "n hidden". A hard link hides only behind hard links, a soft one behind any chain; arrows touching a cycle are always drawn, and a broken chain brings the arrow back on its own. Links never change; the Dependencies tab lists every one, with "Also implied through GF-2". Blocking, epic readiness, Pick next epic, the digest and MCP are unchanged. Display only; no migration or MCP tool. | UI_SPEC §2, §6.3.3, §6.3.4 |
| 61 **(owner)** | Implementers report how they finished: `park_run`, `release_lead` and `finish_run` take an optional exit report, `complete` or `partial` with each item left, why and what would finish it; closing as Done is a complete exit. A parked or ended run's summary is its reason or exit, never an earlier "doing" line. A partial exit shows in `get_digest` as Finished partly, is mailed to the producer by the relay where it can, and reads "Finished partly: N items left" on the owner's card and item page, until someone acts on the ticket. An agent can't close the ticket as Done until then. The skills check acceptance before starting and report on every exit. Migration 0029; no new MCP tool. | §5.42, MCP_SPEC §5.4 |
| 62 **(owner)** | New work mid-epic, idle tickets and acknowledged problems. A ticket that joins an epic after it started lands in Inbox and is marked "added mid-flight" on epic cards, the epic page and the map; `get_digest` lists "Added since this epic started: N untriaged" for the producer, who triages bugs (a read-only reproduction agent, then Ready here or the epic it belongs in, or the owner decides on one that can't be reproduced) and asks the owner about stories (add, defer or drop); an epic can't move to Done while one is untriaged. A ticket In progress with no open, parked or needs-input run and no activity for 3 days is idle: one owner problem with the ways forward (Ready, Planning, Inbox, cancel, clear branches), and the radar and overlap checks stop raising conflicts against it, clearing open ones with "the other ticket is idle". Acknowledged problems no longer count as open: they fold into "You acknowledged N problems" on items and epics, and come back only under decision 37's rules. No migration or MCP tool. | §5.45 |
| 63 **(owner)** | Fit fits the map's width: the map's Fit button becomes **Fit width**, which scales every wave to the canvas's width (never above 100%, never below the 50% zoom step) and scrolls back to the top; the map scrolls down, or both ways at 50%, for the rest. The zoom steps, keyboard, *Hide implied links* and drag to pan are unchanged; a touch scrolls natively instead of also dragging. Display only; no migration or MCP tool. | UI_SPEC §6.3.4 |
| 64 **(owner)** | Open bugs hold back an epic's release: the epic's finish line (its release ticket: depends on other tickets in the epic, and nothing else in it depends on it; marked by the producer or owner when several or none qualify, else "No finish line") can't move to Review or Done while any bug in the epic is open, refused with `bugs_open` listing the bugs and the ways forward (fix, move to another epic, cancel with a reason). Bugs outside the epic don't count. Canceling a bug in an epic needs a reason. The map stacks unlinked bugs in a Bugs column with "Waiting on N bugs" on the finish line; the epic page, cards, Pick next epic, `get_context` and `get_digest` show them. Migration 0030; no MCP tool. | §5.43 |
| 65 **(owner)** | Tickets agents create arrive shaped or ask for a planner: an agent's `create_item` or split declares its shared parts or "none" (`create_item shared`), and a ticket an agent leaves without an outcome, acceptance or that declaration is **Needs shaping**, shown on the ticket, the epic, the map and the producer's `get_digest`. The owner's refused Move to Ready lists exactly what's missing and offers *Ask a planner to shape this* (recorded with the owner's note) or declaring none. No new gate. The producer gives each Needs shaping ticket to a planner. Migration 0031; no MCP tool. | §5.44 |
| 66 **(owner)** | Skills keep a core and load references on demand: each skill's `SKILL.md` keeps what every run needs and ends with a References table; `references/<topic>.md` files carry the rare paths, each opening with "Read when" and "Don't read when" gates, and no safety rule hides behind a gate. References are agent files of their own (`skill:<name>--<topic>`) that install, update, drift and uninstall with their skill; a stale one is removed on update while unmodified. Tool descriptions move their long explanations into references: the text-only list goes from 11,796 to 10,492 tokens. No migration and no new tool. | §5.46 |
| 67 **(owner)** | Tickets name the work: Epic, Exploration, Design (including documentation), Implementation, Bug and Release. One mandatory Release is created with each epic, waits automatically for every other epic ticket, runs deterministic `release_gates`, and closes the epic when Done. Existing epics convert an obvious release ticket or get a generated one; ambiguity is Needs shaping. Story and Task become inferred Implementation, with a visible count and temporary input aliases. Exploration can run before its epic is Ready; an intermediate shared-environment rollout is its own marked Implementation ticket. Two user releases mean two epics. Migration 0032. | §5.47 |
| 68 **(owner)** | Fewer CI runs per merged ticket, with the gate unchanged. Mergify's queue batches up to 3 PRs on one draft, starting a batch that isn't full after 5 minutes, and lands each batch with `merge-batch` as one merge commit whose tree is the draft's, so the `main` run stays `tree-match`; a failing batch is split until the culprit leaves the queue, and the other PRs merge. `queue_conditions` and `merge_conditions` don't change, so nothing merges until `full-suite` passes on the exact combined code. A draft PR runs no CI job and marking it ready starts the normal PR run; Mergify's queue drafts always run everything. The delivery skill says to open a PR, or mark it ready, only when it's ready for review, with queue, batching and draft-CI advice applying only where a project has them. Refines decision 51; tuned after it is measured again. | §2 Stack |
| 69 **(owner)** | The default workflow's "may not override" rules are server guardrails (DKT-57 design, approved 2026-11-29; DKT-60 slice 1). Three owner switches are read only from a fixed `## Switches` block in the saved Workflow notes (no notes: owner-only defaults; no block: Docket's default; unreadable: strict default and a Problem), shown on an always-kept `rules:` line. A project with no notes raises `workflow_missing`. Agents can't remove or reword a review item set at Ready, added by the owner, or a Release's accept item (`review_item_protected`), and propose `move_to_check` instead, which the owner approves on Needs you; every Release has one `release_accept` item. Acceptance lines stored at Ready can be moved but not dropped (`acceptance_protected`). An epic records its producer, and with solo mode off the producer of an open epic can't lead its project's tickets (`producer_cannot_lead`); a same-session claim under another label is flagged, not refused. Design, Exploration and no-code Release packets may be built from document versions. No new tool; migration 0037. | §5.48, MCP_SPEC §5.17 |
| 70 **(owner)** | The tool-list token caps rise by measured amounts for DKT-60, at most about 500 text-only tokens across the epic (dec_01M8MQCFHR8N0446FSWGH1ZNBN). Slice 1's contract (DKT-63) measured +194 text-only (11,942 → 12,136) and +202 structured (16,108 → 16,310), so the caps were 12,154 and 16,332, keeping the earlier 18 and 22 tokens of margin. The slices 2-4 contract (DKT-73) measured +242 text-only (12,136 → 12,378) and +274 structured (16,310 → 16,584), so the caps are 12,396 and 16,606, the same margins; DKT-60 has used 436 of its about 500 text-only tokens. Later DKT-60 contracts add their own measured amount to this row. | MCP_SPEC §3.2, §5.17, §5.18; `server/tests/contract/token-budget.test.ts` |
| 71 **(owner)** | The default workflow's slices 2 to 4 (DKT-55, DKT-56 and DKT-57 designs, approved 2026-11-29; DKT-60). The kit's four templates are bundled agent files of kind `template`, edited as the default and never installed. Onboarding reports a mode (`fresh` or `existing`, from workflow signals) and a kit; an existing project gets a reconciliation Design ticket from the server; the owner approves and installs the kit from one card, with one-time seeds outside the manifest. A project without notes works from Docket's default, labelled, with owner-only switches until approval; notes record the default they were based on. An agent's move to Ready needs the notes' Ready authority (`ready_owner_only`) and a current passing readiness result by another label (`readiness_unchecked`); self-readied mid-flight tickets are shown to the owner, and agents' mid-flight tickets land in Inbox. Every mid-flight ticket carries a reason from a fixed list with use when, don't use when and a tie-break, and each epic a structured postmortem of up to 5 lessons; two Release gates (`midflight_unclassified`, `postmortem_incomplete`) hold the Release. Relayed owner instructions are recorded with provenance and wait for the owner's confirmation. The run cap and its source show on an `admission:` line. No new tool. | §5.49, MCP_SPEC §5.18 |
| 72 **(owner)** | Update Docket from its UI (DKT-100; dec_01M8N1RP609A6SZ55S7XT6HNET, 2026-11-29). A host updater polls Docket's API; the container gets no Docker socket or command channel; only an owner browser request counts (a script's is `forbidden`). Install is a per-user Scheduled Task on Windows or systemd under a docker-group user on Linux; the updater does not self-update. Runs in flight: warn and confirm, "Update when quiet" by default (up to 30 minutes, then hold), "Update now" explicit; Docket never asks agents to park. Update state lives in `settings` and `sync_sources` (no migration), stage reports are bookkeeping, and three quiet events record the request, its withdrawal and the outcome. Protected mode and a VPS use DKT-21's credential later. | §5.50, §7 |
| 73 **(owner)** | Versioned releases (DKT-100 answer 2; dec_01M8N1RP609A6SZ55S7XT6HNET, 2026-11-29; DKT-104). Semver tags `vX.Y.Z`, and `vX.Y.Z-rc.N` prereleases, are cut from `main` on demand after the owner accepts a Release. The image workflow publishes GHCR `X.Y.Z` and `X.Y` (a prerelease only its own version) and a GitHub Release with generated notes and `release.json`; `sha-` tags and `main` are unchanged. Any other build is named from `git describe` so it sorts above the last tag and below the next (`0.1.1-dev.3+gabc1234` after v0.1.0). The image's `/app/release.json` is `APP_VERSION` and holds no digest; the Release copy adds the pushed digest. The first version is 0.1.0, cut by the Release DKT-101; DKT-104 cut only `v0.1.0-rc.1` to test the pipeline. | §2, `docs/RELEASING.md` |
| 74 **(owner)** | DKT-111 (scope approved 2026-11-29): a merged blocker counts either an agent-reported `pr` artifact or a primary synced GitHub PR in state `merged`. Closing Done without either source while another ticket waits `when merged` succeeds with a coded `merged_pr_missing` warning that names the waiting tickets and calls for `link_artifact`. | §5.2, MCP_SPEC §5.3 |
| 75 **(agent, DKT-114 producer)** | DKT-119 establishes additive follow-up seams before DKT-120–123: existing item records supply type details; an optional unstarted-active-epic warning and separate cursor-based activity page preserve the item read; Workflow responses name the current default and each version's basis while retaining `default_version`; `add_note to: producer`, bounded `get_digest.producer_notes`, and a bounded `ask_owner.settled` result are contracts for DKT-121. No behavior is claimed until those slices land. Measured tools/list: text-only 12,378 → 12,412 (+34), structured 16,584 → 16,633 (+49); caps 12,396 → 12,430 and 16,606 → 16,655 preserve the 18/22-token margins. This uses 34 of the roughly 64 text tokens remaining under owner decision dec_01M8MQCFHR8N0446FSWGH1ZNBN. | MCP_SPEC §3.2, §5.2, §5.6, §5.7; `server/tests/contract/token-budget.test.ts` |
| 76 **(owner; dec_01M8QZBTECNRFVKSQ029MVND13)** | DKT-148: only the owner moves an epic to Ready, whatever the Ready authority switch; ticket Ready authority is unchanged. Until DKT-118 puts planning and release into the epic, only Design and Exploration tickets may be claimed or started while the epic is neither Ready nor In progress. Implementation, Bug and Release wait. DKT-118 then requires the epic to be Ready before any ticket starts. No migration or new MCP tool. | §5.41, MCP_SPEC §5.3–5.4 |
| T13 | Nightly backup at 03:00, kept 14 days, restore by CLI only. | §5.13 |
| T14 | Archive is owner-only and UI-only; agent queries include archived items. | §5.8 |
| T15 | Scope resets to All projects on each visit (sessionStorage). Theme and collapsed sections persist (localStorage). | UI_SPEC §2 |
| T26 | B55b narrows decision 46 before the relay is installed: it messages coordinators only, never a `dispatch:` address, and after a long stop or an untrusted position it enters `hold_reconcile` until an operator runs `reconcile`, instead of expiring events. Required by the shared host coordinator; the owner accepted it on 2026-11-23. | §5.27, spec FR-221, FR-222 |
| T27 | DKT-75: the git source also reads the project's constitution on main (the recorded path, else `docs/CONSTITUTION.md`, else the legacy `.specify/memory/constitution.md` for other projects) and sends only that path and the Docket starter version its "Based on" line names, widening B76's privacy rule by those two fields. A notes version's `default_version` comes from its title line. | §5.35, §5.49 |
| T28 | DKT-117 refines owner decision 68's queue wait under producer decision `dec_01M8NMHXM202Y4JHJ3RB4KSZS8`: lower `batch_max_wait_time` from 5 to 3 minutes. DKT-112 found that only 2 of 13 queue runs batched two PRs, so most PRs paid the full wait. Keep `batch_size: 3`, `merge-batch`, `queue_conditions` and `merge_conditions` unchanged. | §2 Stack; `.mergify.yml` |
| T29 **(owner)** | DKT-96 retires Docket's own Spec Kit install and skills, moves its unchanged principles to `docs/CONSTITUTION.md` as patch version 2.0.1, and freezes `specs/` as V1 history (dec_01M8MQCFHR8N0446FSWGH1ZNBN). Current work follows the Docket planning references and project Workflow notes; the legacy constitution fallback remains for other onboarded projects. | §11, §5.35; `docs/CONSTITUTION.md` |
| T30 **(owner)** | DKT-143 records a short link reason, required for relates and optional for blocks; existing links read as "no reason given". Item reads and map arrows expose the reason; blocker claims in questions and notes show the actual direct link or its absence. Producers verify the link, Docket gate or a read-only verifier before escalation and cite evidence. Migration 0039. The `link_items` description was trimmed to offset its new field; measured tool catalog text-only 12,412 → 12,419 (+7), structured 16,633 → 16,645 (+12), within unchanged caps. | §5.2, MCP_SPEC §5.3, UI_SPEC §6.3.3–6.3.4 |
| T31 **(owner, relayed)** | DKT-146 supersedes decision 69's automatic Release accept item and the Release portion of dec_01M8MA48ZWKA32MZX0PQT6NT09: human review needs a reason (substantial UI, relative feature complexity, or personal owner risk, in that order). Existing declared items retain DKT-66 protection. A reviewed candidate is staged on docket-dev from a fresh verified backup made by the candidate image over a read-only production mount. Stage writes nothing to production; its archive is stored temporarily on the host for the dev restore. Its packet first step names the dev container, URL and version, while production waits for owner acceptance. `stage` stops before production swap. Tool catalog caps remain unchanged. | §5.48, MCP_SPEC §5.7; dec_01M8QXHXGH7XQ6M1Y05HYN291T |
