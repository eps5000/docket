# The epics, in order

Status: the owner approved this order on 2027-01-01 and the tickets are filed. Docket owns their status from here. Scores are first guesses on the 1, 2, 3, 5, 8, 13 scale; planning sets the real ones. The gaps behind each row are in [comparison.md](comparison.md).

Two fixes go first, as single tickets:

| Fix | Score | Why now |
| --- | --- | --- |
| DKT-936: a ticket with no epic cannot close without a merged change and a passed check | 2 | 202 of the 278 open tickets have no epic |
| DKT-937: "Next to start" stops skipping approved epics that have no producer | 1 | The roadmap names only newly requested epics; no test covers an approved one |

## 1. Delivery you can trust

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 1 | DKT-938: Tests you can trust | Flaky tests are fixed, and planted bugs prove the suite catches real ones | 5 | - | DKT-744, DKT-837, DKT-831, DKT-676, DKT-880, DKT-899, DKT-818, DKT-826, DKT-727, DKT-788, DKT-933, DKT-889, DKT-886, DKT-861, DKT-580 |
| 2 | DKT-939: States run by code | Docket makes each move itself, checks the contract, and enforces limits and try counts | 5 | - | - |
| 3 | DKT-940: Docket sees every test | Each test's real result is in Docket, for each version | 5 | 1 | - |
| 4 | DKT-941: Every failure gets fixed | A failure becomes one investigated ticket, and ends fixed or with you | 5 | 2, 3 | - |
| 5 | DKT-942: Switch off and undo | Unfinished work ships switched off; a bad change is undone without losing data | 5 | 3 | - |
| 6 | DKT-943: Straight to main | Quick checks before merging, the full suite on each version after | 5 | 4, 5 | - |
| 7 | DKT-629: Release and watch | You review once, Docket releases a proven version and watches it | 5 | 6 | DKT-629, replanned |

## 2. Requests you can act on

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 8 | DKT-944: Every request is a packet | Nothing reaches Needs You without the context, steps and buttons to finish it | 5 | - | DKT-929, DKT-919, DKT-907, DKT-917, DKT-904, DKT-838 |

## 3. Planning and building

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 9 | DKT-439: One approval at a time | You approve the spec, then the prototype, then the plans | 5 | 2, 8 | DKT-439, replanned |
| 10 | DKT-945: QA plan | Every epic has test cases people can read, checked against the spec | 5 | 9 | DKT-911, DKT-912, DKT-914 |
| 11 | DKT-946: Tests first | One agent writes the tests, another builds, a third checks | 5 | 3, 10 | DKT-913 |
| 12 | DKT-630: No job is lost or stuck | The producer hears first and decides; Docket never takes a job away by itself | 5 | 2 | DKT-630 |
| 13 | DKT-572: One producer per epic | One producer from planning to release | 3 | - | DKT-572 |
| 14 | DKT-631: Docket handles pull requests | Docket creates, tracks and merges them | 5 | 6 | DKT-631 |

## 4. Features and upkeep

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 15 | DKT-947: Features | Every epic and ticket has a home | 3 | - | - |
| 16 | DKT-948: Upkeep batches | Loose tickets are matched to features and fixed in small batches | 5 | 15 | The 202 loose tickets |
| 17 | DKT-949: Assess a feature | Turn a pile of ideas into a feature brief by chatting | 5 | 8, 15 | - |
| 18 | DKT-950: Phases on the roadmap | Phases split into small epics, and Docket says what to plan next | 5 | 17 | - |
| 19 | DKT-951: One prototype per feature | Epics change one shared prototype instead of making their own | 5 | 9, 18 | - |

## 5. Setup and knowledge

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 20 | DKT-952: Guided project setup | Point at a folder; rules, install and test come before any work | 5 | - | - |
| 21 | DKT-953: Project playbook | Docket studies the code and proves it can run it | 5 | 20 | - |
| 22 | DKT-222: Knowledge base | An investigation first; the epic is scored after it | 2 | - | DKT-222 |

## Order

1. Finish what is in progress: DKT-278, DKT-307 and DKT-731.
2. The two fixes, then 1, 2 and 8, which do not wait for each other.
3. 3, then 4 and 5, then 6, then 7.
4. Beside delivery, as agents are free: 15 and 16, then 9, 12 and 13.
5. 10, 11 and 14.
6. 17, 18 and 19, then 20 and 21. The knowledge base investigation fits anywhere.

Trustworthy tests come first because merging straight to main and automatic undo are only as safe as the tests behind them.

## When an epic is Done

The owner decided on 2027-01-01 that an epic is Done when it is live. It takes effect when DKT-629 ships; until then an epic closes on its review-environment checks.

Other work should still wait only for an epic being accepted and merged, never for it being live, because production must not hold up development. Confirm that with the owner when DKT-629 is planned.
