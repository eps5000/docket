# Docket chat runner

`docket-chats` runs the owner's Docket chats through local ACP agents. It needs Node 22.12 or newer, a local Docket server, a host capability key file and the agents' normal sign-ins. It stores no provider key. The Docket server URL must use loopback HTTP.

## Configure

Copy this folder to a host installation and create a private JSON config outside the checkout. `agents.json` contains the two starter presets: Claude (`@agentclientprotocol/claude-agent-acp@0.117.1`) and Codex (`@agentclientprotocol/codex-acp@2.12.0`). Copy the agent entries you want into `agents` in the config; no agent is selected as the Docket project default. The pinned `npx` commands install those adapters on first use and may use the agents' own network connections. Claude's adapter needs Claude Code 2.1.328 or newer. The preset entries record the minimum tested Node version and any declared Node engine; the runner checks both before launch.

On Windows, the runner starts `npx` through Node's `npx-cli.js` entrypoint with separate arguments. This avoids `.cmd` shell interpretation and needs the npm installation beside Node. Other ACP commands must be directly executable by Node's process launcher; a custom npm agent can use `npx` with a pinned package in `args`.

```json
{
  "agents": [
    { "name": "Claude", "command": "npx", "args": ["-y", "@agentclientprotocol/claude-agent-acp@0.117.1"], "sign_in_args": ["--cli", "auth", "login"], "node_engines": ">=22", "tested_node_min": "22.12.0" },
    { "name": "Codex", "command": "npx", "args": ["-y", "@agentclientprotocol/codex-acp@2.12.0"], "sign_in_args": ["cli", "login"], "tested_node_min": "22.12.0" }
  ],
  "repository": "/absolute/path/to/repository",
  "chatsFolder": "/absolute/path/to/chat-worktrees",
  "bridgePath": "/absolute/path/to/docket-mcp-bridge.mjs",
  "home": "/absolute/path/to/private/runner-home"
}
```

To add any ACP agent, add a unique name, its ACP start `command` and optional `args` to `agents`. For example, an installed agent whose ACP mode is `--acp` can use `{ "name": "Mine", "command": "my-agent", "args": ["--acp"] }`. The shipped Claude and Codex presets build their sign-in step from their pinned adapter command plus `sign_in_args`; on Windows the displayed command uses `npx.cmd` in PowerShell, while elsewhere it uses `npx` in a terminal. An exact older installed preset inherits the new step. Custom agents may use a free-text `sign_in` instruction, one plain-text line of at most 160 characters. Docket displays the step when the agent is signed out; it never runs it. Sign in using that agent's normal setup before choosing it in Docket. Never put a credential in a command, arguments, environment entry or config file. The runner checks each configured agent with ACP `initialize` and, where offered, `auth/status`; only an explicit method-not-found response with no auth methods implies ready. A timeout or other auth error reports unknown.

The project chat setting chooses `full` access in the chat worktree or `read` access. Read access rejects edit and command permission requests and chooses an offered read-only agent mode. ACP permission replies are a policy signal to the agent; OS isolation is outside ACP, so run only agents you trust under your own user account.

When an agent reports a quota limit with a known reset, the runner switches through the project's ordered fallback agents and starts a fresh session from Docket's seed pack. If no agent is available, the chat shows the earliest reset and waits for that turn to resume. A limit without a known reset or an unrecognized error fails plainly and offers a manual agent switch. The runner returns to the chat's chosen agent after its reset.

Permission requests need a recognized kind and explicit worktree locations; requests without a proved in-worktree path are rejected. Any link or Windows junction in a requested path is rejected, including one that currently points inside the worktree. The runner updates policy and selects the offered mode on each turn even when an ACP process is reused and `session/load` omits mode choices. It stops agent process trees when they go idle or fail to initialize.

## Launch

Windows: `powershell -NoProfile -File ./launch.ps1 -Node node -Config C:\path\config.json -DocketUrl http://127.0.0.1:7420 -HostKeyFile C:\path\host-capability`.

macOS/Linux: `./launch.sh /path/config.json http://127.0.0.1:7420 /path/host-capability`.

The launchers set `DOCKET_CHATS_URL` and `DOCKET_SYNC_HOST_KEY_FILE`; the key's contents never go in a command. The runner connects only to the configured loopback Docket URL. ACP agents manage their own network connections. The runner never logs owner message text.

On Windows, run `powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\docket-chats\manage.ps1 -Action Install` from the checkout root. It creates `%LOCALAPPDATA%\docket-chats\config.json` with both presets and a private chat folder if no config exists, uses loopback `http://127.0.0.1:7420`, and reads the host key from `%LOCALAPPDATA%\docket-sync\host-capability`. It copies known runtime files into `%LOCALAPPDATA%\docket-chats\app`, registers a hidden, limited, interactive logon Scheduled Task, starts it and confirms it reached Running. `-Action Verify` reads the task state. `-Action Remove` stops and unregisters it and removes only the known installed code files, preserving the config. Use `-Config`, `-DocketUrl`, `-HostKeyFile` or `-Node` to override the defaults; no capability contents go into the config or command.

Install can be repeated with the same options while this runner's task is running or stopped; it checks the full task action, stops a running task, refreshes the files, re-registers and starts it. It refuses to overwrite an unrelated or changed task.

For an existing config, Install updates only the exact formerly shipped Codex `npx -y @agentclientprotocol/codex-acp@2.14.0` entry to the current preset and names that migration in its result. Any agent entry the owner changed stays as it is.

Project custom ACP agents are added in Settings > Chats. Docket saves their nonsecret commands per project; the runner receives them on heartbeat, validates them again and checks their start and sign-in states. Agent credentials stay in the agent's normal local sign-in.

The production runner is installed after the owner's production Update. Agents start a separate dev runner for the epic release review; this ticket's fake-ACP tests do not run a real chat.

## SSH worker machines

Remote Windows SSH hosts are held until private folder ACL enforcement is available; the adapter refuses to copy bridge credentials there. This does not affect a Windows runner connecting to a Linux SSH host.

An SSH machine uses an alias from the owner's OpenSSH config and an absolute remote work folder. Node 22, git, the chosen ACP agent, repository access and its sign-in must already work on that machine. Check it from this checkout with `node tools/docket-chats/check-ssh.mjs CONFIG_JSON SSH_ALIAS /absolute/remote/workers`; on Windows, `manage.ps1 -Action CheckMachine -Config CONFIG_JSON -Target SSH_ALIAS -WorkDir /absolute/remote/workers` runs the same check. The report gives Node and git versions and an ACP initialize result for every configured agent. The alias is passed to system `ssh` as an argument; the runner never constructs a local shell command.

For each dispatch, the SSH adapter clones or resumes that project's repository under the remote work folder and fetches the dispatch's main branch before starting the worker branch. It runs the ACP process over `ssh -T` stdio. The adapter copies the installed Docket bridge into a private dispatch folder, starts a loopback proxy there, and opens an SSH reverse forward to a gateway bound to `127.0.0.1` on this PC. The proxy requires a separate private URL key and adds the dispatch gateway key. Its URL stays stable across park and wake so the bridge can recover the saved run credential. The gateway accepts only that key and forwards only `/mcp` and `/agent/changes/wait`; Docket continues to check the worker's run credential. At dispatch end the gateway key is revoked, the tunnel closes, and the remote private folder, including its credential, is removed when the host is reachable. Docket's listening address and Host and Origin allowlists do not change.

The remote worktree remains for resume and guarded cleanup. DKT-451 supplies per-agent remote sign-in and GitHub credential handoff; this adapter assumes the SSH host already has the access it needs. A machine that becomes unreachable is reported as a dead process; Docket's two-minute supervision grace and lost-worker takeover rules decide when its slot is released.

## Box worker machines

The provider `list` command must return a complete JSON array or an object containing a box array; unreadable output never proves absence.

A box machine config names a provider and supplies `create`, `reach`, `list` and `delete` command arrays. Each command is executed directly, with `{name}` replaced by the one dispatch's `docket-<dispatch-id>` box name; no shell is launched. Optional `setup` runs after reach, and `target` is the SSH alias template (default `{name}`). `work_dir` is the absolute remote worker folder. A box uses the SSH adapter for the worker, bridge and private gateway. The runner checks that every local commit is on a live origin branch, the tree is clean and there is no stash before deleting a parked box; otherwise it keeps the box with a plain reason. DKT-527 owns asynchronous teardown of boxes left after the runner loses custody. A clean parked run's private resume credential is held in the runner's user-private home until the run ends, so a wake can create a new box.

`providers.json` ships a Namespace starting configuration from the 2026-12-12 pilot: `devbox create` with `builtin:default`, Linux amd64, size s, a 45-minute idle timeout, three slots and an estimated USD 0.24 per hour. Change size to m for test-heavy work. The CLI must already be signed in; the image has Node 22, pnpm, Docker and Codex. On Windows the adapter uses `C:/Windows/System32/OpenSSH/ssh.exe`, since Git Bash's `ssh` could not resolve the Namespace host in the pilot. `--from` cannot be combined with `--platform`. The real-box lifecycle check belongs to the DKT-278 release under its USD 2 cap; runner tests use a fake provider and spend no cloud money.

If the host is unreachable when a dispatch ends, its private folder cannot be removed and the ended dispatch is not retained for a later sweep. The gateway key is revoked, so its saved credential cannot reach Docket through that dispatch; remove the folder manually after the host returns until a durable cleanup ledger is available.

The focused gateway test is `node --test tools/docket-chats/tests/workers-gateway.test.mjs`. The SSH integration test is `node --test tools/docket-chats/tests/workers-ssh.integration.mjs`; it builds a disposable sshd image, uses a free host port, a fake ACP agent and fake Docket MCP endpoint, then stops and removes only its own container and image. `server/tests/integration/dkt448-ssh-wake.test.ts` checks park and wake through sshd against a disposable real Docket. The real Docket lost-worker grace remains covered by `server/tests/contract/dkt413-supervision.test.ts`.
