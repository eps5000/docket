# Proposed epics, in order

Status: waiting for the owner. No ticket has been filed or changed. Scores are first guesses on the 1, 2, 3, 5, 8, 13 scale; planning sets the real ones. The gaps behind each row are in [comparison.md](comparison.md).

Two fixes go first, as single tickets:

| Fix | Score | Why now |
| --- | --- | --- |
| A ticket with no epic cannot close without a merged change and a passed check | 2 | 202 of the 278 open tickets have no epic |
| "Next to start" stops skipping approved epics that have no producer | 1 | The roadmap names only newly requested epics; no test covers an approved one |

## 1. Delivery you can trust

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 1 | Tests you can trust | Flaky tests are fixed, and planted bugs prove the suite catches real ones | 5 | - | DKT-744, DKT-837, DKT-831, DKT-676, DKT-880, DKT-899, DKT-818, DKT-826, DKT-727, DKT-788, DKT-933, DKT-889, DKT-886, DKT-861, DKT-580 |
| 2 | States run by code | Docket makes each move itself, checks the contract, and enforces limits and try counts | 5 | - | New |
| 3 | Docket sees every test | Each test's real result is in Docket, for each version | 5 | 1 | New |
| 4 | Every failure gets fixed | A failure becomes one investigated ticket, and ends fixed or with you | 5 | 2, 3 | New |
| 5 | Switch off and undo | Unfinished work ships switched off; a bad change is undone without losing data | 5 | 3 | New |
| 6 | Straight to main | Quick checks before merging, the full suite on each version after | 5 | 4, 5 | New |
| 7 | Release and watch | You review once, Docket releases a proven version and watches it | 5 | 6 | DKT-629, replanned |

## 2. Requests you can act on

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 8 | Every request is a packet | Nothing reaches Needs You without the context, steps and buttons to finish it | 5 | - | DKT-929, DKT-919, DKT-907, DKT-917, DKT-904, DKT-838 |

## 3. Planning and building

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 9 | One approval at a time | You approve the spec, then the prototype, then the plans | 5 | 2, 8 | DKT-439, replanned |
| 10 | QA plan | Every epic has test cases people can read, checked against the spec | 5 | 9 | DKT-911, DKT-912, DKT-914 |
| 11 | Tests first | One agent writes the tests, another builds, a third checks | 5 | 3, 10 | DKT-913 |
| 12 | No job is lost or stuck | The producer hears first and decides; Docket never takes a job away by itself | 5 | 2 | DKT-630 |
| 13 | One producer per epic | One producer from planning to release | 3 | - | DKT-572 |
| 14 | Docket handles pull requests | Docket creates, tracks and merges them | 5 | 6 | DKT-631 |

## 4. Features and upkeep

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 15 | Features | Every epic and ticket has a home | 3 | - | New |
| 16 | Upkeep batches | Loose tickets are matched to features and fixed in small batches | 5 | 15 | New, then the 202 loose tickets |
| 17 | Assess a feature | Turn a pile of ideas into a feature brief by chatting | 5 | 8, 15 | New |
| 18 | Phases on the roadmap | Phases split into small epics, and Docket says what to plan next | 5 | 17 | New |
| 19 | One prototype per feature | Epics change one shared prototype instead of making their own | 5 | 9, 18 | New |

## 5. Setup and knowledge

| # | Epic | What you get | Score | Needs | Existing tickets |
| --- | --- | --- | --- | --- | --- |
| 20 | Guided project setup | Point at a folder; rules, install and test come before any work | 5 | - | New |
| 21 | Project playbook | Docket studies the code and proves it can run it | 5 | 20 | New |
| 22 | Knowledge base | An investigation first; the epic is scored after it | 2 | - | DKT-222 |

## Order

1. Finish what is in progress: DKT-278, DKT-307 and DKT-731.
2. The two fixes, then 1, 2 and 8, which do not wait for each other.
3. 3, then 4 and 5, then 6, then 7.
4. Beside delivery, as agents are free: 15 and 16, then 9, 12 and 13.
5. 10, 11 and 14.
6. 17, 18 and 19, then 20 and 21. The knowledge base investigation fits anywhere.

Trustworthy tests come first because merging straight to main and automatic undo are only as safe as the tests behind them.

## Still to decide

**When is an epic Done?** The map says when it is live and has been watched. Docket today, and the owner's rule from 2026-12-13, say production never holds an epic open. Recommendation: where the owner presses the release button, the epic is Done once accepted, and the version is tracked until it is live. Where releases are automatic, the epic stays open until it is live. This would change the map, and has to be settled before epic 7 is planned.
