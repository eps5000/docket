# docket-promote (DKT-270)

The host runner watches owner acceptance events. Docket does not launch it. The owner installs it after the reviewed commit is merged and deployed. The runner uses the existing host capability in `%LOCALAPPDATA%\docket-sync\host-capability`; agent bearer tokens and MCP sessions cannot call the promotion routes. The capability stays outside the repository.

## Owner installation

From a clean checkout whose `HEAD` is the reviewed merge commit, prepare a private deploy config based on the host's deploy-live settings. Keep the same compose directory, dev environment and dev stage; set `runsRule` to `live` for unattended acceptance. The installer copies the current `tools/docket-deploy` engine and the promote files from that exact commit into `%LOCALAPPDATA%\docket-promote\app`. It does not run the Updater's installed engine. Run in the same interactive account as `docket-sync`, with Docker, `gh` authentication and the private host capability available:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\docket-promote\manage.ps1 -Action Install -ReviewedCommit <40-hex-reviewed-merge> -DeployLiveConfig <private-deploy-live-json>
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\docket-promote\app\manage.ps1" -Action Verify -Expect Installed
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\docket-promote\app\manage.ps1" -Action Start
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\docket-promote\app\manage.ps1" -Action Verify -Expect Running
```

The Scheduled Task is `Docket Promote` at logon, current interactive user, limited rights, and the reviewed app directory as its working directory. The action uses the shared headless conhost helper. Logs and the change cursor, started markers, stop request, manifest, ownership marker and private `deploy-live.json` are under `%LOCALAPPDATA%\docket-promote`; command output is never copied into Docket's `log_tail`. The launcher rotates its log at 1 MiB. `Status` and `Verify` compare installed file hashes with the reviewed commit; they also flag a bundled deploy engine that differs from `origin/main`. The coordinator must reinstall after engine changes (DKT-382). `Verify` additionally checks task action/state, process identity, private config and capability, Docker and `gh` access.

`Stop` writes a cooperative stop request and waits for the current command to finish; it does not kill a deploy. `Disable` stops and disables the task. `Remove` unregisters the owned task and removes only the reviewed app, config, manifest and ownership marker; it retains cursor and started markers. Use `-Action Status`, `-Action Verify -Expect Stopped|Disabled|Removed`, and `-Action Start` as needed. A partial or unproved state fails closed.

## Workflow switches and command behavior

These project Workflow lines require the owner's `propose_agent_file_change` approval before use:

```text
- Review environment: merge
- Promote command: node "%LOCALAPPDATA%\docket-promote\app\promote-command.mjs"
- Smoke command: node "%LOCALAPPDATA%\docket-promote\app\smoke-command.mjs"
```

`GET /agent/promote-config` supplies `accepted_commit` from the current owner-accepted packet's `built_from_commit`, or null when stale or absent. The runner requires 40 hex characters and passes it to both commands as `DOCKET_PROMOTE_ACCEPTED_SHA` in the child environment, without inserting it into a shell command. The command reads the live bootstrap version and uses GitHub ancestry: live equal to or ahead of accepted skips deploy; live behind accepted deploys that SHA using the bundled `docket-deploy.mjs deploy --sha <accepted> --config <private deploy-live.json>`. Diverged or unreadable history holds. Before deploy, it requires an idle Updater operation journal and no running `docket-deploy.mjs deploy` process. The Updater's serve-lifetime lock is not an active-operation signal. A missing/unreadable Updater config or active/unreadable journal holds. These checks are not atomic with other deploy entry points; DKT-381 tracks real serialization.

Only deploy exit 0 passes. Exit 10 can also mean CI or image pending, so it fails unless the earlier live ancestry check already skipped deploy. Held, rollback and rollback failure exits fail. The separate read-only smoke command requires `/readyz` status `ready` and a live bootstrap version commit equal to or descended from the accepted SHA. No command can run without the accepted SHA.

The host runner has an explicit 60 minute command timeout, above measured 25–26 second host Updater deploys including the dev stage. A timeout, including during a swap, reports failure and stops before smoke; the deploy engine's own readback and rollback govern outcomes when it finishes. After an external interruption an operator must inspect the live state and deploy journal. A marker is written before each command so a restart cannot repeat an uncertain operation. The first end-to-end acceptance proof waits for the next owner-accepted Docket release.

## Fake-only tests

```powershell
node --test tools/docket-promote/*.test.mjs
pnpm --filter @docket/server test dkt247-promote
```

Tests inject commands and HTTP; they do not call Docker, GitHub, a live Docket service, a Scheduled Task or the production host.
