# docket-promote (DKT-270)

The host runner watches owner acceptance events. Docket does not launch it. The owner installs it after the reviewed commit is merged and deployed. The runner uses the existing host capability in `%LOCALAPPDATA%\docket-sync\host-capability`; agent bearer tokens and MCP sessions cannot call the promotion routes. The capability stays outside the repository.

## Owner installation

From a clean checkout whose `HEAD` is the reviewed merge commit, supply the host's deploy-live source config. Its `devStage` must be `required`. The installer records that source path and writes a private promote copy with every other key unchanged and `runsRule: "live"` for unattended acceptance. `Verify` and `Start` compare every key except `runsRule` against the current source, so a source change requires reinstall. The installer copies the current `tools/docket-deploy` engine and the promote files from that exact commit into `%LOCALAPPDATA%\docket-promote\app`. It does not run the Updater's installed engine. Run in the same interactive account as `docket-sync`, with Docker, `gh` authentication and the private host capability available:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\docket-promote\manage.ps1 -Action Install -ReviewedCommit <40-hex-reviewed-merge> -DeployLiveConfig <private-deploy-live-json>
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\docket-promote\app\manage.ps1" -Action Verify -Expect Installed
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\docket-promote\app\manage.ps1" -Action Start
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\docket-promote\app\manage.ps1" -Action Verify -Expect Running
```

The Scheduled Task is `Docket Promote` at logon, current interactive user, limited rights, and the reviewed app directory as its working directory. The action uses the shared headless conhost helper. Logs and the change cursor, started markers, stop request, manifest, ownership marker and private `deploy-live.json` are under `%LOCALAPPDATA%\docket-promote`. Each deploy appends stdout and stderr, including the backup archive and any recovery steps, to a private `deploy-attempt-*.log` there; Docket receives only a bounded result category. The launcher rotates its own `promote.log` at 1 MiB. `Status` and `Verify` compare installed file hashes with the reviewed commit; they also flag a bundled deploy engine that differs from `origin/main`. The coordinator must reinstall after engine changes (DKT-382). `Verify` additionally checks task action/state, process identity, private config and capability, Docker and `gh` access.

`Stop` writes a cooperative stop request and waits for the current command to finish; it does not kill a deploy. `Disable` stops and disables the task. `Remove` unregisters the owned task and removes only the reviewed app, config, manifest and ownership marker; it retains cursor and started markers. Use `-Action Status`, `-Action Verify -Expect Stopped|Disabled|Removed`, and `-Action Start` as needed. A partial or unproved state fails closed.

## Workflow switches and command behavior

These project Workflow lines require the owner's `propose_agent_file_change` approval before use:

```text
- Review environment: merge
- Promote command: node "%LOCALAPPDATA%\docket-promote\app\promote-command.mjs"
- Smoke command: node "%LOCALAPPDATA%\docket-promote\app\smoke-command.mjs"
```

`GET /agent/promote-config` supplies `accepted_commit` from the current owner-accepted packet's `built_from_commit`, or null when stale, and a server-side `code_release` flag fixed at owner acceptance. New code-release Epic packets require a full 40-hex SHA. A legacy short code-release packet can be approved only when exactly one recorded full SHA matches; an ambiguous, unrecorded or absent code-release SHA is refused before an acceptance event or promotion row is written. Document-only Epic packets keep their prior owner-approval path. For `code_release: false`, the runner reports promote `no_code_release` without invoking a deploy and runs the smoke command in readiness-only mode; smoke requires `/readyz` status `ready` without reading a bootstrap commit. The resolved full SHA is fixed in a code-release acceptance event, so later commit reports cannot change that approval. For code releases, the runner passes the full SHA to both commands as `DOCKET_PROMOTE_ACCEPTED_SHA` in the child environment, without inserting it into a shell command. The command reads the live bootstrap version and uses GitHub ancestry: live equal to or ahead of accepted skips deploy; live behind accepted deploys that SHA using the bundled `docket-deploy.mjs deploy --sha <accepted> --config <private deploy-live.json>`. Diverged or unreadable history holds. Before an actual deploy, it requires an idle Updater operation journal and no running `docket-deploy.mjs deploy` process. An unrelated elevated Node process with an unreadable command line holds a needed deploy with its own `promote_process_inventory_unreadable` result category; an already-live release skips that writer check and proceeds to smoke. The Updater's serve-lifetime lock is not an active-operation signal. A missing/unreadable Updater config or active/unreadable journal holds. These checks are not atomic with other deploy entry points; DKT-381 tracks real serialization.

Only deploy exit 0 passes. Exit 10 can also mean CI or image pending, so it fails unless the earlier live ancestry check already skipped deploy. Preflight hold, exit 10, held, rolled back and rollback failure use distinct bounded result categories; inspect the private attempt log for the actual deploy output. For code releases, the separate read-only smoke command requires `/readyz` status `ready` and a live bootstrap version commit equal to or descended from the accepted SHA. A code-release command cannot run without the accepted SHA.

The host runner has an explicit 60 minute command timeout, above measured 25–26 second host Updater deploys including the dev stage. On timeout it uses `taskkill /T` to stop the command tree and reports `promote_timeout_inspect`; if this happens mid-swap, docket-deploy cannot complete readback or rollback. The operator must inspect the live version, readiness and private `deploy-attempt-*.log` for backup and recovery steps before any manual recovery. The runner does not run smoke or retry. A marker is written before each command so a restart cannot repeat an uncertain operation. The first end-to-end acceptance proof waits for the next owner-accepted Docket release.

## Fake-only tests

```powershell
node --test tools/docket-promote/*.test.mjs
pnpm --filter @docket/server test dkt247-promote
```

Tests inject commands and HTTP; they do not call Docker, GitHub, a live Docket service, a Scheduled Task or the production host.
