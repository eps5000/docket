# Closing an epic through its release

**Read when:** You shape human review, prepare a packet, or prepare or close the epic release and its gates.
**Don't read when:** No human review or release decision is in scope.

New epics release on themselves; an epic with an active legacy Release ticket releases through that ticket. During planning, put integrated journeys, deployment, smoke checks and evidence on that release path. An intermediate shared-environment change is its own Implementation ticket marked `rollout: true`, linked to the tickets that wait for it. Two releases to real users require two epics.

Docket makes the epic release depend on every other ticket, including bugs and tickets added later. It refuses Review or Done with `release_gates` until those tickets are Done, canceled with a reason or moved out; bugs, known gaps and partial exits are settled; and ordinary agent checks are complete. Review permits `after_review` checks and work steps open; Done requires all checks and steps settled. Read the refusal's details and resolve each named gate. Do not add manual links to imitate the automatic dependencies.

Run the release from the producer's epic run; for an active legacy Release ticket, dispatch its implementer. Attach integrated and deployment evidence to the release path with `link_artifact`. Use the fixed reasons below to decide whether owner review is needed. Before Review or Done, classify every mid-flight ticket, write the epic postmortem (lessons reference) and run the independent verifier (verifier reference). If review is declared, stage the candidate on docket-dev with a fresh verified backup, then submit a packet whose first step names the container, URL and version. Stage takes that backup from a read-only production mount using the candidate image and writes nothing to production. Keep production unchanged until the owner accepts; then settle after-review checks and steps before Done. Otherwise close after agent checks and deploy evidence pass. Verify the epic's final state in the returned result.

## Fixed reasons for human review

Human review is for a judgment the owner must make personally. Apply these reasons in order; record the first match, or declare no review. Put agent-verifiable work in agent checks.

| Order | Reason                          | Use when                                                                              | Don't use when                                                               |
| ----- | ------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1     | Substantial UI added or changed | The owner must experience a new or materially changed journey, layout or interaction. | An agent can measure a small copy, styling or accessibility correction.      |
| 2     | Relatively complex feature      | The owner must judge combined behavior with several moving parts as a whole.          | Work is straightforward, even across many tickets; count alone is no reason. |
| 3     | Personal risk judgment          | A consequence, tradeoff or exposure needs the owner's acceptance.                     | Tests, CI, a verifier or a documented decision can settle it.                |

Once declared, preserve the review item under the normal protection, including `release_accept` on legacy Release tickets. Agents cannot remove or reword an item set at Ready or added by the owner; propose a move to an agent check for the owner to decide. Stage a reviewed release with `docket-deploy stage --sha <commit>`. Its packet first step names `docket-dev`, its URL and the candidate version. Staging and agent checks do not imply acceptance.

An active legacy Release ticket remains the close path. An untouched generated placeholder may be retired by startup; inspect the epic's release path before recording evidence.
