# Box provider command contract

The host runner invokes trusted provider commands on the owner's PC. A preset supplies argument arrays. The runner substitutes its own box name for `{name}` and starts the executable directly. Treat a provider's command configuration as code with access to that provider's account. Keep the project setup command separate.

## Commands and answers

| Command | Contract |
| --- | --- |
| `list` | Return one JSON array of names across all pages. Return a nonzero exit if any page fails. Only a complete listing can establish absence. |
| `create {name}` | Create one named box. On success exit zero with empty output. |
| `reach {name}` | Prepare SSH access on this PC. Renew before each connection when `reach_each_connect` is true (default false). |
| `stop {name}` | Optional. Use only with `stop_keeps_files: true`. Preserve the workspace. |
| `delete {name}` | Remove the named box and revoke its access tokens. |
| `check` | Run list and report “works” or a plain reason. Idle checks must leave boxes untouched. |

A successful command answers **done**. Only a recorded whole provider answer can mean **refused**. Everything else, including timeouts, partial lists and ambiguous failures, is **unclear**. The command layer makes no retries or lifecycle decisions. See [DKT-680](decisions/DKT-680.md) for the Namespace answers and legacy list forms.

### Daytona wrapper

The Daytona integration reserves `docket-box daytona <verb> [{name}] [flags]`. The runner resolves `docket-box` to Node and its bundled script. Machine settings supply `--region`, `--auto-stop` and `--auto-archive`. Project settings resolved at claim supply `--cpu`, `--memory`, `--disk`, `--auto-delete` and, for a Dockerfile, `--snapshot`.

The runner appends the pinned `box_settings.create_flags` to create. Daytona labels are `docket=true`, `instance` (the Docket instance) and `dispatch` (the original dispatch ID). A project retention of `never` becomes a negative auto-delete interval. List follows every cursor without filtering labels. A missing or repeated cursor before the final null makes the result unclear. Check runs the same listing without printing names. It reports `works`, `no key saved`, `key not accepted` or `could not list sandboxes`.

The wrapper emits one fixed refusal line as the entire output on known failures.

| Observed response | Line |
| --- | --- |
| HTTP 409, sandbox with that name already exists | `refused: exists` |
| HTTP 400, total memory, CPU or disk limit exceeded | `refused: capacity` |
| HTTP 401 or 403 on a lifecycle call | `refused: key` |
| Access denied on a snapshot call | `refused: snapshot_rights` |

Other failures exit nonzero with a masked, fixed `unclear: <word>`. Never print a provider response body. For reach, create an SSH token, register it for masking and write a private included SSH entry with `Host <name>.daytona.docket`, the token as User, HostName `ssh.app.daytona.io` and a private UserKnownHostsFile. Pin the gateway key on first use.

## Provider keys

Run `./manage.ps1 save-provider-key daytona` in the runner folder and enter the key at the hidden prompt. Repeat to replace it. The command reads the installed scheduled task’s configuration. If you installed under a different task name, pass the same `-TaskName`. The task must belong to this runner and its configuration must pass the runner’s startup validation. Use fully qualified paths for both the configuration file and the runner home. On Windows, include the drive or UNC share. If lookup fails, the command leaves existing keys untouched. Use a lowercase provider identifier starting with a letter, up to 40 letters, digits or hyphens. Keys contain 16–4096 visible ASCII characters. The runner stores one file per provider under its private home in `provider-keys`. Protect that directory as you do the runner's other credentials.

The runner reads the current key for each provider command, registers it for masking and sets `DOCKET_BOX_KEY` only in that child's environment. Never put it in arguments, diagnostics, records, exports, SSH configuration or a box. A wrapper must keep it out of child processes and telemetry. Setup, agent and SSH commands receive no provider key.

The heartbeat header `x-docket-runner-provider-keys` carries base64url JSON, at most 4096 characters. The local machine's `provider_keys` fact maps each saved provider to `{ saved_at }` in UTC with milliseconds. An empty object clears the fact's entries. A missing or malformed header preserves the previous report. A save time alone says nothing about provider acceptance. The optional boolean `accepted` records a successful command (true) or a lifecycle 401 or 403 (false) for this saved key. Other errors leave the observation unchanged. A replacement key starts with no observation. See [DKT-739](decisions/DKT-739.md).

## Docket link

- `docket_link: "forward"` (default) uses SSH reverse port forwarding with `-R`.
- `docket_link: "stream"` uses an ordinary SSH command after `markBox` and before agent startup. Run `env DOCKET_LAUNCH_ID=<id> node <folder>/remote-proxy.cjs <spec> --upstream stdio`. The proxy listens on loopback and sends each request over its own HTTP/2 stream on stdin and stdout. The host binds the HTTP/2 server to the SSH child's pipes and forwards to the same authenticated local gateway. Only `/mcp` and `/agent/changes/wait` are allowed. Other routes return 403.

The stream proxy exits on stdin closure. Its launch ID lets the 90-second stop and finish find it. On loss, reconnect on the same port, renewing reach first when required. After three unsuccessful attempts within 60 seconds report `link_lost`. Only the agent's own stream proves its life.

## Optional snapshots

Providers supporting Dockerfiles supply both `snapshot_ensure` and `snapshot_prune`. For Daytona, read the Dockerfile at latest origin main. Name the snapshot `docket-<project>-<12 hex>` from its bytes and the project's size.

1. Before create, run `snapshot-ensure <snapshot> --dockerfile <path> --cpu <n> --memory <n> --disk <n>`. Serialize builds of the same name. Reuse an active snapshot or build with `Image.fromDockerfile` using the file's folder as context. Wait up to 30 minutes for active status.
2. After a new build becomes active, `snapshot-prune <project> --keep <snapshot>` deletes only older Docket-built snapshots for that project unused by any listed sandbox.
3. Pass `--snapshot <snapshot>` to create. Run any project setup after startup. Missing snapshot rights fail the ticket's start. Never silently substitute setup for the requested image.
