# Smoke checklist: Orca Codex worker

Follow the [safe disposable route](README.md#safe-disposable-route). A normal Orca worker
may read default user settings; do not infer a safe MCP route from its launch alone.

## Supervised route

1. [ ] Pin an Orca Dispatch to this surface and record the worker's identity. Record
       presence and SHA-256 hashes of default Codex config/auth and project MCP files,
       without copying or printing their contents.
2. [ ] Give **that worker process** an explicit MCP SDK endpoint,
       `http://127.0.0.2:7421/mcp`, while its Orca Codex client uses its own existing
       login. Never rely on inherited user config or a user/project MCP edit. If using a
       nested Codex CLI instead, count it as installed Codex, not the Orca worker surface.
3. [ ] Verify the explicit worker-process route and disposable preflight. Have the worker
       call `whoami` and read the sample item after `prepare` below; do not count this
       surface from configuration alone. Stop if it could have reached live Docket.

## Run and record

1. [ ] Run `node docker/smoke/smoke.mjs prepare orca-codex` with task-only
       `DOCKET_URL=http://127.0.0.2:7421` and retain the new item ID and prompt.
2. [ ] Give the prompt to the supervised worker. Capture the actual connection and
       `whoami`, `claim_lead`, a two-step plan, first step done, and `get_item` with client
       identity, label, Orca Dispatch, and Docket run ID. **Keep this sample lead open.**
3. [ ] While the sample lead is still open and its run is live or reported, run
       `node docker/smoke/smoke.mjs check orca-codex <item-id>` against the disposable URL.
       Record each PASS/FAIL line honestly, including any FAIL.
4. [ ] After `check`, call `release_lead` only for this exact sample lead if it is still
       yours; retain the release receipt. Do not release another lead after a FAIL.
5. [ ] Compare default hashes/presence with step 1, apply the README's concurrent-worktree
       attribution rule, then follow the post-resource identity checks. Stop on unexplained
       drift and preserve evidence for owner review; do not overwrite user/project files.

The DKT-10 Orca Codex worker pilot used a direct MCP SDK route in its own process and
observed connection/claim/plan/step/check/release on a disposable item. This is bounded
runtime evidence, not interactive V1–V3/V6/V7 or Settings acceptance. Those remain
**Not verified** without direct observation.
The current supervised worker repeated the six automatic PASS checks and exact client
release on RCP-34; DKT-10 holds its Dispatch and run IDs.
