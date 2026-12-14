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

`GET /agent/promote-config` serves a command only for an owner-accepted epic whose Workflow notes explicitly set `Production updates: agents`. The strict default is `owner`: review acceptance closes the epic without a promotion row, and only the owner can later use Update. The route binds the acceptance event to its decision and reviewed full commit, then checks that the packet is current, the epic is completed and not pinned, and the project still opts in before starting a deployment. A stale acceptance serves no new command. Once a deployment starts, its success or failure receipt is accepted even if the epic, packet, pin or switch changes. The runner deploys the accepted SHA once; the deploy command keeps its own health check, rollback and writer safety checks. It never runs the separate Production smoke command or sends a smoke receipt. A successful deploy is a deploy receipt, not an epic check. A failed deploy reports a bounded category and opens separate Bug work without reopening the epic. Document-only acceptance reports `no_code_release` without invoking a command.
The host runner has an explicit 60 minute command timeout, above measured 25–26 second host Updater deploys including the dev stage. On timeout it uses `taskkill /T` to stop the command tree and reports `promote_timeout_inspect`; if this happens mid-swap, docket-deploy cannot complete readback or rollback. The operator must inspect the live version, readiness and private `deploy-attempt-*.log` for backup and recovery steps before any manual recovery. The runner does not run smoke or retry. A marker is written before each command so a restart cannot repeat an uncertain operation. The first end-to-end acceptance proof waits for the next owner-accepted Docket release.

## Fake-only tests

```powershell
node --test tools/docket-promote/*.test.mjs
pnpm --filter @docket/server test dkt247-promote
```

Tests inject commands and HTTP; they do not call Docker, GitHub, a live Docket service, a Scheduled Task or the production host.
