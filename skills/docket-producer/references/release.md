# Closing an epic through its Release

**Read when:** You shape any ticket's human review, prepare a review packet, or shape, dispatch or close an epic's Release or its `release_gates`.
**Don't read when:** No human review or Release decision is in scope.

There is exactly one Release per epic, created with it and shaped during planning. It owns the integrated checks, deployment and release decision for the epic's real users. Its checklist records the journeys, flag-on checks, deploy, smoke test and evidence that apply here. An intermediate shared-environment change is its own Implementation ticket marked `rollout: true`, linked to the tickets that wait for it. Two releases to real users require two epics.

Docket makes the Release depend on every other ticket in the epic, including bugs and tickets added later. It refuses Review or Done with `release_gates` until every other ticket is Done, canceled with a reason or moved out; no bug is open; known gaps and partial exits are settled; and the Release checklist is complete. Read the refusal's details and resolve each named gate. Do not add manual links to imitate the automatic dependencies.

Dispatch the Release as a ticket with its own implementer. Attach integrated and deployment evidence there with `link_artifact`. Use the fixed reasons below to decide whether owner review is needed; a straightforward epic has none, regardless of ticket count. Before Review or Done, classify every mid-flight ticket and write the epic postmortem (lessons reference); run the independent verifier (verifier reference). If review is declared, stage the candidate on docket-dev with a fresh verified backup, then submit a packet whose first step names the container, URL and version. Stage takes that backup from a read-only production mount using the candidate image and writes nothing to production. Keep production unchanged until the owner accepts. Otherwise close the Release after agent checks and deploy evidence pass. Docket closes the epic when the Release reaches Done. Verify both states in the returned result.

## Fixed reasons for human review

Human review is for a judgment the owner must make personally. Apply these reasons in order; record the first match, or declare no review. Put agent-verifiable work in agent checks.

| Order | Reason                          | Use when                                                                              | Don't use when                                                               |
| ----- | ------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1     | Substantial UI added or changed | The owner must experience a new or materially changed journey, layout or interaction. | An agent can measure a small copy, styling or accessibility correction.      |
| 2     | Relatively complex feature      | The owner must judge combined behavior with several moving parts as a whole.          | Work is straightforward, even across many tickets; count alone is no reason. |
| 3     | Personal risk judgment          | A consequence, tradeoff or exposure needs the owner's acceptance.                     | Tests, CI, a verifier or a documented decision can settle it.                |

Once declared, preserve the review item under the normal protection. Agents cannot remove or reword an item set at Ready, added by the owner, or marked `release_accept`; propose a move to an agent check for the owner to decide. Stage a reviewed Release with `docket-deploy stage --sha <commit>`. Its packet first step names `docket-dev`, its URL and the candidate version. Staging and agent checks do not imply acceptance.

For older epics, Docket converts an obvious release ticket or generates one. An ambiguous choice is marked Needs shaping: send a planner to select and shape it before starting the epic.
