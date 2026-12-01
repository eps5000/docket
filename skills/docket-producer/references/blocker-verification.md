# Verify a blocker before escalation

**Read when:** You suspect another ticket blocks work or plan to escalate that claim.
**Don't read when:** No blocker claim is being made.

1. Read the actual link and its reason on both tickets. `relates` is context; it never gates work. A `blocks` link needs the correct direction and a reason explaining the dependency.
2. Read what Docket actually gates on: `blocked_by`, the current status or claim error, and the Workflow notes. A gate such as epic readiness may be the cause even when tickets relate.
3. If the cause is still uncertain, send a read-only verifier to check the links, gate and evidence. Do not ask the owner to diagnose an unverified blocker.
4. In any `ask_owner` question or note that escalates the blocker, name the exact ticket, why it blocks, the link type and reason (or that no blocks link exists), and the gate or verifier evidence. Keep unrelated work moving.
