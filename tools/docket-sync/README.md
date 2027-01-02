# docket-sync

A small Node process on the host that collects data for Docket (owner decision 49, B62, BUILD_SPEC §5.35). Docket runs in a container and can't use the host's tools, so this bridges the two. It needs Node 22 and has no dependencies.

It is separate from `tools/docket-relay`. Docket starts and works fully without it.

**It stores no GitHub token and never asks for one.** The GitHub source uses the `gh` login already on this computer, and only reads. It never comments, labels, merges or writes to GitHub. `GH_TOKEN` and `GITHUB_TOKEN` are removed from `gh`'s environment, so only that login is used.

## The source contract

Each file in `sources/<name>.mjs` is one source. It exports:

```js
export const name = 'github';        // lower-case letters, digits and hyphens
export const intervalMs = 300_000;   // how often it runs
export const enabled = (settings) => settings?.enabled === true;
export const collect = async ({ state, log, signal, settings, docket }) => ({
  records: [{ key: 'stable-id', ...fields }],
  state: { anything: 'to keep for next time' },
});
```

A source may also export `batchSize`, a smaller batch than 200 for large records (the git source sends 50). A default export of the same object works too.

| `collect` receives | What it is |
| --- | --- |
| `state` | What this source returned last time, or `{}`. A private copy. |
| `log(event, fields)` | Writes one line. Pass names, counts and error codes only, never content. |
| `signal` | Aborted when the collector is stopping. Pass it to anything slow. |
| `settings` | This source's settings, from `GET /api/sync/<name>`. |
| `docket` | `{ get(path, { signal }) }`: read-only JSON from Docket's `/api/`. |

The runner then:

1. Posts `records` in batches of 200 (or the source's smaller `batchSize`) to `POST /api/sync/<name>`, as `{ records, run: { ok, partial, error?, interval_ms } }`.
2. Saves the returned `state` **only after every batch was accepted**. After a failure the next run starts from the old state.
3. Treats `key` as the record's identity, so sending the same record twice changes nothing.

To fail a run, throw an error with a short `code` such as `network`. The code goes to Settings, and the message is never read, because it could quote output.

**To add a source:**

1. Add `sources/<name>.mjs`.
2. Give it a server side. Either add a handler to `HANDLERS` in `server/src/domain/sync.ts` (its `settings`, how to check a record with `clean`, how to store it with `ingest`), or register its own `GET` and `POST /api/sync/<name>` before the general route, in the same `{ settings, status }` and `{ records, run }` shapes, as `usage` does. Until then Docket answers 404 and the runner skips the source.
3. Add the file to `$script:SourceFiles` in `manage.ps1`.

## The sources

- **`github`** (below): pull requests through `gh`.
- **`usage`** (B63, BUILD_SPEC §5.34): token use from the local Codex and Claude Code logs. When on, a bounded Orca worktree inventory also identifies dedicated ticket and epic folders in repositories Docket already knows; no title or conversation content is read from Orca. Off by default, and with it off no log file is opened or Orca inventory read.
- **`worktrees`** (B68, BUILD_SPEC §5.32): what each project's worktrees hold, read with git on this computer. It runs whenever the helper runs and a project has a repository folder.
- **`git`** (B76, BUILD_SPEC §5.35): every other git read Docket needs: the conflict radar's trial merges, branch discovery, commit activity, the worktree check and Docket's install manifest on main. Docket runs no git itself, so without this source the radar says it's waiting for the host helper.
- **`orca-presence`**: every 30 seconds, reads working local Orca chats and sends only session ID, client, one ticket key and worktree path. Docket marks an open run live and renews its lease only on a unique exact ticket/client/path match. Orca may omit remote hosts. A missing local host or truncated list still fails the read. Prior observations expire; messages and titles never leave the collector.
- **`orca-audit`**: on its own one-minute interval, rotates through at most 160 eligible Docket runs with exact recorded Orca dispatch IDs, auditing up to 51 per pass in 17 bounded lanes. Every parked or other prompt-custody target is included each pass; ended targets rotate by Docket run ID. The observed 148 raw rows include 129 eligible targets (13 prompt-custody, 116 ended), leaving 38 ended slots per pass and fitting in four passes. The helper stops with `audit_overflow` if the eligible inventory exceeds 160, its raw scan is truncated, more than 51 prompt-custody targets exist, or the ended targets cannot fit in four passes (`E <= 4 * (51 - P)`). Thus P16/E140 fits exactly, while P16/E141, P17/E143 and P52 stop. The 161st eligible row sets `more=true` on the server, and the helper independently rejects more than 160 targets. Duplicate Docket run IDs stop the pass; distinct historical runs sharing one Orca dispatch remain separate. With a complete schedulable inventory and bounded reads, 15 seconds for settings, 80 for collection, 30 for one POST and 60 between passes give a 185-second cycle; allowing 95 seconds within a pass keeps parked gaps below 300 seconds and ended gaps below 900 seconds. Three target waves, each bounded by 17 seconds plus cancellation grace, fit within collection; a first observation aged 55 seconds or more before POST is rejected, so a bounded 30-second POST ingests accepted observations younger than 85 seconds, within the 90-second server limit. It reads `worker-show`, the worktree and live terminal count, a bounded host process candidate count, and git status/unique-commit counts. Only status categories and counts leave the host. A matching process command line is a **candidate**, never proof of dispatch parentage. The source never stops a process, releases a worker, closes a terminal, changes a worktree or deletes an artifact. Orca's own settled-worker retention and automatic release remain the agent-resource mechanism. An unavailable or uncertain Orca read stays unknown; no missing row is treated as stopped. Docket's digest lists active, parked and recently completed dispatches with a six-row cap, queued work and the coordinator admission limits (four active globally, two per Epic). Coordinators must check those limits before calling Orca `worker-start`.
- **`resource-cleanup`** (DKT-167): on an independent three-minute clock, processes at most 10 eligible Done tickets with a merged PR per pass. Set `DOCKET_SYNC_WORKTREE_ROOT` to the absolute worktree parent before starting the helper. A missing dispatch ID is matched only through a complete local Orca worker inventory with exactly one identical workspace path; no match, multiple matches or incomplete pagination goes to producer triage with bounded candidates. It rereads Docket and exact Orca custody before release and removal, checks for remaining process candidates, and runs `git worktree remove` without `--force` only for clean, pushed, fully merged checkouts inside that root. Only `node_modules` with package-manager metadata and package manifests, plus `.turbo`, `.cache`, `coverage`, `test-results`, `playwright-report` and `blob-report`, are auto-removable. They are recursively checked for no nested `.git` and no entries newer than the run last signal immediately before deletion. Accepted risk: a private file placed by hand inside a package-manager-managed `node_modules` tree is deleted with it. `dist`, `build` and other content go to triage. Anything else stays for triage. A residual supervised descendant requires coordinator triage because the scheduled pass cannot establish the no-send window required before `worker-stop`. A dirty, unpushed, unknown, protected, or unattributed resource also produces producer triage. Each receipt names the worker, process, worktree and folder with its next action; DKT-169 will consume these receipts for the Release close gate. Process candidates carry bounded PID and start time as unknown; no process command line or file contents are posted. DKT-196 owns managed per-ticket process and port capture; DKT-177 owns cleanup.
- **`resource-register`** (DKT-175, DKT-194): a local one-minute source that compares bounded Orca worktree and worker inventories with exact register incarnations. It posts one coverage observation per kind through the host capability; an incomplete roster, unmatched incarnation or missing observation remains held. The source never creates or removes resources during collection. Its exported worktree, worker and Docker e2e wrappers stage a Docket intent and a durable one-shot local request ledger before calling a supplied host action. A later call reads the same request; it never launches a second action after creation may have begun. Docker e2e capture uses Compose `create`, host inspection and an exact receipt before `docker start`; Playwright teardown verifies the labelled ID before Compose down and releases only an exact row. A staged row remains held for producer triage after verified down. `captureOrcaWorker` needs an exact registered worktree from the same ticket and run. Paths are checked against approved roots and junctions before an exact receipt. Process, port and temporary folder capture remain held for DKT-196. These wrappers do not attach `docket`, `docket-dev` or their volumes.

**Known gaps (DKT-194):** Live exact container receipts are unproven until the owner installs the DKT-171 host helper and capability; the targeted local e2e run used a named coverage hold. A stale `docket-e2e` left by failed teardown blocks the next run at `assertVacant` until its disposable identity is checked and it is removed by hand.

### Host capture install boundary (DKT-171)

The Release owner installs this helper version and configures the same random capability of at least 32 characters in the server's `DOCKET_HOST_RECEIPT_KEY` and the host helper's private `%LOCALAPPDATA%\docket-sync\host-capability` file (or `DOCKET_SYNC_HOST_KEY_FILE`). The register source enables when the file exists; the helper reads it for each host write and never logs or posts it. The server refuses host writes when the key is absent; ordinary Docket functions continue. In protected mode, the host-specific intent route still works with the capability. **Known gap (DKT-175):** On a single-user Windows host this is procedural custody, since another process under the same OS account may read the file. Keep the key outside the repo and Docket records; the owner handles its provisioning and the helper stop/install/start in DKT-171. Do not replace the running helper while a ticket is being implemented.

The register's `GET /api/resource-register/coverage` returns kind, source, observed time, completeness, unmatched count, next actor and held state. It never assigns unmatched discoveries to a ticket from a path or title. Worker receipts are after start; process and port would also require after-start receipts, while direct shell, raw git, Docker and Orca starts remain coverage holds. `tools/docket-sync/sources/resource-register.mjs` exports wrappers for a coordinator's host adapter and fake-host tests. A caller supplies one opaque request key, a live Docket ticket/run, an approved root/repo, a `RequestLedger` folder and a host action plus inspector. The ledger must be on durable local storage; a lost ledger prevents replay rather than permitting another create.

## The GitHub source

About once a minute, for each project's repository, it reads open PRs and whatever changed since the last run. The runner checks due sources every 30 seconds, so a change may take a little longer than a minute to appear. It sends the number, title, branch, state, draft flag, head SHA, resulting main merge SHA, merge time, CI result, and the ticket keys named in the title or body. **The PR body itself is never sent, logged or stored.** Mergify's temporary `merge queue:` PRs are excluded as work, but their merged commits identify the main commit for every work PR named in the batch title. A Mergify work PR without a batch match sends no merge SHA; a draft never counts as delivery. After upgrade or a change to batch matching, a bounded two-pass read backfills old PR targets and main commits without discarding the existing sync watermark.

For a project's named Review environment, the helper also reads bounded GitHub deployment and status pages. It posts only the latest successful status for an environment, with its exact commit and deployment ID. Docket requires that commit and the ticket's primary merge to lie on the same default-branch PR sequence before it records the observed deploy receipt. Gameflow's shared Dev uses `- Review environment: gameflow-dev` in its owner-approved Workflow notes. A red main CI run produces no successful deployment receipt.

**Queue facts and changed lines (DKT-366).** Each work PR also carries its added and deleted lines and every merge-queue entry and exit, read from the same PR query: Mergify's `queued` label being added (entered) or removed (left), and GitHub's native `AddedToMergeQueueEvent` and `RemovedFromMergeQueueEvent`. Other labels, such as Mergify's `dequeued`, are ignored. The three fields are always sent together: a PR with more than 50 label and queue events, or a malformed one, sends all three as null, and Docket clears what it stored and reads its queue facts as unavailable. Docket replaces the PR's stored events with each set it receives. The query still costs one point per 50-PR page and no extra request (measured on eps5000/docket, 2026-12-10; a page takes about half a second longer). Upgrading from a helper without these facts re-runs the bounded backfill's apply pass once, keeping the batch commits it already learned, so older PRs get the facts without losing their main commit.

GitHub's 5,000 points per hour are shared with your other tools, so it:

- uses GraphQL, at most **20 requests per run** and 6 pages per query;
- takes repositories in turn, so a busy one can't use the whole budget;
- stops below **500** points left and waits for the reset;
- backs off from 1 minute up to 30 on failure, and at least 15 minutes on a rate limit;
- makes no GitHub request while Docket is down, or while the connection is off.

**The quota for worker starts (DKT-779).** Each pass also sends Docket the newest GraphQL quota it read, `rateLimit { remaining resetAt }` from its own PR pages, as one `rate_limit` record (`key` `rate:graphql`), including the pass that drops below 500. It makes no extra request and reads no REST headers; a reading without `resetAt` is not sent. Docket keeps it as one capacity fact and holds new worker starts below 500 until the reset; when the helper stops, the fact lapses at its reset. Known gaps: it measures only this helper's `gh` sign-in (the runner's per-project tokens, DKT-451, are not read; on this PC both are the owner's account) and only the GraphQL quota (not REST core), and a pass ending in a rate-limit error carries no quota.

For exact CI, the helper matches the configured repo, PR, current head SHA, CI workflow and run attempt. It reads at most two exact attempt job pages per pass, each capped at 100 jobs, prioritizing pending open PRs; a larger set is labelled partial. Only bounded run/job names, counts, status and times reach Docket. Logs, steps and test output do not. An ambiguous run, changed head, stale source or unavailable job page stays unknown or explicitly unavailable on the card.

The helper supports the installed production server at commit `19403f9` (reported as `0.2.1-dev.28+g19403f9`) and newer servers. Before each enabled GitHub or usage pass it reads the server's optional `/api/bootstrap.sync_capabilities` signal. Only a positive field capability enables newer payload fields. The older server has no signal, so GitHub PRs omit workflow-run timing and jobs, `delivery_ci`, and the queue facts and changed lines (sent only to a server advertising `github_queue_facts`), deployment records are sent only when `github_deployments` is advertised, the GraphQL quota record only when `github_rate_facts` is advertised, and usage final runs omit coverage and backlog metadata. For open PRs, the helper checks the last 20 comments for a Mergify queue cancellation and sends only its comment ID when `github_queue_cancellation` is advertised. A failed read or absent signal uses that same older shape, which current servers also accept. A source absent from the older server, such as `resource-cleanup`, is reported unavailable locally and never collected or posted. DKT-144 can install this helper before the server update, subject to its own host and owner gates.

## The worktrees source

Docket's container runs no git (B76), and couldn't follow a worktree whose `.git` file names a Windows path anyway, so without this source the Worktree view waits for the helper. This source reads each project's worktrees with the host's git and posts the facts. It runs independently and waits 2 minutes after posting before starting the next pass.

- **It only reads.** `GIT_OPTIONAL_LOCKS=0`, no fetch (including a partial clone's lazy fetch), no content filters, filesystem monitor or signature checks, and no shell. Git runs from its own folder with `-C`, so a `git.exe` inside a worktree can't stand in for it. Git's `safe.directory` check stays on.
- **It sends** paths, branch names, SHAs, counts, booleans and timestamps. `git status` output is counted and dropped, so **a file name is never kept, sent or logged**.
- **It's bounded:** two worktrees at a time, 20 seconds each, 210 seconds per pass. The budget covers a measured load of 675 trees at 438 trees per 120 seconds, with 25 seconds to spare. A read with no answer is sent as timed out, which Docket shows as Unknown. A pass that runs out of time is marked partial, so Docket removes nothing because of it, and the next pass carries on from where it stopped.
- **UNC and device paths are never touched,** because reading one would make Windows connect to that host.

Docket uses these facts only while they're under 10 minutes old. **To pick this source up on an installed helper, run the update steps below.**

## The git source

Docket's container runs no git (B76). Every 3 minutes this source reads, for each project with a repository folder, what Docket asks for in its settings (`GET /api/sync/git`), and posts the facts. Docket keeps all the judging.

- **What it reads:** each in-flight item's branches, or for an item with none the local branches that name its key (skipping any the owner said aren't active); each branch's trial merge with main and whether it has merged; a trial merge for each pair of different items' branches that share a declared part or a changed file; commits on a run's branches since a time; whether a run's commit is on main or a remote, and how many commits are on neither; and Docket's own install manifest on main.
- **It only reads.** The same rules as the worktrees source: `GIT_OPTIONAL_LOCKS=0`, no fetch, no checkout, no lazy fetch, no gc, filesystem monitor or signature checks, a short allowlisted environment, no shell, and `safe.directory` left on. A trial merge (`git merge-tree --write-tree`) writes its trees into a throwaway folder set as `GIT_OBJECT_DIRECTORY`, with the repository's objects as alternates; the folder is removed after the pass, so nothing is written to the repository.
- **The one kind of file name it sends:** the conflicting files a trial merge reports with `--name-only`, and only for a real conflict. At most 50 per merge, each at most 300 characters with no control characters; `more` says some were left out. **No other file name leaves this computer:** the files a branch changed are used here to decide which pairs to merge and are never sent, stored or logged, and nothing `git status` lists is read. **No file contents are sent.** From the install manifest it sends only Docket's install ID, keys, version IDs and hashes, parsed here.
- **Everything else it sends:** branch names, commit SHAs, times, counts and booleans.
- **It never reads through a link.** A repository folder or worktree whose path goes through a symbolic link or junction is reported unreadable, here and in the worktrees source: the link is looked at with `lstat`, never followed.
- **It's bounded:** 30 seconds a call, 2½ minutes a pass, two reads at a time, at most 300 pair merges a pass, and after three reads with no answer a project's pass stops asking. What a pass didn't reach is left out and the pass is marked incomplete, so Docket changes nothing because of it.
- **Either order of update works.** A Docket that doesn't know this source answers 404, and the runner skips it. A Docket that asks for less gets less read.

Docket uses these facts only while they're under 10 minutes old (about three passes); older, its radar says they're out of date and clears nothing. **To pick this source up on an installed helper, run the update steps below, after Docket itself is updated.**

## Install on Windows

The installed cleanup helper includes `lib/inspectors.mjs`, shared with the e2e process, loopback listener and fixture-folder launchers. For held register rows on Done work it rereads the exact target under the host capability and only posts a fresh absence or keyed never-started proof. It never stops or removes a held host resource. A present, changed, protected or unprovable row stays held for triage; the host-settle route is unavailable to ordinary clients. Updating the source checkout alone does not update the installed helper.

Docket's **Settings → Connections → GitHub** has these steps too. Run them in PowerShell from an up-to-date checkout of `main`. Install copies the tool to `%LOCALAPPDATA%\docket-sync\app`, so worktree cleanup can't remove it, and registers a per-user task at logon. **It doesn't start the task.**

```powershell
gh auth login
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\docket-sync\manage.ps1 -Action Install -WorktreeRoot 'C:\Users\erics\orca\workspaces\task-lite'
Start-ScheduledTask -TaskName 'Docket Sync'
node "$env:LOCALAPPDATA\docket-sync\app\docket-sync.mjs" status
```

To update, run `-Action Stop` from the installed copy, then `-Action Install` from the checkout, and start the task.

Install registers `conhost.exe --headless powershell.exe ... launch.ps1` on Windows build 17763 or newer, including reinstall. This avoids a Windows Terminal window when Terminal is the default console host. On older builds it retains the `powershell.exe -WindowStyle Hidden` action. If `conhost.exe` is missing on a newer build, Install fails before copying files or changing the task. Check the registered action with `(Get-ScheduledTask -TaskName 'Docket Sync').Actions` after the owner reinstalls it.

### Stop, disable, verify and remove

```powershell
$manage = "$env:LOCALAPPDATA\docket-sync\app\manage.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File $manage -Action Stop
powershell -NoProfile -ExecutionPolicy Bypass -File $manage -Action Disable
powershell -NoProfile -ExecutionPolicy Bypass -File $manage -Action Verify -Expect Stopped   # or Disabled, Removed
powershell -NoProfile -ExecutionPolicy Bypass -File $manage -Action Remove
```

- **Nothing ever kills a process.** Stop asks the collector over its pipe to finish and exit, then waits. If it doesn't exit in time, Stop reports failure and changes nothing else.
- **The collector is identified only by the PID it records at start**, with that process's start time, executable and script path. Any other process is neither touched nor counted.
- **Every action ends with a proof**, and a failed proof exits 1.
- **Remove** unregisters the task, then deletes only the known file names, then those folders if they're empty. It never deletes recursively. If any entry is a link or isn't a known file, it deletes nothing, lists the entry and exits 1.

### Check after installing

Only the real host can prove these, and the tests don't claim them:

1. `status` shows a last success after the first run, and Settings says **Connected**.
2. The task runs headlessly in your session without stealing focus, and that session can use your `gh` login.
3. `-Action Stop` passes its proof, and the task leaves `Running` by itself.

## Running and checking it

```text
node docket-sync.mjs start            Run in the foreground; one instance per state folder
node docket-sync.mjs once             Run every source once, then exit (1 if any failed)
node docket-sync.mjs status [--json]  Each source's last result, with no content
node docket-sync.mjs stop             Finish the current step and exit
```

| Setting | Default |
| --- | --- |
| `DOCKET_SYNC_URL` | `http://127.0.0.1:7420` |
| `DOCKET_SYNC_HOME` | `%LOCALAPPDATA%\docket-sync` |
| `DOCKET_SYNC_WORKTREE_ROOT` | Required for cleanup; Install passes `-WorktreeRoot` to the task |
| `DOCKET_SYNC_HOST_KEY_FILE` | Optional override; default `%LOCALAPPDATA%\docket-sync\host-capability` |

`state.json` holds each source's state and last result, written atomically. If it's damaged, it's kept as `state.json.corrupt-<ms>` and the sources read again from scratch, which is safe because records are idempotent. `sync.log` is capped at 256 KB with one rotation. `instance.json` identifies the running collector and holds its stop token.

**Docket needs local trust.** In protected mode the collector has no owner session, so its calls get 401. `status` shows `needs_local_trust`, and Settings shows the helper as not running.
