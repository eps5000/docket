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

## Requested workers

A reviewer, verifier, planner or investigator that a producer requested works in `<workersFolder>/<dispatch ID>`, detached at the commit to review or at the latest main. Its run credential is in `<home>/run-resume`, apart from the producer's own on the same PC. Reviewers, verifiers and investigators get the agent's read-only mode where it offers one, with the rules of `read` access; another agent may run commands in its folder but not edit. At the end a folder without changes or own commits is removed. Any other is kept, and the log names its dispatch.

## SSH worker machines

Remote Windows SSH hosts are held until private folder ACL enforcement is available; the adapter refuses to copy bridge credentials there. This does not affect a Windows runner connecting to a Linux SSH host.

An SSH machine uses an alias from the owner's OpenSSH config and an absolute remote work folder. Node 22, git, the chosen ACP agent, repository access and its sign-in must already work on that machine. Check it from this checkout with `node tools/docket-chats/check-ssh.mjs CONFIG_JSON SSH_ALIAS /absolute/remote/workers`; on Windows, `manage.ps1 -Action CheckMachine -Config CONFIG_JSON -Target SSH_ALIAS -WorkDir /absolute/remote/workers` runs the same check. The report gives Node and git versions and an ACP initialize result for every configured agent. The alias is passed to system `ssh` as an argument; the runner never constructs a local shell command.

For each dispatch, the SSH adapter clones or resumes that project's repository under the remote work folder and fetches the dispatch's main branch before starting the worker branch. It runs the ACP process over `ssh -T` stdio. The adapter copies the installed Docket bridge into a private dispatch folder, starts a loopback proxy there, and opens an SSH reverse forward to a gateway bound to `127.0.0.1` on this PC. The proxy requires a separate private URL key and adds the dispatch gateway key. Its URL stays stable across park and wake so the bridge can recover the saved run credential. The gateway accepts only that key and forwards only `/mcp` and `/agent/changes/wait`; Docket continues to check the worker's run credential. At dispatch end the gateway key is revoked, the tunnel closes, and the remote private folder, including its credential, is removed when the host is reachable. Docket's listening address and Host and Origin allowlists do not change.

The remote worktree remains for resume and for DKT-449's guarded cleanup, also that of a requested worker (DKT-531). A machine that becomes unreachable is reported as a dead process; Docket's two-minute supervision grace and lost-worker takeover rules decide when its slot is released.

If the host is unreachable when a dispatch ends, its private folder cannot be removed and the ended dispatch is not retained for a later sweep. The gateway key is revoked, so its saved credential cannot reach Docket through that dispatch; remove the folder manually after the host returns until a durable cleanup ledger is available.

The focused gateway test is `node --test tools/docket-chats/tests/workers-gateway.test.mjs`. The SSH integration test is `node --test tools/docket-chats/tests/workers-ssh.integration.mjs`; it builds a disposable sshd image, uses a free host port, a fake ACP agent and fake Docket MCP endpoint, then stops and removes only its own container and image. `server/tests/integration/dkt448-ssh-wake.test.ts` checks park and wake through sshd against a disposable real Docket. The real Docket lost-worker grace remains covered by `server/tests/contract/dkt413-supervision.test.ts`.

## Sign-ins and the GitHub token on other machines

An SSH machine or a cloud box gets two things from this PC for each launch of a worker, and only into that dispatch's private folder (`<work_dir>/.docket-runner/<dispatch>`, readable by its user only). Docket never holds either ([DKT-451](../../docs/decisions/DKT-451.md)).

- **The agent's sign-in**, when Settings > Workers says "Copy my sign-in from this PC" for that agent. The runner copies only the shipped presets' sign-in files: Codex's `auth.json` (from `CODEX_HOME`, or `~/.codex`) and the `claudeAiOauth` part of Claude's `.credentials.json` (from `CLAUDE_CONFIG_DIR`, or `~/.claude`; never its MCP servers' or plugins' tokens), and starts the agent there with that variable pointing at the copy. Any other agent, and a sign-in kept in the system keychain (Claude on macOS, Codex with `cli_auth_credentials_store = "keyring"`), uses "Signed in on that machine": sign in there once. In copy mode that agent doesn't use its own settings folder on the machine, and its sessions go with the copy. A remote worker that refreshes the sign-in can sign this PC's agent out; then sign in again here.
- **The project's GitHub token**, if one is saved. Create a fine-grained token limited to the project's repositories, then save it with `manage.ps1 -Action GitHubToken -Project DKT` (a hidden prompt; `-Clear` removes it), or elsewhere with `read -rs T && printf '%s' "$T" | node tools/docket-chats/save-github-token.mjs RUNNER_HOME DKT; unset T` (a hidden prompt; the token goes on stdin, never as an argument or into a file). Git gets it through an askpass program in the private folder that answers `https://github.com` only, with every credential helper switched off, so it is never in a URL, `.git/config`, an argument or a file outside the private folder; the agent also gets `GH_TOKEN` and a `gh` setting there. Without a token an SSH machine uses its own Git access; a box can then clone public repositories only. The runner tells Docket which projects have a token, never the token.

The sign-in and the token are wiped once the launch is over: on a box when its agent is proven stopped (also on a box that is kept), on an SSH machine when the worker parks or stops (in the background) or ends (with the whole folder). If the machine can't be reached then, they stay in the private folder until the dispatch starts or ends there again; remove the folder by hand if the machine is retired. On an SSH machine, a Codex worker's `CODEX_CONFIG` there is merged under the runner's settings, so its other values stay.

## Cloud boxes

`lib/workers/box-loop.mjs` runs one worker on a cloud box: it carries out what `box-state.mjs` decides, with the provider commands of `boxes.mjs` and the SSH adapter. It is switched on in the installed runner (DKT-701), and no setting changes that: the runner tells Docket that it runs boxes (`x-docket-runner-boxes: yes`) once Docket has named its instance, and an older runner, which doesn't, is never offered a box. Nothing runs on a box until you add a box machine in Settings, Workers. The owner sees each box that a worker left behind in Agents, Workers, with what to do. What happens at each step is in [DKT-563](../../docs/decisions/DKT-563.md). `<home>/workers/boxes` holds one record for each box, without secrets, and only one runner can have it open; `<home>/workers/state.json` holds the lease. A box whose record can't be read or saved is left alone and named in the log. `providers.json` has the commands of known providers for the settings of a machine. The runner reads it (at start, then once a minute) and sends its presets to Docket with the worker heartbeat, so that Settings, Workers can fill a box provider from one ([DKT-787](../../docs/decisions/DKT-787.md)). Only the preset keys a box machine uses travel, and anything secret-shaped is masked: never put a credential in it. A machine's config still comes from Docket.

`server/tests/integration/dkt563-box-loop.test.ts` runs the loop against a disposable Docket and a made-up provider, and the SSH integration test takes one worker through it over sshd.
