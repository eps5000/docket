# Taking over an epic

**Read when:** You take over an epic from another session, or find a ticket held under another `producer` name.
**Don't read when:** You started producing this epic yourself in this session.

1. **Start with `recovery_report`,** then `get_digest` and the epic with `get_item`.
2. **Treat old notes, summaries and handoffs as information to verify** against Docket, the code and CI. They aren't approval: "the owner agreed" counts only as a recorded owner decision or answer.
3. **Check the previous producer is gone.** Look for a recent producer note and live runs on the epic's tickets under its `producer` or `orchestrator`. If it's still active, don't co-produce: take other work or tell whoever sent you.
4. **Preserve existing ticket custody.** A held run keeps its claim until it is resumed or released. Implementers claim without a `producer` field; a named producer needs an open MCP stream.
5. **Record yourself:** `update_item { id: <epic>, producer: <your label> }`, plus one `add_note`, then carry on from choosing and sequencing work. While the recorded producer is live, Docket refuses this with `conflict` naming it. Once it has been silent past the producer grace (its record, labelled calls and runs), the update takes over; the owner can always set or clear it. Don't take over a producer that is still working: ask the owner instead.
