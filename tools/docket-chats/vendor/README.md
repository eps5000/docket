# ACP SDK bundle

`acp-sdk.mjs` is the stable ACP v1 entrypoint of `@agentclientprotocol/sdk` 2.15.0 (Apache-2.0), bundled as one local file. Run `node tools/docket-chats/vendor/rebuild.mjs` from the repository root to rebuild it; the script installs its exact SDK and esbuild versions in a temporary directory and copies the upstream licence. It does not edit the root package or lockfile. The runner imports only this v1 entrypoint.

## Daytona SDK bundle

Run `node tools/docket-chats/vendor/rebuild-daytona.mjs` at the repo root. It installs `@daytona/sdk` 2.12.0 in a temporary directory and bundles its SandboxApi client (`@daytona/api-client` 0.240.0) and SDK error classes. This entry point retains HTTP status and cursor information without loading the high-level client's tracing, retries, environment discovery or event dispatcher. The rebuild checks esbuild's input graph and copies the SDK notice and Apache 2.0 licence. The initial formatted bundle is 486,062 bytes.

DKT-771 also bundles the generated snapshots and object storage clients,
Image.fromDockerfile and SnapshotService.processImageContext. The build resolves
the SDK's optional file and storage loaders statically and disables tracing
decorators. The installed runner needs no separate package installation.
