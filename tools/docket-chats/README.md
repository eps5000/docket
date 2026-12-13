# Docket chat runner

`docket-chats` runs the owner's Docket chats through local ACP agents. It needs Node 22.12 or newer, a local Docket server, a host capability key file and the agents' normal sign-ins. It stores no provider key. The Docket server URL must use loopback HTTP.

## Configure

Copy this folder to a host installation and create a private JSON config outside the checkout. `agents.json` contains the two starter presets: Claude (`@agentclientprotocol/claude-agent-acp@0.117.1`) and Codex (`@agentclientprotocol/codex-acp@2.12.0`). Copy the agent entries you want into `agents` in the config; no agent is selected as the Docket project default. The pinned `npx` commands install those adapters on first use and may use the agents' own network connections. Claude's adapter needs Claude Code 2.1.328 or newer. The preset entries record the minimum tested Node version and any declared Node engine; the runner checks both before launch.

On Windows, the runner starts `npx` through Node's `npx-cli.js` entrypoint with separate arguments. This avoids `.cmd` shell interpretation and needs the npm installation beside Node. Other ACP commands must be directly executable by Node's process launcher; a custom npm agent can use `npx` with a pinned package in `args`.

```json
{
  "agents": [
    { "name": "Claude", "command": "npx", "args": ["-y", "@agentclientprotocol/claude-agent-acp@0.117.1"], "node_engines": ">=22", "tested_node_min": "22.12.0" },
    { "name": "Codex", "command": "npx", "args": ["-y", "@agentclientprotocol/codex-acp@2.12.0"], "tested_node_min": "22.12.0" }
  ],
  "repository": "/absolute/path/to/repository",
  "chatsFolder": "/absolute/path/to/chat-worktrees",
  "bridgePath": "/absolute/path/to/docket-mcp-bridge.mjs",
  "home": "/absolute/path/to/private/runner-home"
}
```

To add any ACP agent, add a unique name, its ACP start `command` and optional `args` to `agents`. For example, an installed agent whose ACP mode is `--acp` can use `{ "name": "Mine", "command": "my-agent", "args": ["--acp"] }`. Sign in using that agent's normal setup before choosing it in Docket. Never put a credential in a command, arguments, environment entry or config file. The runner checks each configured agent with ACP `initialize` and, where offered, `auth/status`; a missing auth status reports unknown instead of guessing that it is signed in.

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
