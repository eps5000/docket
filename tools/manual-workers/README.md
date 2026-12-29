# Manual Orca workers

The coordinator runs these files directly from a trusted checkout on the Windows host.
Replace the old provisioning command in the host runbook with the command below.
Retire the external script and YAML. Do not sync copies back to a producer directory.
Use a reviewed revision for the fresh-box proof and the updated main checkout after merge.
The installed Chats runner does not participate or need a restart.

## Prepare an empty box

Wait for all work on that box to finish. Only the coordinator removes its old SSH
process and confirms the legacy Docket listeners are gone. Never reuse an occupied
box for verification. Prefer a fresh image so legacy profiles and token files are absent.
Check that the SSH alias has no configured reverse forwards.

From the repository root in Git Bash, use Node 22.18+ and set CODEX_AUTH to the
absolute Windows path of the private Codex credential outside the checkout.
DEVBOX and ORCA default to their installations under LOCALAPPDATA/Programs,
SSH to Windows OpenSSH under SYSTEMROOT, and ART_ROOT to APPDATA/orca/orcad-artifacts.
Overrides are Windows paths. Also export these private host settings before provisioning.

| Variable | Required value |
| --- | --- |
| REMOTE_CODEX_FILE | Absolute destination on the box expected by Codex for sign-in |
| REMOTE_DEPLOY_KEY | Absolute path for the repository key in the box user's SSH directory |
| WORKER_REPO | GitHub owner/repository slug |
| WORKER_AUTHOR | Public GitHub username for commits |
| WORKER_EMAIL | Corresponding public GitHub noreply address |

Keep these values outside the repository. The coordinator needs the cached Orca runtime, devbox
CLI and existing host permissions for pairing and repository deploy keys.

```sh
bash tools/manual-workers/remote-worker-provision.sh "$box"
```

Repeat after a box start. The persistent SSH session forwards host loopback to
Orca on box loopback port 6768 and keeps the box awake. It publishes no Docket
service. The provisioning command renders the bridge from the same checkout.

## Give one worker access

In a dedicated host terminal for each placement, pick a fresh identifier made of
letters, digits, underscores and hyphens (up to 96 characters).

```sh
node tools/manual-workers/channel.mjs "$box" "$worker"
```

The default upstream is production. For a rehearsal worker append `dev` as the
third argument instead. Release check 2 needs an SSH worker on the rehearsal
project in docket-dev. A channel never targets both services. Only the host
selects the upstream. Wait for Ready. Pass only the identifier in the worker brief. Have the worker
set `DOCKET_WORKER_ID` to that value for each shell invoking the usual helper.

```sh
export DOCKET_WORKER_ID=example_worker
node -e "require('/workspaces/_producer/docket-mcp.cjs')({clientName:'codex'}).then(async c=>{await c.list();await c.close()})"
/workspaces/_producer/docket-wait.sh --timeout 60
```

Keep the host command running through the worker's final report. Ctrl+C ends
access. SSH termination also revokes the listener. A hard stop may leave an inert
file in the worker's private directory. Never reuse identifiers. Resume credentials
are bound to the channel URL, so replacing a lost channel may require run recovery.
Workers share a Unix account. File modes protect against other accounts only.

The SSH forward binds both ends to loopback. The worker receives a distinct key
over SSH stdin. The gateway checks it and strips it before contacting the selected upstream.
The supported routes are query-free /mcp (POST for initialization, claims, heartbeats,
commit reports and other tool calls, GET for session recovery streams, DELETE for
session close) and GET /agent/changes/wait for authenticated change long polling.
The JS client uses MCP only. Use the provisioned docket-wait.sh for long polls.
Run production ancestry waits from the worker checkout. The script takes the channel address and key from the same worker record, ignoring URL overrides.
Owner and host HTTP paths stop at the gateway. Docket's own host capability
check must be verified separately on the host.
