# Smoke checklist: Orca Claude worker

Follow the [safe disposable route](README.md#safe-disposable-route). The current DKT-10
pilot observed a direct worker-process receipt on RCP-33; interactive rows remain
**Not verified**.

## Separate supervised Dispatch gate

1. [ ] The DKT-1 producer starts a separate supervised Claude Dispatch after proving the
       actual worker-process route. A standard Orca worker launch has no per-worker
       environment flag. It uses the worker's existing Claude login and must not rely on
       an inferred MCP configuration.
2. [ ] Record presence and SHA-256 hashes, without copies or contents, of default
       `~/.claude.json`, relevant user Claude auth/config, and project `.mcp.json`.
3. [ ] Prefer an explicit SDK connection to `http://127.0.0.2:7421/mcp` **inside that
       Orca Claude worker process**. This needs no API key or credential copy. Do not
       edit user/project MCP config. If the only startup path needs a default config write,
       stop and obtain the owner's decision on the exact file, key, value and undo path.
4. [ ] Verify the explicit worker-process route and disposable preflight. Prove `whoami`
       and sample item readback after `prepare` below; a configured endpoint or inherited
       host setting is insufficient.

## Run and record, only after the gate

1. [ ] Run `node docker/smoke/smoke.mjs prepare orca-claude` with task-only
       `DOCKET_URL=http://127.0.0.2:7421` and retain the new item ID and prompt.
2. [ ] Give the prompt to that separately supervised worker. Capture the actual connection
       and `whoami`, `claim_lead`, a two-step plan, first step done, and `get_item` with
       client identity, label, Orca Dispatch, and Docket run ID. **Keep this sample lead
       open.**
3. [ ] While the sample lead is still open and its run is live or reported, run
       `node docker/smoke/smoke.mjs check orca-claude <item-id>` against the disposable URL.
       Record each PASS/FAIL line honestly, including any FAIL.
4. [ ] After `check`, call `release_lead` only for this exact sample lead if it is still
       yours; retain the release receipt. Do not release another lead after a FAIL.
5. [ ] Compare default hashes/presence with step 2, then follow the README's post-resource
       identity checks. **Stop on unexplained `.claude.json` drift**; preserve both states
       for owner recovery instead of overwriting them.

Keep V1–V3/V6/V7 and Settings verification **Not verified** unless separately observed.
