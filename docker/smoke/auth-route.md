# DKT-34 no-copy client startup boundary

**Historical fake/source-only artifact.** DKT-1 decision
`dec_01M8QW93HY9GHBQY2JJ4ER6A17` supersedes its task-only API credential
premise: the real pilot uses installed Codex and Claude and their Orca worker
forms with their own existing logins. This harness is not a prerequisite for
DKT-10 and does not prove a real client route. Use the current
[real-client smoke kit](README.md) for disposable-instance instructions.

At its DKT-34 checkpoint, this source artifact was proposed for DKT-10; it does not
authenticate or start a client. `auth-route.mjs` performs a read-only, hash-only
preflight and reports `STOP` under that superseded task-only authentication model.
Never treat its output as a four-client smoke receipt or an owner verdict.

## Synthetic containment contract

`validateTaskLayout` revalidates the route and requires fresh, empty `home`,
`roaming`, `local`, `temp`, `codex`, and `claude` directories beneath the
task profile. Each must be an actual directory, not a link or redirected path.
The profile root may contain only those six directories. Any preseeded file,
including a copied default credential, is a hard STOP before a broker issue.
The fake-process
environment uses task-only home/profile/temp/XDG paths and drops inherited
auth names. The harness creates no real profile or credential.

| Surface          | Candidate native policy                                                                                                                                                           | Required real proof                                                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installed Codex  | Task-only `CODEX_HOME`; only disposable Docket HTTP MCP; `shell_environment_policy` with `inherit=core`, `ignore_default_excludes=false`, and explicit credential-name exclusions | Effective installed config and overlays, separate execution identity, managed hooks/notify/stdio MCP review, and native subprocess canaries                                         |
| Installed Claude | Task-only `CLAUDE_CONFIG_DIR`; `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`; `--restricted --tools "" --strict-mcp-config --mcp-config <task-only Docket config>`                         | Version at least 2.1.251 for the modelled scrub, managed settings/MCP/hooks/helpers review, and native canaries for command/code/file/extra MCP and hook/helper subprocess exposure |
| Orca Codex       | Installed Codex policy plus exact Orca Dispatch/terminal binding                                                                                                                  | Observe task environment and tool canary in the actual worker process; match exact Dispatch and terminal                                                                            |
| Orca Claude      | Installed Claude policy plus exact Orca Dispatch/terminal binding                                                                                                                 | Observe effective tools/MCP and task environment in the actual worker process; match exact Dispatch and terminal                                                                    |

`nativeContainmentCandidate` only returns a policy object; it does not install
or enforce it. `assessSyntheticCanary` checks caller-supplied observations.
A fake unfiltered child receives a task-only canary; modelled filtered tool,
hook, helper, notify, and stdio MCP children do not. The result is
`SYNTHETIC_CANDIDATE_ONLY`, without canary values. The Orca binding assessor
accepts exact Dispatch and terminal identifiers only in synthetic mode; real
mode always returns `STOP_ORCA_DISPATCH_BINDING_UNPROVEN`.
The fake child filter models Claude's documented `CLAUDE_CONFIG_DIR` removal
from v2.1.251 and task-only temp/XDG inheritance only; it does not replicate
the native scrub. The modelled Codex shell policy does not establish coverage
of hooks, notify commands, or stdio MCP servers; each needs real canary proof.

## Historical candidate route

- **Installed Codex:** Create an absolute task-only `CODEX_HOME` before launch.
  One-process `cli_auth_credentials_store=ephemeral` and an invocation-only MCP
  override are candidates. A fresh ChatGPT login must occur in that **same**
  process; an ephemeral login in a separate `codex login` process cannot carry
  over. An approved API/access-token or managed identity route is another
  candidate. Never reuse default `auth.json`.
- **Installed Claude:** Use an absolute task-only `CLAUDE_CONFIG_DIR` and home
  with strict invocation-only MCP config. Fresh task-only login or an approved
  process-injected API/OAuth credential is needed; never copy default
  `.credentials.json`. Console keyless sign-in may reside outside
  `CLAUDE_CONFIG_DIR` and requires a separate boundary proof.
- **Orca Codex and Orca Claude:** A custom terminal running the isolated
  process, followed by `worker-start --terminal`, is a candidate. Prove that
  the terminal preserves task-only startup and authorized auth on the exact
  Dispatch.

The custom-terminal path is documented by the installed Orca CLI but remains a
**candidate** until an independent process-level test proves its environment and
the worker Dispatch binds to that exact terminal. Standard `worker-start --agent`
does not offer a per-worker environment flag. No command may place a credential
value in terminal arguments, a command string, Docket evidence, logs, or source.
The preflight lists environment variable **names** as candidates only; a name
does not prove a usable token, approved provider, billing choice, or startup
boundary. The fake-process guard compares default/project hashes before and
after and throws STOP with logical labels on drift. Real client launching is
intentionally absent pending an independently reviewed auth source.

## Historical child process containment gate

An API key placed in a client environment can also reach its shell, tool, or
other child processes. The fake-client test demonstrates this inheritance for
all four named surfaces, then demonstrates stripping in a **test-only** child
environment. `fakeToolEnvironment` is a model, not a hook into Codex, Claude,
or Orca, and it cannot establish real containment.

For a real Codex pilot, independently review the installed version's
`shell_environment_policy` with `inherit=core`,
`ignore_default_excludes=false`, and an explicit API-key exclusion. Prove with
an artificial canary that commands do not inherit it. This filter alone does
not prevent reads from credential files or helpers, so the process also needs
a separate least-privilege execution identity and a task-only profile. Review
managed hooks, notify commands, and stdio MCP launch paths and prove with
separate native subprocess canaries that none inherits a credential.

For a real Claude pilot, `--restricted --tools "" --strict-mcp-config` plus
`--mcp-config` pointing to a task-only file for the exact Docket route is a
candidate for removing built-in command, code, and file tools while retaining
only Docket MCP. Set `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`; official docs say it
strips many credentials from Bash, hook, and stdio MCP subprocess environments,
but leaves some names and values, including GitHub tokens and proxy settings.
Require Claude v2.1.251 or later for the modelled scrub: earlier versions
remove only `ANTHROPIC_API_KEY` and `AWS_SECRET_ACCESS_KEY` from those child
environments. The task-only Docket MCP entry must specify `type: "http"` and
the exact `127.0.0.2:7421/mcp` URL.
Review installed-version behavior, managed settings/MCP, hooks, and helpers,
and prove actual subprocess canaries are absent. If tool or hook/helper
containment cannot be proven, STOP that surface. Orca
Codex and Orca Claude need separate proof that their actual Dispatch uses the
reviewed task-only startup and tool policy; a custom terminal alone is not
that proof.

DKT-35 owns the separate `provider.issue` and launcher adapter. The agreed
interface uses frozen task/surface/scope/Docket destination/Dispatch/account/
billing metadata and a revocable short-lived lease. DKT-34 does not handle
credential bytes. The broker must validate task layout and hash-only custody
before issue, then revoke on STOP, drift, or release. Integrate the two source
branches only after a separate review.

The safe source-only order for the future Claude launcher is: validate an
empty task layout; acquire the approved lease; write only
`<profile>/claude/mcp.json` with the exact HTTP Docket entry; verify its
hash with `verifyTaskMcpConfig`; then start the reviewed native process.
Build the policy and config path from `validateRoute`'s canonical `route.profile`
string, including on Windows. `verifyTaskMcpConfig` revalidates the route and
profile root, rejects links or redirected directories, requires the five other
task directories to remain empty, and permits exactly the pinned `mcp.json`
inside `claude/`. If this check or any subsequent identity check fails, the
broker revokes the lease with STOP before launch. The helper returns only
`CONFIG_CANDIDATE_ONLY`; it never writes the file or authorizes launch.

Any task-only broker lease must be short-lived, least-privilege, bound to the
approved account and billing context, restricted to the intended surface, and
revoked on STOP, default/project drift, or release. No real key, lease, client,
Docker resource, or host action is exercised by this harness.

## Historical proposed gate sequence (superseded)

1. Owner settles only the material account/auth-source choice after the options
   and costs are presented. A new API key or broker is never inferred from an
   existing subscription. Independent review checks current official client
   behavior and the proposed provider without accessing existing credentials.
2. Confirm a unique sample-seeded container and volume, exact
   `127.0.0.2:7421` bind, and unchanged identities of live 7420 and the dev
   instance. The pure manifest check returns `IDENTITY_CANDIDATE` for
   caller-supplied fields; it does **not** prove Docker provenance or authorize
   cleanup. The supplied manifest must show the pilot's sole mount as its exact
   disposable volume at `/data`; action-time Docker inspection must prove sole
   use independently.
   `auth-route.mjs` rejects any other endpoint or a task profile
   overlapping the project root, the default home itself, or default client
   config directories. A separate task directory under the user home is allowed
   only when it passes the fresh, empty layout gate. Its preflight never
   starts Docker or a client.
3. Record hashes and presence only for default Codex/Claude auth/config and
   relevant project config. Do not save credential/config copies. Use an
   approved task-only profile (including its own temp directory) and an explicit
   process route. Stop if auth or
   startup isolation is absent or if any default/project hash changes; do not
   attribute unproved drift to a particular process.
   `assessExactRelease` compares captured and fresh sole-use manifests and
   returns only `RELEASE_CANDIDATE_ONLY` for unchanged pilot, live, and dev
   identities. It never calls Docker or removes a resource. Actual release
   requires separate action-time inspection and authorization.
4. Only after review and action-time gates, test each surface separately with
   actual connection, claim, plan, step, check, and release. Observe V1/V6/V7
   directly; mark missing observations **Not verified**. Clean up only the
   exact created container and volume after sole-use/identity recheck.

The two old Temp `.pre` credential/config files are separate legacy custody
items whose deletion was blocked by automatic approval review. Leave them
untouched; they are not a prerequisite for a new no-copy pilot and are not
routine owner cleanup work.

Official behavior: [Codex authentication](https://developers.openai.com/codex/auth),
[Codex advanced configuration](https://developers.openai.com/codex/config-advanced),
[Codex configuration reference](https://developers.openai.com/codex/config-reference),
[Claude authentication](https://code.claude.com/docs/en/authentication),
[Claude settings](https://code.claude.com/docs/en/settings),
[Claude CLI reference](https://code.claude.com/docs/en/cli-reference),
[Claude MCP configuration](https://code.claude.com/docs/en/mcp),
[Claude environment variables](https://code.claude.com/docs/en/env-vars),
and [Codex security guidance](https://learn.chatgpt.com/docs/enterprise/security-cookbook).
A DKT-33 reviewer must recheck these before any real invocation.
