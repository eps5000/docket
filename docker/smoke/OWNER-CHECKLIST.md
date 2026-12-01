# Owner checklist: real clients, PDF preview, and NVDA

The owner remains responsible for the onboarding and Settings acceptance pass. Record a
result for each observed surface and each interactive question; leave everything else
**Not verified**. The four DKT-10 runtime receipts below do not constitute an owner verdict.

| Surface               | Bounded pilot observation                                                                  | Owner result |
| --------------------- | ------------------------------------------------------------------------------------------ | ------------ |
| Installed Codex CLI   | Historical RCP-32 full client release; current RCP-32 six PASS with distinct owner release |              |
| Installed Claude Code | Current RCP-35 six PASS and client release using existing login                            |              |
| Orca Codex worker     | Current RCP-34 six PASS and client release from its worker process                         |              |
| Orca Claude worker    | Current RCP-33 six PASS and client release from its worker process                         |              |

DKT-10 holds the exact run and Dispatch receipts. Repeated RCP-32 identifies different
disposable instances; independent review and interactive checks remain separate gates.

## 0. Prove the disposable boundary

- [ ] Read live and dev container IDs, published addresses, mounts, volume names, and health.
      The live `127.0.0.1:7420` and dev `127.0.0.1:7421` instances are not pilot
      destinations. One guard RED test contacted live 7420 with `create_item`; the
      server rejected it before allocation or insert (DKT-10 activity cursor 44432).
      The corrected guard refuses that route. No dev contact was observed.
- [ ] Use [README.md](README.md#safe-disposable-route) to create a uniquely named container
      and named volume with no host-code bind, publishing **only** `127.0.0.2:7421:7420`.
      Stop if the exact bind or readback fails. Do not use the checked-in compose file or an
      older checklist unchanged.
- [ ] Record exact disposable container/image/volume identity, mount, bind, and health.
      Set `DOCKET_URL=http://127.0.0.2:7421` in the task process and run
      `node docker/smoke/smoke.mjs preflight`. Confirm that MCP readback is from that
      disposable instance before any `prepare`, `check`, or `pdf` write.
- [ ] Record only hashes and presence for default user Codex config/auth, default Claude
      config/auth including `.claude.json`, and relevant project MCP files. Do not copy,
      print, edit, or restore those files. Attribute Codex config hash drift against the
      attempt window and concurrent worktree creation times (Codex adds trust sections).
      Stop on unexplained drift; preserve evidence rather than overwriting concurrent state.

## 1. Installed Codex CLI

- [ ] Follow [codex.md](codex.md) with its installed login and invocation-scoped MCP route.
      Stop if the actual process route cannot be proved.
- [ ] Record the new item ID, client identity, Docket run ID, six smoke PASS/FAIL lines,
      and the claim, plan, first step, readback, and release receipts.
- [ ] **V1:** Observe an interactive open session across the idle window; record live or
      reported. **V6:** Observe the result part the model actually receives. **V7:** Observe
      skill loading from a task-only location. Otherwise each is **Not verified**.

## 2. Installed Claude Code

- [ ] Follow [claude-code.md](claude-code.md) using its existing login and invocation-only
      MCP file. The task-only `CLAUDE_CONFIG_DIR` auth check returned `loggedIn: false`;
      it was not used for the successful RCP-35 receipt.
- [ ] Record the same item, identity, run, six checks, and tool receipts as step 1.
- [ ] **V1:** Observe an interactive idle window. **V3:** Observe the relevant expansion
      behavior without exposing a token. **V6:** Observe what reaches the model. **V7:**
      Observe skill loading from the isolated task location. Otherwise **Not verified**.
- [ ] Compare the default `.claude.json` hash and modification time with the invocation
      window and other Claude session starts. Stop on unexplained drift; do not restore a
      backup over it. Eric kept the earlier pilot's changed file.

## 3. Orca Codex worker

- [ ] Follow [orca-codex.md](orca-codex.md) with a supervised Dispatch and explicit
      worker-process MCP SDK route or proved task-only Codex startup. Do not count an
      inherited host config as a connection receipt.
- [ ] Record the item, worker/Dispatch identity, run, six checks, and actual tool receipts.
      Observe interactive V1–V3/V6/V7 only if tested; otherwise **Not verified**.

## 4. Orca Claude worker

- [ ] Ask the DKT-1 producer for a **separate supervised Claude Dispatch** with the exact
      worker-process SDK route. A standard Orca launch does not prove MCP routing.
- [ ] Follow [orca-claude.md](orca-claude.md). Stop if routing is uncertain or default
      `.claude.json` has unexplained drift.
- [ ] Record the item, worker/Dispatch identity, run, six checks, and actual tool receipts.
      Its interactive V1–V3/V6/V7 observations remain **Not verified** until performed.

## 5. Owner UI and accessibility review

- [ ] On the **disposable** instance, read Agents for the four runs and their client/label,
      and Settings → Connections for last-seen state. Do not mark a compatibility entry
      verified from a client config file or a partial pilot receipt.
- [ ] With the disposable URL still proved, use `node docker/smoke/smoke.mjs pdf`. In
      Chrome, open RCP-14 → Details → Documents → **pdf-preview-check.pdf**; verify its
      one-page preview and Download.
- [ ] With NVDA in Chrome, open RCP-12 from Needs you. Check its card, packet heading,
      decision controls, required note announcement, and disabled submit state. Navigate
      away without submitting. Record anything NVDA missed or read incorrectly.
- [ ] Complete the separate owner onboarding review. Any compatibility matrix,
      BUILD_SPEC §12, or T146 source change needs pinned scope, independent review,
      focused tests, PR/CI/queue/main gates, and explicit owner acceptance.

## 6. Close the disposable attempt

- [ ] Compare both existing containers' IDs, mounts, published addresses, and health with
      pre-state. Compare default user/project config/auth hashes and presence with pre-state.
- [ ] Release **only** the exact disposable container and volume created and verified for
      this attempt, container first. Stop if ownership or identity is uncertain. Leave live
      Docket and the dev instance running.
