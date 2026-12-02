# Managed Orca dispatch

The coordinator runs this host CLI after creating an Orca Task. It creates one worktree without an agent, records its verified `before_use` receipt in Docket, then starts the worker on that exact tree and records its verified `after_start` dispatch receipt. Only after both receipts are exact does it print the dispatch identity. Docket records custody; Orca starts the worker.

```text
Usage: node tools/docket-sync/managed-dispatch.mjs --item DKT-204 --run run_... --request-key req_... --repo-id <Orca repo ID> --repo-path <absolute path> --root <approved worktree root> --root-alias <token> --from <Orca coordinator handle> --task <existing Orca task ID> --agent <agent> --brief-file <absolute path> [--lease-seconds 3600]
```

Run from a checkout that contains this CLI. `--run` is the live Docket run for `--item`; `--task` already exists in the coordinator's Orca Run and is the sole Task/spec selector passed to `worker-start`. `--brief-file` is read locally for the dispatch request digest; it is never passed to Orca. The CLI rejects `--spec-file` before staging an intent. `--repo-id` is Orca's exact local repository ID. `--root` is the approved absolute parent containing both the repository and new worktrees; `--root-alias` is its stable register token. The brief file must be inside that root. The host key comes from `DOCKET_SYNC_HOST_KEY_FILE`, `DOCKET_SYNC_HOME/host-capability`, or `%LOCALAPPDATA%/docket-sync/host-capability`; `DOCKET_SYNC_URL` defaults to `http://127.0.0.1:7420`. The durable one-shot ledger lives in `DOCKET_SYNC_HOME/managed-dispatch-ledger`, or `%LOCALAPPDATA%/docket-sync/managed-dispatch-ledger`.

Generate one opaque request key with a cryptographic random source, ensure it does not start with `-`, and keep it with the coordinator's request. Reuse **the same key and exactly the same arguments and brief bytes** after an interrupted call. The CLI binds the key to the ticket, run, repo, root, Orca Task, agent, coordinator, and brief digest; a changed request conflicts. It reads the ledger and exact Orca identities on replay, and never issues a second create or worker-start after an action may have begun. Do not clear or copy a ledger entry to force a retry.

A crash after the request manifest is durable but before the worktree ledger begins returns `ledger_incomplete` on replay. The same result can mean a ledger file was lost after a host action, so the CLI cannot call it safe automatically. The coordinator must reconcile the exact Docket intent and Orca request/name first; only proven absence of any host action permits starting again with a new key. An uncertain result stays held.

Success prints one JSON object with `dispatch_id`, `orca_run`, `orca_task`, `worktree_instance`, and the two Docket resource IDs. Exit 0 means both verified receipts were read back. Exit 3 means a named coverage hold; keep the ticket under coordinator triage, inspect the exact request and host state, and never infer ownership from a path. A lost or partial Orca receipt, changed identity, missing ledger, unavailable register, or ambiguous read-back is held. Worker custody is `after_start` because Orca combines launch and delivery.

Without a host capability, Orca executable, or ledger home, the CLI creates nothing and prints a named coverage hold with a plain `orca orchestration worker-start` argument array. The coordinator may choose that direct start, but it is unmanaged coverage and has **no exact Docket custody**. No direct Orca or git creation is silently attached to a ticket.

Tests inject a fake Orca host and Docket reader. They never launch a real worker or worktree. This source change does not install a host key or update the owner's running helper; that remains a separate release step.
