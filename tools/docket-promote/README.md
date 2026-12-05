# docket-promote

`docket-promote` is a host tool for DKT-247's built-in Release. Docket never starts it or an agent. It watches owner acceptance events, reads the saved project Workflow switches, runs the configured promote command once, then the smoke command once. The server records each result and moves the epic through `applyTransitions` when the `release` engine group is enabled.

No command is configured by default. A project with no Review environment switch uses `merge`; missing Promote and Smoke commands are `none`. Configure and approve both commands before accepting a release. If the runner sees an accept while either command is absent, it leaves that release in Review for a new owner-reviewed attempt; adding a command later does not retroactively execute the old event. For Docket, any future production command must use the existing `tools/docket-deploy` gates; this tool neither installs nor calls that deploy tool by default.

The host uses the same private capability as `docket-sync` (`DOCKET_HOST_RECEIPT_KEY` on the server). The credential must be at least 32 characters and stored in a private file outside the repository. The runner sends it to `/agent/changes/wait`, `GET /agent/promote-config`, and `POST /agent/promote-result`. A bearer agent token cannot call the promotion routes. Remote URLs require HTTPS.

Run in the foreground only after the owner has provisioned the service and approved the Workflow switches:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\docket-promote\launch.ps1 -Node node -Url http://127.0.0.1:7420 -CapabilityFile <private-host-capability-file> -StateDir <private-state-dir> -CommandWorkdir <reviewed-command-workdir>
```

The state directory holds the change cursor and an exclusive marker written **before** each promote or smoke command starts. A restart can continue with smoke after a recorded promote, but cannot re-execute an already started command. Each event's cursor resolves its exact owner accept decision; a canceled, superseded or pinned release yields no command, and each step rechecks that state before dispatch. A crash before a result is recorded can leave a release in Review for producer triage. A failed promote or smoke gets one producer problem and is never retried by the runner. `log_tail` contains only fixed exit/timeout categories, not command output. Each command has a ten-minute timeout (maximum one hour when using the library); on timeout it awaits verified process-tree termination or reports `termination_unconfirmed`. A pruned change cursor stops the runner for investigation rather than silently skipping acceptances. The operator must review how the host starts and stops this tool; this repository provides no registration or scheduler action.

Tests use injected fake commands and fake HTTP only:

```powershell
node --test tools/docket-promote/docket-promote.test.mjs
pnpm --filter @docket/server test dkt247-promote
```
