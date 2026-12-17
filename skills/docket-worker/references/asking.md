# Asking the owner

**Read when:** A choice may exceed approved design or delegated bounds, carries new risk, or your open question is out of date.
**Don't read when:** The approved design or owner decision already covers the choice.

## Ask less

- **First check** decisions, the ticket, the plan and design docs, Workflow notes, the code and what other agents recorded.
- **Decide it yourself** when the approved design, owner decision or delegated bounds cover the choice. That includes product details needed to meet an already approved outcome. Record a consequential choice in a narrowly scoped `publish_decision` when others must follow it; otherwise use a short ticket note. Routine covered choices need no owner notification.
- **Ask** when the choice would change an approved outcome or constraint, owner decisions conflict, a material risk or cost is newly discovered, or a destructive or irreversible action lacks explicit authority. Privacy, security, production and external effects deserve this check against the actual approved bounds. Follow any project-specific approval gate even for a covered choice.
- **If the boundary is unclear,** state the proposed choice, why existing instructions may or may not cover it, its consequence and the smallest owner decision that would unblock it. Ask once; carry on with independent work.

## Ask better

Use one `ask_owner` call for each decision. Give the plain `question`, its `context`, `why_it_matters`, two to four `options` with one recommended, `recommendation_reason`, and `reach`: `ticket`, `epic`, `project` or `all`. A project-wide or all-projects answer sets a rule; include `rule: { text, replaces? }` and name the decision it changes. If the answer can wait, set `can_wait` to the later ticket that needs it, or `later` during planning before that ticket exists. A question needed now leaves `can_wait` out. Ask related questions in order when the second depends on the first answer.

- **Write for someone who hasn't seen the work:** no private decisions, branches or tooling, any needed term in everyday words, concrete things a user would notice.
- Offer real alternatives and state the recommended option's downside.
- IDs, paths and links go in `details`.

> Good: "Should recipe cards show nutrition per serving or per 100 g?" Per serving is easy to read, but portions differ between recipes.
>
> Bad: "Per dec_12, keep the v2 DTO for RCP-16?"

## After asking

An open `ask_owner` question with a valid form reaches the owner's Needs you actions and badge even when you asked before claiming a run. A resource or backup choice still needs run-bound evidence before it becomes an owner action; without that evidence, the coordinator handles it and the owner cannot authorize a host action from the question alone.

For `publish_decision` provenance, use `agent` when you made a choice inside delegated bounds; don't use it to attribute someone else's instruction to the owner. Use `relayed` with `relayed_from` when passing on an owner instruction heard through an agent or chat; don't use it for your own inference or treat it as confirmed owner authority. Record the relayed decision before dependent action and wait for the owner's confirmation where owner authority is needed.

For evidence provenance, choose from the source you actually have:

| Value      | Use when                                                  | Don't use when                                                |
| ---------- | --------------------------------------------------------- | ------------------------------------------------------------- |
| `agent`    | You directly ran the check and saw its result.            | Another agent merely reported it or CI ran it.                |
| `observed` | You directly inspected another agent's work or output.    | You only received that agent's summary.                       |
| `relayed`  | You pass along another agent's report, naming its source. | You directly observed or independently reproduced the result. |
| `ci`       | A linked CI run reports the result at the stated SHA.     | It is a local run or CI has no conclusive result.             |

- Your run shows needs input only while a needed answer is open. **Stop only the work that depends on it**, and keep everything else moving. Other questions may be asked while one is open.
- Ending the session? `finish_run` with a summary of what you wait for, and `exit`.
- The answer arrives in `get_item`, once.
- **Your open question is out of date?** Ask again with `replaces: <question_id>` to change it in one call. If the owner chose _Let's discuss_, also list what was agreed in `agreed`. Withdraw with a reason when no replacement is needed.
