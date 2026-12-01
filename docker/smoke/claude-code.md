# Smoke checklist: installed Claude Code

Follow the [safe disposable route](README.md#safe-disposable-route) first. Run from the
repository root only after `DOCKET_URL=http://127.0.0.2:7421` and the exact disposable
instance have passed identity, health, and MCP readback checks.

## Invocation-scoped setup

1. [ ] Record presence and SHA-256 hashes, without contents or copies, of the default
       `~/.claude.json`, relevant user Claude auth/config files, and project `.mcp.json`.
2. [ ] Use installed Claude Code's own existing login, with an invocation-only
       `--mcp-config` file containing only `http://127.0.0.2:7421/mcp` and
       `--strict-mcp-config`. The successful RCP-35 invocation also used
       `--no-session-persistence` and `--restricted`. Do not copy credentials or add a
       user/project MCP entry. A task-only `CLAUDE_CONFIG_DIR` without copied auth returned
       `loggedIn: false` and was not used. Claude may rewrite `.claude.json` itself at
       startup; compare its hash and modification time with the attempt window and other
       Claude session starts. Do not manually write or restore the file.
3. [ ] Verify the task-scoped startup route and disposable preflight. Make the running
       client's actual `whoami` and item readback after `prepare` below; a config file or
       `mcp list` entry by itself is not a connection receipt. Stop if routing or config
       custody cannot be proven.

## Run and record

1. [ ] Run `node docker/smoke/smoke.mjs prepare claude` in the task process and retain its
       new item ID and prompt.
2. [ ] Give the prompt to the installed Claude invocation. Capture the actual connection and
       `whoami`, `claim_lead`, a two-step plan, first step done, and `get_item` with client
       identity and run ID. **Keep this sample lead open.**
3. [ ] While the sample lead is still open and its run is live or reported, run
       `node docker/smoke/smoke.mjs check claude <item-id>` against the same disposable URL.
       Record each PASS/FAIL line honestly, including any FAIL. Read Agents and Settings
       only if the owner performs those checks on the disposable instance.
4. [ ] Keep that client session open through `check`, then call `release_lead` only for its
       exact sample run; retain the receipt. Do not release another lead after a FAIL.
5. [ ] Compare default and project config/auth hashes/presence with step 1, then follow the
       README's post-resource identity checks. **Stop on unexplained `.claude.json`
       drift.** Preserve both states for owner review rather than restoring or overwriting
       them.

The current DKT-10 pilot observed connection, claim, plan, step, six-PASS check, readback
and client release on RCP-35. The earlier pilot changed default `.claude.json`; Eric chose
to keep that file. This current headless receipt does not settle interactive V1, user-scope
V3, V6, V7 or Settings verification; write **Not verified** until directly checked.
