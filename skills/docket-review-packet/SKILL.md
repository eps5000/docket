---
name: docket-review-packet
description: Hand work to the owner for human review in Docket. Covers declaring good human review items, preparing evidence, writing a submit_packet the owner can verify in minutes without asking you anything, and handling later rounds. Use when an item has (or needs) human review items, or when you're about to call submit_packet or get_review.
---

# Review packets the owner can clear in minutes

The packet is the most expensive moment in the loop, because it costs the owner's time. A good one lets them verify without asking you anything. A vague one costs a round trip and a second packet.

## 1. Declare human review items early

Use `declare_human_review`, ideally during Planning or at the latest when you write the plan.

| Good                                                                          | Bad                   |
| ----------------------------------------------------------------------------- | --------------------- |
| "On your phone, drag a recipe between days. Does it feel right?"              | "Check drag and drop" |
| "Export one week's list and paste it into your notes app. Does it read well?" | "Verify export works" |
| "Sign in from a second browser. Is the first one signed out within a minute?" | "Test sessions"       |

**Each item should be:**

- one plain instruction;
- something only a person can judge (feel, wording, a real device), not what your tests already prove;
- 1–5 items per packet.

Declare review only for a reason in `../docket-producer/references/release.md`. A new epic releases on itself; an epic with an active legacy Release ticket uses that ticket. With no declared review, close through `set_status done` after its checks. For a reviewed release, stage in the project's staging environment named in its Workflow notes first; staging does not update production.

**If an epic ships as one PR,** declare once on the epic. With no human review items, you close the item yourself with `set_status done`.

**Items stay put once the owner relies on them.** Never remove or reword an item set at Ready, one the owner added, or a Release's "Accept or defer this release for real users": `update_human_review` refuses with `review_item_protected`. If an agent check can do what an item asks, propose the move instead: `update_human_review { id, hr_item_id, expected_version, move_to_check: { check, reason } }`. The owner approves it (the item goes, the check is added) or keeps it as review. Before Ready you may still change items you declared yourself.

For a review that the owner must approve before this release can finish, declare `{ text, must_pass_reason }` instead of a plain string. The reason appears in the owner's packet. A Must pass item cannot move to later work or an agent check, and an agent cannot remove, reword or unmark it. Only the owner may change the mark before the packet is sent.

## 2. Before you submit

- [ ] Everything is committed, pushed and reported (`report_commit … pushed: true`).
- [ ] Ordinary agent checks pass. On an epic release or legacy Release ticket, checks marked `after_review` and work steps may remain open in Review; settle them before Done. A failed check needs a recorded gap.
- [ ] You know the exact commit the packet is built from (`built_from_commit`), and it's been reported.
  - **No code?** A Design or Exploration ticket, or an epic release with no commits, sends `built_from_documents: [{ name, version }]` instead: the document versions the owner reviews. Its `how` says what to read in each.
- [ ] Screenshots or recordings are uploaded for anything visual: `put_document { kind: "packet_attachment" }`. Keep the `document_version_id`s.
- [ ] Nothing is left running for the owner. Give them commands to start what they need, instead of leaving a preview server running after your run ends.

## 3. Write the packet

Call `submit_packet` with these fields:

| Field         | How to write it                                                                                                                                                                                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `estimate`    | An honest owner time, such as `"10 min"`. If it's above 20 minutes, ask yourself whether the packet should be split.                                                                                                                                                                                              |
| `how`         | 1–15 steps the owner can follow **without you**. First: `Verify target: <URL>` or `Verify target: document <name> vN`; never the production URL. For a Release, first name the project's review environment from its Workflow notes, its URL and candidate version. Then give exact actions and expected results. |
| `checked`     | What you already verified, each with `provenance` (`agent`, `observed` or `ci`) and `evidence` (the command and its result, or the CI run). That way the owner doesn't repeat it.                                                                                                                                 |
| `gaps`        | What you didn't or couldn't verify ("Not tested on Android"). Honest gaps build trust, and missing ones break it.                                                                                                                                                                                                 |
| `attachments` | The uploaded versions, each with a one-line caption saying what it shows.                                                                                                                                                                                                                                         |

**Example `how`:**

```
1. Verify target: preview at http://127.0.0.1:5173/plan (branch rcp-12-planner).
2. Open the preview on your phone (same Wi-Fi) or in a narrow window.
3. Drag "Lentil soup" from Monday to Wednesday dinner: it should snap into the slot and stay after a reload.
4. Keyboard only: Tab to a recipe, Space to lift, arrows to move, Enter to drop.
```

**After submitting,** the item moves to Review. Call `finish_run { result: "finished", summary }` and stop. Don't wait in the session for the decision.

## 4. Later rounds

- **The owner sends it back:** it shows up as `resumable`. Claim it again, then call `get_review { id }`.
  - Each "changes" note is already a checklist step, or a new Bug (see `result_ref`).
  - Approved items stay approved.
  - A moved item stays decided and unverified on this item. If an older bare deferral has no destination, suggest its reason and home with `update_human_review.propose_later_work`; the owner confirms it in the review section.
- **Fix, then resubmit:**
  1. Fix and report the commits.
  2. Submit a new packet from the new commit.
  3. In `how`, point the owner at what changed since the last round.
- **A commit after submitting** still gets `report_commit`. For a ticket or a code-only change, the owner may ask for a fresh packet. For an epic whose Build ticket closes after its open packet was sent, finish Build and call `submit_packet` again: Docket replaces that round automatically. Moved review items remain decided and never hold the new round.

## Don't

- Ask the owner to verify what tests already prove.
- Write steps that need you to explain them ("run the usual setup").
- Hide a failing check or an untested platform.
- Close the item with `set_status` while review items are undecided. It fails by design.
