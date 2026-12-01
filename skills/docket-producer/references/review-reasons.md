# Human review reasons

**Read when:** You shape an item, decide whether a Release needs owner review, or prepare a review packet.
**Don't read when:** No item is being shaped or handed to the owner.

Human review is an exception for a judgment the owner must make personally. Apply this fixed list in order. Record the first matching reason on the item or Release; when several fit, the earlier reason wins. If none fits, declare no human review, even for a Release or a long straightforward epic. Put agent-verifiable work in agent checks.

| Order | Reason                          | Use when                                                                                              | Don't use when                                                                                       |
| ----- | ------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1     | Substantial UI added or changed | The owner needs to experience a new or materially changed journey, layout or interaction to judge it. | A small copy, styling or accessibility correction is measurable by an agent.                         |
| 2     | Relatively complex feature      | The combined behavior has enough moving parts that the owner must judge the result as a whole.        | The work is straightforward, even when an epic has many tickets. Ticket count alone is not a reason. |
| 3     | Personal risk judgment          | A consequence, tradeoff or exposure needs the owner's own acceptance.                                 | Tests, CI, a verifier or a documented decision can settle it without owner judgment.                 |

Once an item is declared, preserve it under the normal review-item protection. Agents cannot remove or reword an item set at Ready, added by the owner, or marked `release_accept`; propose a move to an agent check for the owner to decide.

For a reviewed Release, stage the candidate with `docket-deploy stage --sha <commit>` on `docket-dev` using a fresh production backup. The first packet step names `docket-dev`, its URL and the candidate version. Production remains on its current version until the owner accepts; then use the owner's Update button or the producer's authorized deploy. Do not infer acceptance from staging or agent checks.
