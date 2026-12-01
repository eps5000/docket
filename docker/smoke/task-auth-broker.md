# DKT-35 task-only broker source boundary

**Historical fake/source-only artifact.** DKT-35 was canceled under DKT-1
decision `dec_01M8QW93HY9GHBQY2JJ4ER6A17`. The real DKT-10 pilot uses
installed clients' own existing logins; it requires no API key, broker,
account or billing binding. This module is not a pilot prerequisite or a
real-client receipt. See the [real-client smoke kit](README.md).

This module is a **fake-provider contract probe**. It does not obtain an API
credential, start Codex or Claude, connect an Orca worker, start Docker, change
user or project configuration, or accept a real provider. It builds on the
[DKT-34 STOP-only preflight](auth-route.md). A passing fake test is source
evidence, not a four-client DKT-10 receipt.

## Fake lease contract

`runFakeBrokeredPilot` accepts only a provider with `kind: "fake"`. Before
requesting its synthetic lease it requires the exact Docket MCP URL
`http://127.0.0.2:7421/mcp`, an existing task-only profile with its own home,
config and temp directories, a fake manifest with the sole sample-data volume,
and synthetic account and billing bindings. The manifest assessment is based
on caller-supplied data; it never proves Docker provenance or grants cleanup
authority.

The synthetic lease must identify DKT-10, one of the four named surfaces, the
sample pilot scope and MCP URL, the corresponding API-key environment variable,
the same account and billing bindings, least privilege, and a revocation
function. Its lifetime must be positive and at most five minutes; the fake
clock is checked again after the child exits, with expiration treated as STOP.
Only a
`FAKE_DKT35_` key can enter the fake Node child environment, and only through
the exact task-profile `fixture/fake-client.mjs` test path. The module returns
categories and booleans; it never returns or logs the key, bindings, default
file paths or provider exceptions. It calls the provider's revoke callback on
release and after a STOP. A successful callback is reported only as
`revoke_call_completed`; it does not prove the provider revoked anything. Even
an exception from `provider.issue` that mimics a local STOP code is classified
as `STOP_FAKE_BROKER_ERROR`. A missing provider, malformed lease, unsafe route/profile/resource,
failed fake child, changed default or project hash, or failed revoke stops the
probe.

The fake child inherits a synthetic key so tests can exercise the lease
lifecycle. This does **not** contain a real agent's shell or tool descendants:
the [DKT-34 regression](auth-route.test.mjs) shows that environment variables
flow into descendants unless an actual client/tool policy strips them. The
`fakeToolEnvironment` helper is a test model only. The module has no real
launcher and rejects a provider marked `real`.

## Historical API-broker startup gaps (superseded)

1. An approved dedicated API credential source and broker identity for both
   OpenAI and Anthropic, with account and billing binding, task-only scope,
   short expiration, revocation, audit custody and a reviewed in-memory
   handoff. The owner selected dedicated credentials; no actual broker,
   credential or lease has been established by that choice.
2. A separate least-privilege execution identity and proof that the installed
   Codex version excludes its API key from shell descendants. The documented
   `shell_environment_policy` candidate (`inherit=core`,
   `ignore_default_excludes=false`, explicit key exclusion) needs an artificial
   canary. Environment filtering alone does not prevent a process from reading
   credential files or helpers.
3. Installed Claude version and managed-policy review proving a no-shell,
   no-subprocess tool set with only the exact Docket MCP route. The
   `--restricted --tools "" --strict-mcp-config` flags are a candidate, not an
   observed boundary; `--tools` does not restrict MCP tools, and managed
   settings/MCP precedence must be checked. STOP if a command-capable tool
   remains.
4. Separate Orca Codex and Orca Claude proof that the actual Dispatch starts
   in the reviewed task-only environment, with the approved lease and tool
   policy. A custom terminal or ordinary `worker-start` command is not proof
   of inheritance.
5. Action-time disposable-container and volume ownership, protected live/dev
   identity and health, hash-only before/after default and project custody,
   and separately recorded DKT-10 connection, claim, plan, step, check,
   release and V1/V6/V7 observations for all four surfaces. DKT-10's two
   independent checks and DKT-2 Release remain open.

Hash comparisons detect an observed before/after change; they cannot rule out
a transient write restored between snapshots. The separate execution identity
and native tool policy must prevent default and project writes in the real
pilot, with independent action-time review.

The old task-only Temp `.pre` files remain separate legacy custody items whose
deletion was rejected by automatic approval review. They are untouched and
are not a prerequisite or owner cleanup task for a future no-copy pilot.

## Additive synthetic launcher seam

`runSyntheticBrokeredLaunch` prepares the same exact route, caller-supplied
fake disposable manifest, existing task-only directories and hash-only default
and project snapshot **before** `provider.issue`. Its provider request is frozen
metadata: DKT-10, one surface, sample scope, exact MCP URL, synthetic account
and billing bindings, issue time, and a Dispatch ID for an Orca surface.
`createSyntheticFixtureLauncher` brands the only launcher accepted by this
entry point. It runs only the task-profile `fixture/fake-client.mjs` through
the existing Node fixture runner; an arbitrary object claiming to be a
launcher is rejected. This module never chooses or invokes a native client.
The fixture file is caller-controlled test code and inherits `PATH`, so it
could launch an executable of its own. A provider's `kind: "fake"` is also
self-declared, not provenance. The fake-key format is a guard against passing
a normal real credential; trusted fixture content and a reviewed provider
remain necessary for any future use.

For Orca Codex and Orca Claude, an explicit synthetic binding must name the
same task and surface, a `ctx_` Dispatch ID and a fake terminal ID. The issued
lease must repeat that Dispatch ID. The fake child receives the Dispatch and
task IDs through its isolated environment, and the launcher receipt must
match. Installed Codex and Claude require a null Dispatch binding. These
checks demonstrate that the interface can carry an exact binding; caller
fields and a fixture echo do **not** attest Orca's real terminal, process
inheritance, or Dispatch. That needs separate action-time proof.

The fake lease is checked against its request, including a positive lifetime
of no more than five minutes, before the key enters the fixture environment.
The revoke function is captured first, then lease fields are read once into
a frozen snapshot so caller getters cannot change the expiry, key or callback
after validation. A later field getter failure still requests STOP through
the captured callback; a throwing or missing revoke getter cannot provide one.
The clock is checked again before launch and after the child exits. A caller
abort before issue prevents issuance. After issue, abort, invalid lease,
launch failure, expiry or hash drift requests `revoke('STOP')` **when the
returned lease provides a callable revoke function**. A clean exit requests
`revoke('RELEASE')`. If RELEASE rejects or its callback drifts protected
config, the seam requests STOP once more. Callback failures do not prove
backend revocation. The first STOP cause is preserved if a later callback
fails. The key is removed from the mutable environment after launch. Hash
custody is checked again after the callback.
Only a bounded STOP code or categorical result escapes; the return
value's `revoke_call_completed` means a callback returned, not that a backend
proved revocation. This seam has a three-second fixture timeout; it does not
establish immediate interruption of a native process or descendant on abort.

The superseded DKT-33 answer selected dedicated task-only credentials. Under
that historical model, the DKT-1 broker decision packet required a provider and issuer,
OpenAI project and Anthropic workspace/account with billing and spend
controls, least-privilege runner identity, and lease/revocation protocol.
No such identity or binding was in DKT-35 v4 at the source checkpoint. Its
historical **all four real surfaces STOP** verdict applied to that API-broker
model; it does not gate the installed-login pilot.

Current official documentation describes `CODEX_API_KEY` for non-interactive
Codex Exec/review/SDK and requires an existing `CODEX_HOME`; it does not make
an interactive CLI credential route from this fixture. Codex's current shell
policy documents case-insensitive `filters`, automatic exclusions only when
`ignore_default_excludes = false`, and the legacy `exclude` array. Claude's
`--restricted` requires v2.1.248 or later, still permits command-capable hooks,
plugins and MCP servers supplied with flags, and `--tools` does not restrict
MCP tools. Managed settings and managed MCP precedence remain separate gates.
Claude's interactive API-key approval, higher-priority bearer/cloud-provider
sources, and managed login restrictions also require installed-version review.

Official client references: [Codex authentication](https://learn.chatgpt.com/docs/auth),
[Codex environment variables](https://learn.chatgpt.com/docs/config-file/environment-variables),
[Codex shell environment policy](https://learn.chatgpt.com/docs/config-file/config-advanced),
[Codex security guidance](https://learn.chatgpt.com/docs/enterprise/security-cookbook),
[Claude authentication](https://code.claude.com/docs/en/authentication), and
[Claude CLI options](https://code.claude.com/docs/en/cli-reference).
