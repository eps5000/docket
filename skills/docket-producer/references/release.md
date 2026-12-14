# Closing an epic through its release

**Read when:** You shape human review, prepare a packet, or prepare or close the epic release and its gates.
**Don't read when:** No human review or release decision is in scope.

New epics release on themselves; an epic with an active legacy Release ticket releases through that ticket. During planning, put integrated journeys, review-environment checks and evidence on that release path. An intermediate shared-environment change is its own Implementation ticket marked `rollout: true`, linked to the tickets that wait for it. Two releases to real users require two epics.

Docket makes the epic release depend on every other ticket, including bugs and tickets added later. It refuses Review or Done with `release_gates` until those tickets are Done, canceled with a reason or moved out; bugs, known gaps and partial exits are settled; and ordinary agent checks are complete. Review permits `after_review` checks and work steps open; Done requires all checks and steps settled. Read the refusal's details and resolve each named gate. Do not add manual links to imitate the automatic dependencies.

Run the release from the producer's epic run; for an active legacy Release ticket, dispatch its implementer. Attach integrated and review-environment evidence with `link_artifact`. Use the reasons below for owner review. Before Review, classify mid-flight tickets, run the integrated journeys and independent verifier, then stage the candidate in the project's staging environment named in its Workflow notes. The packet names that environment, URL and version. Owner acceptance closes reviewed work after remaining review-environment checks; without review, evidenced review-environment checks close it. Never ask for production testing or a production release decision. The owner updates production whenever it suits them; a failed Update is reported, and a later defect is a new Bug. Do the postmortem after Done (lessons reference); it blocks nothing. Follow `workflow_state.next_action` through each gate.

## Fixed reasons for human review

Human review is for a judgment the owner must make personally. Apply these reasons in order; record the first match, or declare no review. Put agent-verifiable work in agent checks.

| Order | Reason                          | Use when                                                                              | Don't use when                                                               |
| ----- | ------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1     | Substantial UI added or changed | The owner must experience a new or materially changed journey, layout or interaction. | An agent can measure a small copy, styling or accessibility correction.      |
| 2     | Relatively complex feature      | The owner must judge combined behavior with several moving parts as a whole.          | Work is straightforward, even across many tickets; count alone is no reason. |
| 3     | Personal risk judgment          | A consequence, tradeoff or exposure needs the owner's acceptance.                     | Tests, CI, a verifier or a documented decision can settle it.                |

Once declared, preserve the review item under the normal protection, including `release_accept` on legacy Release tickets. Agents cannot remove or reword an item set at Ready or added by the owner; propose a move to an agent check for the owner to decide. Stage a reviewed release by the project's Workflow notes. Its packet first step names the configured review environment, its URL and the candidate version. When working in the Docket repo, read the gated Docket release reference for the command. Staging and agent checks do not imply acceptance.

During planning, read each ticket's `owner_steps` and the epic's derived release review and Ready steps. Declare a human review item only for a fixed reason above; that source record makes accept-or-defer visible ahead of release. A host-installed helper needs the ticket's explicit `host_install` declaration before independent readiness. Keep these future steps out of Needs You until an actual owner answer or review is due.

An active legacy Release ticket remains the close path. An untouched generated placeholder may be retired by startup; inspect the epic's release path before recording evidence.
