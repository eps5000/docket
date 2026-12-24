# Working Exploration, Design, Release and rollout tickets

**Read when:** Your item is a Bug, Exploration, Design or Release, or an Implementation ticket marked as a rollout.
**Don't read when:** Your item is an ordinary Implementation ticket.

Choose the ticket type by the outcome it owns:

| Type           | Use when                                                                                | Don't use when                                                     |
| -------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Epic           | One owner-recognizable outcome needs multiple tickets; planning and release live on it. | The work fits one implementer and PR, or is a loose theme.         |
| Exploration    | A time-boxed question or spike feeds a later decision.                                  | Its code will remain; use Implementation.                          |
| Design         | The deliverable is an approved design, spec, contract or document.                      | The ticket must ship code or merely research options.              |
| Implementation | One implementer can ship a finishable change and its evidence.                          | The work is only a defect fix, investigation or epic-wide Release. |
| Bug            | Observed behavior differs from expected behavior and can be reproduced or investigated. | The request adds a new outcome without a failure.                  |
| Release        | An existing epic's legacy Release ticket needs closing.                                 | A new epic releases on itself; a cutover uses a rollout.           |

**Exploration** tickets wait until the owner makes their epic Ready; research during planning runs under the producer's epic run. Exploration needs no shared-change declaration or PR; close with findings and a recommendation. **Design** seeks owner acceptance when declared; a draft is not approved. **Rollout** is an Implementation ticket marked `rollout: true` for an intermediate shared-environment deploy, cutover or test flag change; link dependents to it. **Epic release** automatically waits for every other ticket. Settle named `release_gates` with the producer before Review or Done. Review may leave `after_review` checks and steps open; settle them before Done. Only a reason in the producer's release reference calls for owner review; stage a reviewed candidate in the project's review environment named in its Workflow notes before its packet.

**Bug:** Before Ready, add the same `Regression test: <test path or name>` line to acceptance criteria and agent checks. Before Done, pass it with `RED <failing commit SHA>; GREEN <passing commit SHA>` as evidence. If no automated test is possible, record `no automated test: <reason>; process fix: <fix>` as a known gap in Planning; its existing owner approval accepts the exception. See MCP_SPEC §5.18 for the enforced gate.
