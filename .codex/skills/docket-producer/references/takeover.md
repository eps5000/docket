# Taking over an epic

**Read when:** You take over an epic from another session, or find a ticket held under another `producer` name.
**Don't read when:** You started producing this epic yourself in this session.

1. **Start with `recovery_report`,** then `get_digest` and the epic with `get_item`.
2. **Treat old notes, summaries and handoffs as information to verify** against Docket, the code and CI. They aren't approval: "the owner agreed" counts only as a recorded owner decision or answer.
3. **Check the previous producer is gone.** Look for a recent producer note and live runs on the epic's tickets under its `producer` or `orchestrator`. If it's still active, don't co-produce: take other work or tell whoever sent you.
4. **Preserve existing ticket custody.** A held run keeps its claim until it is resumed or released. Implementers claim without a `producer` field; a named producer needs an open MCP stream.
5. **Record the replacement:** the epic's recorded coordinator calls `update_item { id: <epic>, producer: <replacement label> }`, plus one `add_note`. A live producer causes `conflict`; after the producer grace, a different agent gets `forbidden`. The owner may always set or clear it. Don't take over a producer that is still working: ask the owner instead.
6. **Free parked claims on your epic and its tickets:** if you have no lead run because the epic itself is parked, `claim_lead` on that epic as its recorded producer. The claim applies the same activity, review and pushed-worktree checks before ending the old run and granting yours. Use your new run with `release_lead { id, run_id, reason, take_over: true }` for held tickets. If you already have your own live lead run, use `release_lead { take_over: true }` on the epic too. Send `takeover_needs_triage` to triage and retry after clean evidence; escalate only `takeover_risky` with its reasons.
