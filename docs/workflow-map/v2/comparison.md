# The ideal workflow compared with Docket today

Generated from [today.mjs](today.mjs) by `render.mjs`. Today means main at a60b3743f on 2027-01-01, from reading the code; nothing was run.

Of 125 states, Docket has 4, has part of 63 and lacks 58.

| Kind of thing                       | Yes | Partly | No  |
| ----------------------------------- | --- | ------ | --- |
| Project setup                       | 0   | 4      | 8   |
| Feature                             | 0   | 0      | 7   |
| Phase of a feature                  | 0   | 0      | 9   |
| Feature prototype (one per feature) | 0   | 0      | 7   |
| Epic                                | 2   | 18     | 7   |
| Ticket                              | 0   | 10     | 5   |
| Test case and its test              | 0   | 4      | 7   |
| Version of main                     | 0   | 7      | 1   |
| Failure loop                        | 0   | 8      | 2   |
| Upkeep batch                        | 0   | 0      | 4   |
| An agent's run                      | 0   | 7      | 0   |
| Anything that needs the owner       | 2   | 5      | 1   |

## Project setup

| State                    | Today  | What exists                                  | What is missing                                                         |
| ------------------------ | ------ | -------------------------------------------- | ----------------------------------------------------------------------- |
| **Connecting**           | no     | -                                            | Reading the folder and repo; today an agent starts setup, not the owner |
| **Creating repo**        | no     | -                                            | Everything                                                              |
| **Setting rules**        | partly | The owner approves the Workflow notes        | It comes after the study, and can be skipped                            |
| **Installing**           | partly | Files are installed with a manifest          | Proof it worked, a limit, a failure state                               |
| **Testing setup**        | no     | -                                            | Everything                                                              |
| **Setup problem**        | no     | -                                            | Everything                                                              |
| **Studying**             | partly | An agent surveys the project, by instruction | A playbook, and proof that it runs                                      |
| **Ready**                | no     | -                                            | "Reviewed" only means the owner looked                                  |
| **Ready, with problems** | no     | -                                            | Everything                                                              |
| **Archived**             | no     | -                                            | A project can only be paused or deleted                                 |
| **Already here**         | partly | Onboarding adopts the existing project       | Opening it straight away for the owner                                  |
| **Abandoned**            | no     | -                                            | An unfinished session stays open and blocks others                      |

## Feature

| State              | Today | What exists | What is missing            |
| ------------------ | ----- | ----------- | -------------------------- |
| **Stub**           | no    | -           | There is no feature record |
| **Being assessed** | no    | -           | Everything                 |
| **Brief review**   | no    | -           | Everything                 |
| **Active**         | no    | -           | Everything                 |
| **Merged**         | no    | -           | Everything                 |
| **Dropped**        | no    | -           | Everything                 |
| **Retired**        | no    | -           | Everything                 |

## Phase of a feature

| State                  | Today | What exists | What is missing          |
| ---------------------- | ----- | ----------- | ------------------------ |
| **Later**              | no    | -           | There is no phase record |
| **Drawing the vision** | no    | -           | Everything               |
| **Vision review**      | no    | -           | Everything               |
| **Splitting**          | no    | -           | Everything               |
| **Split review**       | no    | -           | Everything               |
| **Running**            | no    | -           | Everything               |
| **Checking result**    | no    | -           | Postmortems are per epic |
| **Landed**             | no    | -           | Everything               |
| **Stopped**            | no    | -           | Everything               |

## Feature prototype (one per feature)

| State                      | Today | What exists | What is missing                 |
| -------------------------- | ----- | ----------- | ------------------------------- |
| **Waiting for a vision**   | no    | -           | A prototype belongs to one epic |
| **Agreed**                 | no    | -           | Everything                      |
| **Trying a slice**         | no    | -           | Everything                      |
| **Locking a slice**        | no    | -           | Everything                      |
| **Changing a shared part** | no    | -           | Everything                      |
| **Matching the product**   | no    | -           | Everything                      |
| **Retired**                | no    | -           | Everything                      |

## Epic

| State                 | Today  | What exists                                     | What is missing                                                                     |
| --------------------- | ------ | ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Waiting to plan**   | yes    | idea; only the owner can start planning         | -                                                                                   |
| **Writing the spec**  | partly | clarify, shaping                                | One state covers spec, plan and prototype                                           |
| **Spec review**       | no     | -                                               | Only the outcomes are confirmed on their own                                        |
| **Prototyping**       | partly | A prototype document, if someone makes one      | Its own state and a coverage check                                                  |
| **Checking the fit**  | no     | -                                               | Everything                                                                          |
| **Fit decision**      | no     | -                                               | Everything                                                                          |
| **Vision decision**   | no     | -                                               | Everything                                                                          |
| **Prototype review**  | partly | Approved as part of one set                     | Its own approval                                                                    |
| **Locking the look**  | no     | -                                               | Everything                                                                          |
| **Planning**          | partly | A technical plan is required                    | QA plan, size limit, and an approved spec first                                     |
| **Analyzing**         | no     | -                                               | The only independent check comes after the tickets exist                            |
| **Plan review**       | partly | Approved as part of one set                     | Its own approval, after an independent check                                        |
| **Writing tickets**   | yes    | breakdown; needs a current approval             | -                                                                                   |
| **Checking tickets**  | partly | An independent verifier must cover every ticket | A limit on rounds                                                                   |
| **Ready**             | partly | Docket moves it itself                          | Roadmap order does not bind agents who claim directly                               |
| **Held**              | partly | The owner can hold its workers                  | Not a state; no recheck on release                                                  |
| **Building**          | partly | building                                        | A limit when nothing moves, and a check on growth                                   |
| **Proving**           | partly | release_checks need evidence                    | An independent actor, and a limit on rounds                                         |
| **Owner review**      | partly | owner_review with a packet                      | Triggered by declared items, not by something new for users; no list of differences |
| **Going live**        | partly | Recorded outside the epic                       | A state that holds it until it is live                                              |
| **Watching**          | no     | -                                               | Everything                                                                          |
| **Closing**           | partly | Lessons and cleanup are required                | It already counts as Done here                                                      |
| **Planning decision** | partly | A general question                              | Its triggers and routes                                                             |
| **Build decision**    | partly | A general question                              | Its triggers and routes                                                             |
| **Done**              | partly | released                                        | Nothing says it is live                                                             |
| **Canceling**         | partly | Cleanup is tracked afterwards                   | Refused today while tickets are open                                                |
| **Canceled**          | partly | canceled                                        | Cleanup first; the owner need not give a reason                                     |

## Ticket

| State                     | Today  | What exists                                     | What is missing                                            |
| ------------------------- | ------ | ----------------------------------------------- | ---------------------------------------------------------- |
| **Sorting**               | partly | Inbox                                           | Nobody is responsible for a ticket with no epic; no limit  |
| **Upkeep list**           | no     | -                                               | Everything                                                 |
| **Shaping**               | partly | Outcome, criteria and shared parts are required | Test cases; a limit                                        |
| **Ready**                 | partly | Blocked tickets cannot be claimed               | A canceled blocker keeps blocking                          |
| **Writing tests**         | no     | -                                               | Only an instruction                                        |
| **Checking tests**        | no     | -                                               | Everything                                                 |
| **Unclear case**          | no     | -                                               | Everything                                                 |
| **Building**              | partly | One agent holds the claim                       | Locked tests and quick checks                              |
| **Checking work**         | no     | -                                               | Only an instruction, for high-risk work                    |
| **Merging**               | partly | The merge queue needs green tests               | The implementer does it; no limit                          |
| **On dev**                | partly | A merge or an observed deploy                   | A full run that passed; undoing a change                   |
| **Producer decides**      | partly | Lost agents go to the producer                  | A state with counted ways out                              |
| **Waiting on a decision** | partly | An open question blocks a claim                 | Returning to Shaping by itself                             |
| **Done**                  | partly | Epic tickets need a merge and evidence          | A loose ticket can close with no merge and no passed check |
| **Closed**                | partly | Agents must give a reason                       | Canceling an epic does not close its tickets               |

## Test case and its test

| State               | Today  | What exists                     | What is missing                                      |
| ------------------- | ------ | ------------------------------- | ---------------------------------------------------- |
| **Case drafted**    | partly | A bug must name a test          | Steps, expected results, and every other ticket type |
| **Writing**         | partly | An instruction, for bugs        | A separate agent                                     |
| **Checking**        | no     | -                               | Typed evidence is accepted as it is                  |
| **Case unclear**    | no     | -                               | Everything                                           |
| **Locked**          | no     | -                               | Agents can edit their own checks                     |
| **Passing**         | partly | A check marked pass by an agent | The real result of each test                         |
| **Failing**         | partly | A failed check blocks Done      | The real result of each test                         |
| **Set aside**       | no     | -                               | Everything                                           |
| **Change proposed** | no     | -                               | Everything                                           |
| **Owner decides**   | no     | -                               | Everything                                           |
| **Retired**         | no     | -                               | Everything                                           |

## Version of main

| State               | Today  | What exists                           | What is missing                                                         |
| ------------------- | ------ | ------------------------------------- | ----------------------------------------------------------------------- |
| **Waiting to test** | partly | Tests start on every push to main     | Merges do not share a run                                               |
| **Testing**         | partly | Usually reuses the merge queue result | A full run on dev after merging                                         |
| **Broken**          | partly | A failed version cannot be deployed   | Anyone being told, and a limit on reruns                                |
| **Can be released** | partly | Deploy needs green tests              | Choosing the newest good version                                        |
| **Live**            | partly | Deploy records what runs              | Watching it after the first 3 minutes                                   |
| **Never released**  | no     | -                                     | Everything                                                              |
| **Replaced**        | partly | The previous image is recorded        | A state                                                                 |
| **Rolled back**     | partly | Only when the deploy itself fails     | Later problems; today it restores a backup, which would lose newer data |

## Failure loop

| State                 | Today  | What exists                  | What is missing                    |
| --------------------- | ------ | ---------------------------- | ---------------------------------- |
| **Grouping**          | partly | Merge queue failures, by job | Individual tests                   |
| **Investigating**     | partly | Only for unusual token usage | Failed tests and live problems     |
| **Rerunning**         | partly | Browser tests are rerun once | The cause, and a limit             |
| **Fixing**            | partly | An ordinary bug ticket       | A link to the failure, and a limit |
| **Undoing**           | no     | -                            | Everything                         |
| **Fixing after undo** | no     | -                            | Everything                         |
| **Fixing the test**   | partly | An instruction               | A ticket by itself, and a limit    |
| **Producer decides**  | partly | Some failures are routed     | A state, a limit, then the owner   |
| **Owner decides**     | partly | A general question           | A link to the failure              |
| **Closed**            | partly | Queue trouble clears         | It can expire without a pass       |

## Upkeep batch

| State          | Today | What exists | What is missing                |
| -------------- | ----- | ----------- | ------------------------------ |
| **Collecting** | no    | -           | Nothing collects loose tickets |
| **Picking**    | no    | -           | Everything                     |
| **Building**   | no    | -           | Everything                     |
| **Closed**     | no    | -           | Everything                     |

## An agent's run

| State        | Today  | What exists                       | What is missing                                        |
| ------------ | ------ | --------------------------------- | ------------------------------------------------------ |
| **Starting** | partly | Only for agents Docket starts     | One rule for every agent                               |
| **Working**  | partly | A claim renewed by activity       | Quiet after 15 minutes; today 30                       |
| **Waiting**  | partly | Parking keeps the claim           | An end time is optional                                |
| **Quiet**    | partly | Shown as stale                    | After 60 minutes the claim is taken away automatically |
| **Lost**     | partly | The producer can take over        | The producer confirming it first                       |
| **Ended**    | partly | Ends with a reason                | A missing handover only warns                          |
| **Replaced** | partly | Docket restarts some agents twice | A guaranteed handover                                  |

## Anything that needs the owner

| State                | Today  | What exists                                        | What is missing                                                |
| -------------------- | ------ | -------------------------------------------------- | -------------------------------------------------------------- |
| **Being written**    | no     | -                                                  | Requests are checked only when sent                            |
| **Waiting on owner** | partly | Needs You                                          | Only packets need full steps; questions and other cards do not |
| **Being discussed**  | yes    | Questions and packets can be discussed             | -                                                              |
| **Deferred**         | partly | Ordinary questions return when their ticket starts | Packets and other cards                                        |
| **Out of date**      | partly | Plan approvals are withdrawn when they change      | Questions and packets                                          |
| **Answered**         | partly | Sent to the agent that asked                       | The producer, if nobody picks it up                            |
| **Settled**          | partly | Decision and pickup are both recorded              | One state that needs both                                      |
| **Withdrawn**        | yes    | Who and why are saved                              | -                                                              |
