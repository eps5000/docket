# Working Exploration, Design, Release and rollout tickets

**Read when:** Your item is Exploration, Design or Release, or an Implementation ticket marked as a rollout.
**Don't read when:** Your item is an ordinary Implementation or Bug ticket.

Choose the ticket type by the outcome it owns:

| Type           | Use when                                                                                | Don't use when                                                         |
| -------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Epic           | One owner-recognizable outcome needs multiple tickets and one Release.                  | The work fits one implementer and PR, or is a loose theme.             |
| Exploration    | A time-boxed question or spike feeds a later decision.                                  | Its code will remain; use Implementation.                              |
| Design         | The deliverable is an approved design, spec, contract or document.                      | The ticket must ship code or merely research options.                  |
| Implementation | One implementer can ship a finishable change and its evidence.                          | The work is only a defect fix, investigation or epic-wide Release.     |
| Bug            | Observed behavior differs from expected behavior and can be reproduced or investigated. | The request adds a new outcome without a failure.                      |
| Release        | One epic's integrated journeys, deploy and smoke evidence need closing.                 | The work is an intermediate shared-environment cutover; use a rollout. |

**Exploration** may run during epic shaping without shared-change declaration or PR. Close with findings and a recommendation, and link tickets using them. **Design** seeks owner acceptance when declared; a draft is not approved. **Rollout** is an Implementation ticket marked `rollout: true` for an intermediate shared-environment deploy, cutover or test flag change; link dependents to it. **Release** automatically waits for every other epic ticket. Settle named `release_gates` with the producer before Review or Done. Only a reason in the producer's review-reasons reference calls for owner review; stage a reviewed candidate on docket-dev before its packet. When it reaches Done, Docket closes the epic.
