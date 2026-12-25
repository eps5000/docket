---
title: Token use
summary: What Docket measures from your local agent logs, what it never keeps, how tokens reach a ticket, and how to read the cost estimate.
group: Operations
order: 3
anchors:
  - settings.token-use
  - overview.token-use
  - item.token-use
related:
  - security-and-protected-mode
  - first-look-around
---

Docket can show how many tokens each ticket and epic used. It's **off** until you turn it on.

## Turning it on

Go to **Settings → Connections → Measure token use from local agent logs**. The note beside the switch says:

> Turn this on for more accurate token use per ticket and epic. To do this, a helper on this computer needs access to your local Codex and Claude Code session logs, which include your conversations with those agents. Docket doesn't use that content. For sessions Docket can place, the helper keeps token counts, model, session ID, time and working folder. For sessions it can't place, it may send anonymous totals per session and quarter hour, with no folder or session name. A requested session check keeps counts and tool names, never conversation text, commands, file names or paths. Turn this off at any time to stop reading the logs.

The status beside the switch is one of:

- **Off:** nothing is read. The helper doesn't open the log files at all.
- **On, but the helper isn't running:** the setting is on, and nothing is reading the logs. The helper is the `docket-sync` program on this computer.
- **On. Last read…:** the last time the helper checked in.

**Turning it off** stops reading on the helper's next cycle and does nothing else. Counts already collected stay in Docket, hidden, until you turn it back on or delete their project.

## What the helper keeps

For sessions in a known workspace, the helper keeps token counts, model, session ID, time and working folder. It doesn't keep your messages, the agents' replies, tool output or file contents.

For a session Docket can't place, it may send anonymous token totals per quarter hour and a one-way code for the random session ID. It doesn't send the folder path or session name. These totals count as **Outside tickets**, with no ticket guessed. A workspace is known when a run recorded it, when you added it as a coordinator folder, or when Orca registered a dedicated worktree in the same repository with an exact ticket key in its folder and branch. Detached review worktrees can use the folder key. Docket reads no conversation content from Orca.

If one known session stands out, Docket may ask the helper for a **session check**. The helper counts steps, context size, tools used by name, repeated calls, large outputs and errors from that one log. It keeps no message text, commands, file names or paths. It checks at most one session at a time, at low priority, no more than once an hour.

## How tokens reach a ticket

Docket never guesses.

- **Linked to a ticket:** the turn ran in a run's recorded workspace, during that run, and exactly one ticket matches.
- **Dedicated worktree:** when no run window matches, a registered Orca worktree named for exactly one ticket or epic links its turns there. This includes planners, designers, reviewers and producers who did not claim a Docket run in that folder.
- **Project overhead:** the session ran in a **coordinator folder**, which you list under the switch. Add the folders where your coordinator or heartbeat sessions run.
- **Not linked to a ticket:** the turn ran in a known workspace, but no single ticket matches. For example, it ran before the agent claimed the ticket, or two tickets shared the folder at that moment.

## Who used the tokens

Overview and the daily brief group the tokens Docket read by quarter hour. A rolling window includes the whole first quarter hour it touches.

- **Tickets** includes all work tied to a ticket, even when a producer did it.
- Other work appears under its known role, such as **Producer**, **Reviewer** or **Coordinator**. A producer running in a Docket chat counts once.
- **Outside tickets** includes work with no known role. Across all projects it also includes anonymous totals from unknown folders. These totals cannot be assigned to an individual project.

The shares use all four token kinds and round to 100% together. **Shares unavailable** means Docket lacks a reliable reading or cannot tell which group to count. **No tokens recorded** means the reading contains no tokens for that selection. The cost estimate covers only placed work in the selected time span.

## Reading the numbers

Tokens come in four kinds, and Docket keeps them apart because their prices differ a lot:

- **New input:** what the model read at the full price.
- **Cache reads:** input reused from the cache, at a low price. This is usually most of the tokens.
- **Cache writes:** input stored in the cache for reuse.
- **Output:** what the model wrote.

**Tokens are measured. Dollars are an API-equivalent estimate:** what the same tokens would cost at the provider's published list price, from a dated price table in Docket. A subscription plan may cost less.

If a model has no sourced price, Docket shows its tokens and **Cost not available**. It never makes up a price. OpenAI lists two cache write prices and Codex logs don't say which applied, so Codex cache writes are left out of the estimate, and the page says how many tokens that covers.

You'll find token use on **Overview**, on a ticket or epic under **Details**, and in the **daily brief** under *What it cost*.
