# ACP SDK bundle

`acp-sdk.mjs` is the stable ACP v1 entrypoint of `@agentclientprotocol/sdk` 2.15.0 (Apache-2.0), bundled as one local file. Run `node tools/docket-chats/vendor/rebuild.mjs` from the repository root to rebuild it; the script installs its exact SDK and esbuild versions in a temporary directory and copies the upstream licence. It does not edit the root package or lockfile. The runner imports only this v1 entrypoint.
