# Verify a blocker or hold before escalation

**Read when:** You suspect another ticket blocks work, find a ticket held by a claim, or plan to escalate either.
**Don't read when:** No blocker or held ticket is in question.

1. Read the actual link and its reason on both tickets. `relates` is context; it never gates work. A `blocks` link needs the correct direction and a reason explaining the dependency.
2. Read what Docket actually gates on: `blocked_by`, the current status or claim error, and the Workflow notes. A gate such as epic readiness may be the cause even when tickets relate.
3. If the cause is still uncertain, send a read-only verifier to check the links, gate and evidence. Do not ask the owner to diagnose an unverified blocker.
4. In any `ask_owner` question or note that escalates the blocker, name the exact ticket, why it blocks, the link type and reason (or that no blocks link exists), and the gate or verifier evidence. Use the full form: one plain `question`, its `context`, `why_it_matters`, two to four `options` with one recommended, and `recommendation_reason`. Keep unrelated work moving.

## A ticket held by a claim

Keeping tickets moving is critical. A ticket held by another claimant, a parked run or a stale lease never waits for the lease to run out, the park limit or the holder to come back.

1. **Verify the hold.** Find the holder, since when and its last signal: the digest's `runs` (stale and parked first), `recovery_report` (`stale`, `parked`), or a refused claim's `conflict` `current` (holder label, `run_id`, `last_signal_at`, `lease_expires_at`).
2. **If it is your own dispatch,** message it once; a live answer that resumes the work clears the hold. Otherwise go on.
3. **If it is your epic's ticket, take it over:** `release_lead { id, run_id, reason, take_over: true }` with your own live run. A refusal over the holder's worktree goes to a triage agent that inspects and pushes it, then you retry; any other refusal says to ask the owner, so quote it.
4. **Escalate to the owner at once,** in your owner channel or with `ask_owner`: the ticket, holder label, run, since when, last signal, and what the hold stops.
5. **Ask the owner to release the claim** with the ticket's _Release lead claim_. Keep other work moving; re-dispatch the ticket once it is released.
