# Docket (formerly Task Lite): V1 UI spec (handoff)

Status: ready to build, 2026-11-07. This is the screen-by-screen contract for the web UI. Read it together with [BUILD_SPEC.md](BUILD_SPEC.md), which covers data, rules and API.

**Decision 67 update (2026-11-24):** Release replaces the earlier inferred or marked "finish line" everywhere. DKT-151 (BUILD_SPEC §5.47): an epic created from then on gets no Release ticket and releases on itself; an epic that still has a Release ticket shows it as the final Map column, and one without has no Release column. Older finish-line wording in this document is superseded by §5.47 of BUILD_SPEC and the decision 67 notes in §6.2.5 and §6.3.4.

**References:**
- **Visual reference:** [design/prototype.html](../design/prototype.html) (revision 22). Its CSS is the source for every token and measurement here. Copy its token block into `web/src/styles/tokens.css` unchanged.
- **Where documents disagree:** this spec wins over the prototype. [UI_DESIGN.md](UI_DESIGN.md) explains *why*; read it when you have to make a judgement call.

---

## 1. Overview

**Who and why.** One owner, on one machine, supervising AI agents several times a day. Agents coordinate through Docket; this UI is how the owner sees and steers that coordination. The UI answers four questions, in this order:
1. What needs me?
2. What are agents doing?
3. Where is the work?
4. What happened?

Agents do almost all the writing. The owner verifies, decides, nudges and archives.

**Principles to apply when this spec is silent:**
1. **"For you" first.** Only Overview has a red badge, counting the owner actions in its Needs you section.
2. **Never blur provenance.** Owner approval, agent claims, observed child runs, relayed logs and CI look different. Nothing but an owner decision looks like approval.
3. **Unknown is not done.** Stale never becomes a check mark.
4. **One job per view.** Tickets and epics have four tabs: Details, Checklist, Dependencies (Map on epics) and Activity. Don't mix their content.
5. **Less text.** No explanatory subtitles under page titles. Rules show up where they apply (button labels, footnotes). Prefer a count or a dot over a sentence.
6. **Reversible or confirmed.** Owner mutations get an Undo toast. Destructive ones get a confirmation dialog with focus on Cancel.

---

## 2. Shell and layout

```
┌──────────────┬────────────────────────────────────────────────────────────────┐
│ Sidebar 220  │ Header: breadcrumb · [+ New item|▾] · [Search… Ctrl K] · [theme]│ 9px 18px padding
│  Logo        ├────────────────────────────────────────────────────────────────┤
│  Project ▾   │ Open-item tab strip (only when ≥1 item open)                    │
│  Needs you ③ ├────────────────────────────────────────────────────────────────┤
│  Roadmap     │ View: padding 18px 20px 28px                                    │
│  Work        │                                                                 │
│  Agents ⑤    │                                                                 │
│  Agent files │                                                                 │
│  SERVICE-WIDE│                                                                 │
│  Settings    │                                                                 │
│  ● Healthy·3 │                                                                 │
└──────────────┴────────────────────────────────────────────────────────────────┘
```

- **Grid:** `220px minmax(0,1fr)`. Every grid child needs `min-width:0`. (Without it, wide maps and tables push the layout wider than the window.)
- **Sidebar:**
  - **Project switcher** (*All projects* or one project): a menu of radio items, each with its for-you count. It scopes every page except Settings. Below the projects and the hint, after a separator, comes **Project decisions** (a `menuitem`, only with a project chosen; decision 38), which opens that project's Decisions page (§6.3.7), and the last item is **+ New project** (a `menuitem`; B32), which opens the New project dialog (§6.7d). Arrow keys, Home and End reach it like the projects.
  - **Nav items:** Overview (red badge = the owner actions, decision 41), **Roadmap** (DKT-302; no badge: the order is advice, never an owner action), Work, Agents (gray badge = tickets being worked in the current project, the Overview card's *being worked*; parked or waiting tickets aren't counted; no badge at 0), **Agent files** (B25: project-scoped like the others, so not under the divider), then the "Service-wide" divider, Settings and **Help** (decision 29).
  - **Health line** at the bottom: "Healthy · N clients", linking to Settings. When unhealthy, it shows "Service problem" in `--bad` with the same link.
  - **Version indicator** directly below Health (§6.7f): running Docket version and update state; opens the installation popup. On the 64px rail its icon and state dot remain visible, and its accessible name retains the version and state.
- **Header:**
  - **Breadcrumb:**
    - `Scope / Page`;
    - tickets: `Project / ◆ Epic / ID Title`, where the epic is a link back to the tab you left;
    - packet: `Overview / Human review · ID`;
    - Settings: `Settings` plus a "Service-wide" pill.
  - **+ New item** (primary), **Search** (opens the palette; `Ctrl K` or `/`), and a theme toggle cycling System → Light → Dark.
  - **+ New item** (B32) is a split button. The main part stays one click for Quick capture (§6.9); its tooltip is "New item: capture it in Inbox". A caret beside it (accessible name "More to create", tooltip "Create a new item or a new project") opens a small menu: **New item** ("Capture it in Inbox") and **New project** ("A key, a name, then what next"). With no projects, the whole button is **+ New project** (tooltip "Create your first project") and opens New project. There is no keyboard shortcut for New item (there wasn't one before either).
- **Open-item tabs:** every ticket or epic you open becomes a tab.
  - Each tab is a fixed 200px with type icon, ID and title, and an × to close.
  - At most 8 tabs; when a 9th opens, the oldest inactive one closes.
  - Each tab remembers its own view tab.
  - Closing the active tab moves to its neighbour, or back to the page you came from.
  - The strip scrolls sideways and is hidden when empty.
  - **It doesn't show on Overview (`/`; B56).** The tabs stay open, and are there again on the next page that shows the strip.
- **Breakpoint at 1180px and below:**
  - the sidebar becomes a 64px icon rail (labels move to `title` and `aria-label`);
  - Overview stacks Needs you and Health to one column, with its four numbers, charts and lower cards still side by side;
  - on the packet screen, the decision panel moves under the queue (columns `220px | 1fr`, rows `auto 1fr`).
- **Minimum supported window:** 1024×768. Narrower layouts are out of scope for V1 (host-only, desktop), except that the Roadmap (§6.1f) stacks and the questions window (§6.3) works down to 375px; at 700px and below the header wraps rather than spilling sideways.

**Persistence:**

| State | Storage | Why |
|---|---|---|
| Project scope | `sessionStorage` (resets on every new visit) | Owner decision 10: never unknowingly scoped |
| Open-item tabs + each tab's view | `sessionStorage` | Like browser tabs |
| Theme | `localStorage` | Preference |
| Desktop notifications on/off, and which events were already notified | `localStorage` | Opt-in per browser; no repeat notifications across tabs |
| Collapsed sections (per section *type*, e.g. "work") | `localStorage` | Close Work once, and it stays closed on the next ticket. A few sections start collapsed (Agents → Recent, the burn-down); opening one is remembered the same way |
| Work's last filter choice, per project (B43) | `localStorage` | Applied only when you arrive at Work with no filter in the URL; the URL then shows it |
| The map's *Hide implied links* switch (decision 60) | `localStorage` | `docket.mapHideImplied`: stored only when turned off; on for every map and the Dependencies tab note |
| Epic chat width (DKT-693) | `localStorage` | `docket.chatWidth`: Narrow by default; one browser choice for every epic chat |
| Unsent chat text (DKT-706) | `sessionStorage` | `docket.chat-draft.<chat id>`: one draft per Advisor or epic chat in this tab, cleared after the message is saved or the box is emptied |
| What is picked and typed for a question and not sent, per question (DKT-667) | `sessionStorage` | `docket.question-answer.<id>`: cleared when the answer is saved or the question closes (§6.3) |
| Everything else (filters, layout) | URL query | Shareable, Back works |

**Routes:**
- `/` Overview (decision 43); `/needs-you` redirects to its Needs you section (`/#needs-you`)
- `/brief?day=` the daily brief (decision 48; §6.1b)
- `/roadmap?per_page=` the global roadmap order (DKT-302; §6.1f). `?project=<KEY|all>` switches the scope, then drops out of the URL (as on Agent files); `per_page` (1–100, default 20) is the rows per page of each list
- `/overview/:metric` the list behind a number: `completed` (`?window=`), `agents_working`, `agents_waiting`, `in_flight`, `no_epic`
- `/work?layout=board|list|map|timeline&epic=&label=&quick=&has=&show=` (B43: `quick` is `startable`, `waiting`, `queued`, `blocked` or `progress`, Active when omitted; `has` and `show` are comma-separated. An old `filter=` link is mapped and rewritten in place, §6.2)
- `/items/:id?tab=details|checklist|deps|map|activity`
- `/documents/:versionId/view` a formatted planning document in a separate tab, leaving the approval form mounted in its original tab
- `/review/:id?round=`
- `/labels/:project/:name`
- `/projects/:key/decisions?filter=review&decision=` (decision 38; §6.3.7): a project's Decisions page. `filter=review` shows only agents' unconfirmed records; `decision` scrolls to one record and focuses it
- `/agents?state=` (Active now filtered to one run state) and `/agents#workspaces`
- `/resources?item_id=&run_id=&kind=&state=` the global private resource register, reached from Agents. It is service-wide and is not narrowed by the project switcher.
- `/agent-files?file=` (§6.7b); `?project=<KEY|all>` switches the scope, then drops out of the URL. `/settings/agent-setup` (B23–B24) redirects here
- `/settings`
- `/unlock`

---

## 3. Design tokens

Copy the prototype's `.tl` token block. Light and dark values below; the prototype supports both `data-theme` and `prefers-color-scheme`.

| Token | Light | Dark | Usage |
|---|---|---|---|
| `--bg` | #f6f7f9 | #0f1115 | Page |
| `--panel` | #fff | #161920 | Cards, sidebar, header |
| `--panel-2` | #f1f3f6 | #1c2029 | Board columns, hover, collapsed sections |
| `--line` / `--line-2` | #e3e6eb / #d3d8df | #2a303b / #363d4a | Dividers |
| `--ctl` | #8a929f | #6f788a | Control borders (≥3:1) |
| `--ink` / `--ink-2` / `--ink-3` | #16191f / #444c59 / #5f6878 | #e6e9ef / #b8c0cc / #99a2b4 | Text, secondary, tertiary (≥4.5:1) |
| `--on-fill` | #fff | #0f1115 | Text on solid fills |
| `--brand` / `--brand-soft` | #3b5bdb / #e8edff | #8ea2ff / #1d2440 | Primary buttons, links, focus, active tab |
| `--ok` / `--ok-soft` | #237032 / #e6f4ea | #5bd06f / #14281a | Success, owner approval |
| `--warn` / `--warn-soft` | #9a4705 / #fdf1e2 | #f0a020 / #2d2210 | For you, packet ready, attention dot |
| `--bad` / `--bad-soft` | #c22b2b / #fdecec | #ff7b7b / #351818 | Blocked, failed, cycle, conflict |
| `--info` / `--info-soft` | #1864ab / #e7f1fb | #5cb3f8 / #132536 | Callouts, deferred |
| `--violet` / `--violet-soft` | #6741d9 / #f0ebff | #a990ff / #241c3e | Agent work |
| `--st-<status>` / `-soft` / `-text` | see §5 | see §5 | The one status colour system (B47) |
| `--gray-soft` | #eef0f3 | #23272f | Neutral chips |
| `--t-epic` `--t-story` `--t-task` `--t-bug` | #7b2fa3 #2b7a3b #1c64b9 #c92a2a | #d197f0 #6fd384 #74b8f7 #ff8a8a | Item type squares |
| `--shadow` | 0 12px 40px rgba(20,25,35,.18) | 0 12px 40px rgba(0,0,0,.5) | Menus, dialogs |
| `--sans` | Inter, "Segoe UI", system-ui, -apple-system, sans-serif | | Base 13px/1.45 |
| `--mono` | ui-monospace, "Cascadia Code", "JetBrains Mono", Consolas, monospace | | IDs, SHAs, times (12px) |

**Type scale:**
- h1: 19px, weight 650, letter-spacing −.01em;
- h2: 14px, weight 650;
- h3 (section labels): 11.5px, uppercase, letter-spacing .06em, `--ink-3`, weight 650;
- secondary text: 12px `--ink-3`, never below 11.5px.

**Radii:** 4 (labels, kbd); 7–8 (buttons, inputs, nav items); 9–10 (cards, board columns); 12 (dialogs, shell); 999 (chips, filter chips).

**Spacing:** 4px base. Common gaps are 6, 8, 10, 12, 14 and 16. Card padding is 12px 14px; section header padding is 8px 14px 8px 8px; section body padding is 0 14px 14px 36px.

**Control sizes:** buttons 30px tall (small: 28px); icon buttons 32×32; inputs 30px tall; nav items 32px; filter chips 28px. Minimum target: 28px.

**Focus:** a 2px `--brand` outline with 2px offset on every focusable element (`:focus-visible`).

---

## 4. Components

| Component | Variants | Props | Notes |
|---|---|---|---|
| `Button` | primary, default, ghost, danger-text; sizes md, sm | `onClick, disabled, icon?` | Primary only for the one main action per view. A disabled primary uses brand at 55% opacity and keeps a label that says why ("Decide every item first"). |
| `IconButton` | — | `aria-label` (required) | 32×32. |
| `Chip` | status (7), blocked, human review (4), neutral, warn, ok, bad, info | `kind, children` | Rounded pill; always text, never colour alone. |
| `TypeBadge` / `TypeIcon` | Epic, Exploration, Design, Implementation, Bug, Release | `type, iconOnly?` | Each type has its own shape and accessible name. Rollout is an explicit word marker on Implementation, and inferred types say so. |
| `RunState` | live, reported, stale, parked, needs input, failed, finished, interrupted | `state, age?` | Icon shape + label + `title` holding the one-line meaning (§5). The live dot pulses, except under reduced motion. Used alone only where a state is counted. |
| `RunLine` | one per run state | `state, reason?, agent?, age?` | **The one run-state line** (§5): `state · reason · agent`, then the age at the right. Cards, the epic's Tickets list, Agents, the agent bar and Lead and runs all use it. The separators keep to the segment before them, so a wrapped line never starts with "·"; the state and the agent never break inside. |
| `WorkspaceStateChip` | In use, Parked, At risk, Safe to prune, Unknown | `state` | Agents → Workspaces, the agent bar, Where the work lives, and recovery Problems rows. At risk is `--warn`, Safe to prune `--ok`. |
| `Provenance` | owner (approve), owner (changes), owner (defer), observed, agent, relayed, CI, git | `kind, label?` | §5. Only the owner variants are solid-filled. |
| `Priority` | P1–P3 | `p` | Three signal bars plus a `title`. Never coloured. |
| `Label` | — | `name` | Outline tag, links to the label page. |
| `EpicLink` | — | `epic` | ◆ in the epic colour, plus the title; links to the epic. |
| `Card` | plain, padded | | 1px `--line`, radius 10. |
| `Section` (collapsible) | open, collapsed | `key, title, summary, extraHead?, defaultCollapsed?, id?` | The header is a button: chevron + h3 title + `· summary`, with `aria-expanded`. Collapsed sections use `--panel-2` and render only the header. Collapse state is per section *type* (§2). `defaultCollapsed` starts it closed until the owner opens it (Agents → Recent, the burn-down). |
| `ViewTabs` | ticket, epic | `tabs[{key, label, count?, dot?}], active` | ARIA tablist. A count is muted text after the label. A dot is 7px, amber or red, with sr-only text. |
| `TicketCard` | default, Blocked (red left edge), for-you (amber left edge), Queued (dashed `--st-ready` left edge; decision 57), done (+ Archive) | `item` | Shows ID + type icon + priority; title (2–3 lines); epic and labels; chips; the lead's `RunLine` with its age. A parked lead's line says what it waits on: "parked · waiting on the coordinator · claude · orca-w4", or "parked · ready to resume · …". **Unclaimed cards show no run line.** Decision 61: while the lead's partial exit waits on its producer, a line "◐ Finished partly: N items left" sits above the run line (`data-finished-partly`), with each item and its why in the tooltip, never as links (the card is one link). |
| `ForYouChip` | — | | Amber "For you" with the attention icon: a packet is ready or an agent asked you something. On list rows that have no amber card edge (the epic's Tickets list). |
| `EpicCard` | default, empty, matched | `epic, matched?` | Three fixed lines and a 4px `--t-epic` edge: (1) epic mark and title; (2) ID, mini status bar (decision 59), `n/N · Status` or `No tickets · Status`; (3) attention signals. Order: `N for you`, `Live`/`On hold`, `Blocked N`, `Release waits on N bugs`, `Waiting for: <step>`, `N untriaged`, `Not ready: N unshaped`, `Waits on N epics`, `PR checks failed`, `Queued N`. Signals that do not fit drop whole and become `+N`; the tooltip and accessible description retain every signal and its detail. An optional matched count leads line 3 and suppresses the duplicate signal. The epic page keeps the full activity, release, readiness, dependency and mid-flight lines. **Empty** (only its generated Release): the progress bar counts that ticket. |
| `ProgressMap` | epic, label, work | `items, scopeTitle` | §6.3.4. |
| `HandoffPacket` | live round, past round | `packet, verdicts` | §6.4. |
| `Toast` | info, error, with Undo | `message, tone?, onUndo?` | Bottom right. Info lasts 3.2 s, or 6 s with Undo. Errors use `role=alert` and `--bad` tokens, include the complete message and code, and stay until the owner uses *Dismiss error* so keyboard users can reach *Copy error*. The stack scrolls within the viewport when needed. |
| `ErrorCopyButton` | error | `text` | Small icon-only kit button with accessible name *Copy error*. It copies the complete displayed error text; a polite live status says *Copied* after success or *Couldn’t copy* after failure. DKT-438 uses it in error toasts; DKT-458 follows for Callouts and inline/form errors. |
| `Dialog` | default, destructive | `title, children, footer` | Max width 640px, overlay rgba(10,12,16,.38), 80px from the top. Traps focus, closes on Esc. Destructive dialogs focus Cancel first. |
| `CommandPalette` | — | | Groups: Work items, Labels, Go to. Arrow keys move, Enter opens, Esc closes. Archived items show an "Archived" tag. |
| `EmptyState` | — | `text` | One muted line inside the card. No illustrations. |
| `DecisionRow` | owner, agent; active, superseded, withdrawn, retired | `record, canAct` | §6.3.5. The authority badge must **not** look like review approval: no solid fill. |

<a id="dkt470-headline-part"></a>
### Epic headline part (DKT-491)

`EpicHeadline` has page, tile and row sizes. It shows the server's `verdict_word`, sentence and optional second line; the verdict key selects only its kit icon and tone. The page strip has a 4px verdict-colored left edge; Needs you and Stuck also have a soft verdict fill and full border. The page size has at most one main action at the far right, a planning document slot below the second line in the text column, up to three owner rows in one bordered panel before *Show all*, and nonzero counts for things due later, problems agents are handling and epics waiting for this one. The first owner row has a filled action; the rest have outlined actions. The rows due now precede the later count. Counts with entries open in place by keyboard or touch, taking the full width while open. Each entry has a small linked target ID unless it names the current epic; problem titles are bold and their sentences are plain text. When an older response has counts but no entries, their labels are plain text with no opener. Empty lists and zero counts leave no empty box.

Tile and row sizes use a bare icon and colored verdict word. Work Board tiles and Work List rows put the sentence below the verdict; Roadmap rows use the row's inline option. The tile sentence stops after two lines; its full text remains in the DOM and is available on hover and keyboard focus. A changed page sentence is announced once through a polite live region; a refresh with the same sentence leaves that region untouched. The `/dev/kit` states view exercises every shared state key and the three sizes at 1440×900 in light and dark. The kit part never classifies an epic or supplies owner-facing headline words.

---

## 5. Visual language (state → appearance)

**Item types** (decision 67; the source tokens are in `web/src/styles/tokens.css`):

| Type | Light | Dark | Icon |
|---|---|---|---|
| Epic | #7b2fa3 | #d197f0 | lightning bolt |
| Exploration | `--warn` | `--warn` | magnifier |
| Design | #2b7a3b | #6fd384 | drafting triangle |
| Implementation | #1c64b9 | #74b8f7 | angle brackets |
| Bug | #c92a2a | #ff8a8a | bug |
| Release | `--st-review` | `--st-review` | flag |

**Work status chips:**

| Status | Colour | Solid (light / dark) | In bars |
|---|---|---|---|
| Inbox | gray | #8a8c91 / #c5c7ce | solid |
| Planning | violet (decision 59) | #9d68fb / #7361ff | solid |
| Ready | blue | #0f65af / #35c3fc | solid |
| In progress (decision 59) | Done's green, on its way to Done | #136c3f / #5befa0 | hatched (dashed on chips; a hatched Map edge) |
| Review | magenta | #b51c6e / #ea509e | solid |
| Done | green | #136c3f / #5befa0 | solid |
| Queued (a state; decision 57) | Ready's blue, calm | #0f65af / #35c3fc | hatched (dashed on chips and edges) |
| Blocked (a state) | red | #ad0707 / #e0503c | solid |
| Canceled | dark gray, with strikethrough | #303337 / #727070 | hatched |

**One status colour system (B47).** Each status has three tokens in `tokens.css`: `--st-<status>` (solid: bars, legend swatches, card edges), `--st-<status>-soft` (chip fill) and `--st-<status>-text` (chip text). Chips, the Map's bar and legend, epic-card bars, Settings project bars and card edges all use them, and nothing else defines a status colour. A unit test over the real tokens holds, in both themes: every pair of bar colours at least 20 apart in CIEDE2000; at least 12 apart under simulated deuteranopia and protanopia; chip text at least 4.5:1; bars at least 3:1 on the track and the panel; every status at least 14 from the epic type colour. Bars always carry text or an accessible label, so status is never told by colour alone.

**On its way (decisions 57 and 59).** Queued and In progress have no colour of their own: each wears the tokens of the status it is on its way to, Queued Ready's blue and In progress Done's green, and **one pattern** tells them apart: hatched (2px stripes every 4px at -45°) in bars, legend swatches, the Board's column rules and the Map's card edges, and a dashed edge on chips. The kit draws both from one rule with a `--way` colour, so they can't drift apart, and In progress has no `--st-progress` tokens. A hatched bar segment is at least 8px wide, so a whole stripe always shows. Planning's old orange is retired and nothing uses it. The palette test holds the B47 distances over the seven statuses with their own colour, and checks that the shared hatch and dash rules use the right tokens, Done's text on its chip at 4.5:1 and its stripes at 3:1 on the track and the panel in both themes. Words carry the difference everywhere: the chip, column heading or card says In progress or Done, and Done cards on the Map are also green-filled with ✓. A card from outside the view keeps its dashed outline but a solid status edge, so an outside Done card never looks hatched.

**Queued, Blocked or Held (decision 57; BUILD_SPEC §5.40).** An item with an open blocker shows one chip (`WaitChip`, `data-wait`) next to its status, from the server's one classification. Each has a glyph and words, never colour alone:

- **Queued** (Ready's tokens with a dashed border, calm): "◷ Queued · Starts after RCP-12" or "… and 2 more", naming the open blocker likeliest to clear first.
- **Blocked** (`--st-blocked`, red), only when the wait needs attention: "⊘ Blocked · No next step · RCP-9" on cards and lists, with the plain sentence as its `title`, and spelled out on the item page ("⊘ Blocked · RCP-9 has no next step: nobody has shaped or assigned it"). The reasons, in words: No next step, Owner decision not asked, Canceled blocker, Blocker loop, Parked too long.
- **Held** (neutral, with the pause icon): "Held by your decision", and the decision's title on the item page.

The item page adds "Open blockers: RCP-12 (needs merge), RCP-14" in plain text, with "(needs merge)" or "(needs your verification)" on a done blocker whose link needs more.

**Decision authority** (decision records, §6.3.5). This is deliberately distinct from review provenance, whose solid fill means only human review approval:

| Badge | Style |
|---|---|
| Owner | outline in `--ink-2` with a person icon, the text "Owner" |
| Agent · claude | dashed violet outline (the same family as Agent-reported) |
| Superseded / Withdrawn | gray chip; the title is struck through |

**Run state** (labels and meanings come from `shared/`; the meaning goes in `title`):

| Label | Icon | Meaning |
|---|---|---|
| live | solid green, pulsing | Working: a client session or Orca chat is active |
| reported | violet ring | The agent says it's working, with no recent activity observed |
| stale | dashed ring | No signal; state unknown, not assumed finished |
| parked | ring with a pause bar, `--ink-3` | Waiting on purpose (on an item, the coordinator or a person, or until a time). Keeps its claim; never mistaken for finished. Shown as "parked · waiting on RCP-12", "· waiting on the coordinator", "· waiting on a person", "· waiting until Nov 20 10:00", or "· ready to resume" once what it waited on has cleared. |
| needs input | amber "?" | Waiting on you |
| failed | red "×" | Run ended with an error |
| finished | gray "✓" | Run ended normally |
| interrupted | ring "–" | Stopped without finishing (lease expired or released; a service restart for a child run that didn't signal in time, or in history from before decision 41) |

**One run-state line** (B20). Everywhere a run is shown with its context (Board and List cards, the epic's Tickets list, Agents, the agent bar, Lead and runs) it is one `RunLine`: `state · reason · agent`, then the age.
- **state:** the run state's icon and label;
- **reason:** why, when there is one worth a glance: what a parked run waits on, or "ready to resume";
- **agent:** `client · label`. Omitted where the agent has its own column (Agents) or its own line;
- segments are omitted, never left empty, and a wrapped line never starts with "·".

**Activity lines** (DKT-135; DKT-133 `status-cards.md` v2, variant A; BUILD_SPEC §5.51). A Work card, List row, map card and the agent bar show one server reading (`CardActivity`, built in `server/src/domain/work-card-activity.ts`) as at most two lines under the card's identity and status. The web formats ages and clocks and never re-classifies; workflow status stays on its own row.

**Quiet lead clock** (DKT-179; BUILD_SPEC §5.56). When the server's read-time liveness rule finds an open lead quiet, an amber clock sits beside the status badge on Work Board and List, the map, the item header and each affected row in the epic's Tickets list. Use the existing `--warn` token in both themes. Hover and keyboard focus expose one tooltip: “Quiet lead · silent 47m · lease expires in 13m · holder claude · worker-1” (or “lease expired” / “no lease time recorded”). The icon's accessible name includes the full text; a card's existing link or button receives focus, and a standalone clock receives its own focus outline. The clock does not mark the ticket For you or add to Needs you. It appears only when the lead's own Docket writes, Orca presence and active epic-ticket runs are all quiet; the owner sees a problem only when an owner action is needed.
- **Line 1:** the action or wait in words: "Live · Implementing", "PR CI pending · 3/12 jobs · 12m", "Exact CI run unknown", "CI out of date", "Waiting on producer", "On hold · coordinator", "Queued · after GF-370", "Blocked · blocker loop", "Blocked · pickup missed", "Blocked · run failed", "Waiting on owner review", or "Current activity unknown". The primary line never says only "reported" (FR-003). The CI phrase comes from the same server reading as the rest of the card; PR check rollups do not classify it.
- **Line 2:** the source and its age, then the next event or actor: "Orca 42s · next 14:40", "GitHub 45s · jobs checked 2m · check-in 14:40", "Agent claim 8m · check-in late", "Docket 4m · producer next", "No fresh source · producer next". Sources: *Session* and *Orca* are observations; *Agent claim* and *Coordinator* are declarations; *Docket* is Docket's own record (a park, a dependency, this reading); *GitHub* is the newest exact workflow observation. A retained CI job count has its own read age, distinct from the newer workflow observation.
- **Order:** a held project or decision and a Blocked dependency first; then the run's own problem: DKT-136's `missed_pickup` and `failed_run` Problems read Blocked with their triage owner ("Docket 6m · producer checking", "coordinator checking" or "owner next", from BUILD_SPEC §5.53's route), and an overdue check-in reads "check-in late"; a deliberate hold (parked or asking the owner); a Queued dependency; then the run's activity: live, a declared wait inside its check-in, or unknown.
- **Live mark:** the green dot, pulsing except under reduced motion, only on *live*, which needs a fresh same-session signal or Orca presence. A declaration, a claim, a parked or ended run, a report from another session and a pending CI run never show it (FR-002).
- **Details:** a labelled *Details* button beside the card's link or button, never inside it (accessible name "Details: evidence for GF-370"). Click, tap, Enter or Space toggles it (`aria-expanded`); Escape closes it and returns focus; a click outside closes it. Its region lists the status and classification, each observation and report with its source and exact time, the declaration and check-in, the dependency, any conflict (shown as a discrepancy, never blended), the producer action when a check-in is overdue, the next actor, the exact GitHub run and attempt as a link, bounded running-job names and completed/running counts with the job page's own observation time or "Job details unavailable", and when Docket checked. An out-of-date source says so and offers no exact run link. On the map it opens over the map; on List rows and the agent bar it opens in place.
- **Epics:** an epic's card and agent bar show its own reading only while it has a lead (its producer's run), with *Details* beside the card; without one there is no reading, and a live ticket shows under "Child progress".
- **Fitting 200px:** ordinary line 1 phrases are at most 24 characters with their prefix ("On hold · your answer", "Blocked · ask the owner"); CI can add an exact job count and elapsed segment. Details keeps the full evidence. The server supplies separate line 1 layout segments only for the CI phrase; ordinary phrases stay whole. Line 2 uses whole source, age and next-event segments. On the map card each line is one row (11px), and a trailing segment that doesn't fit drops whole, never mid-word, and stays listed in Details. Board and List lines wrap instead.
- **Map card:** with a reading, the lines replace the run-state label in the status row, and the *Details* button sits at the card's bottom right inside its measured height. Work, Map (including label-page maps) and item detail show the same server reading, with exact CI progress within those two lines and the exact run linked from their accessible detail. Board and List retain their separate PR and run links beside the card.

**Provenance:**

| Badge | Style |
|---|---|
| Your decision | Solid fill with a person icon, coloured by outcome: green = approved (**the only thing that means human approval**), amber = needed changes, blue = deferred, not verified |
| Observed child run | solid violet outline |
| Agent-reported | dashed violet outline |
| Relayed by lead | dotted gray outline |
| CI | blue tint |
| Git | neutral; never approval |

**Human review states:**

| State | Chip |
|---|---|
| Coming up | gray |
| Ready for you | amber |
| Approved | green |
| Deferred · not verified | blue |

The map and the board show human review as a person icon:
- **filled amber:** a packet is ready for you;
- **outlined:** review comes later;
- **none:** no human review.

---

## 6. Screens

Every screen has three states before its content renders:
- **Loading:** skeleton blocks for the card shapes after 200 ms. Never a spinner over the whole view.
- **Error:** an inline `--bad-soft` callout in place of the content, with the error code, one-line message and *Retry*.
- **Empty:** the per-card lines specified below.

### 6.0 First run (B32)
What a Docket with **no projects** shows. Deleted projects don't count: the test is the bootstrap's project list being empty. While bootstrap loads or fails, screens render as usual, so a slow start never flashes the Welcome page.

- **Needs you (`/`) is the Welcome page:**
  - **h1 "Welcome to Docket"** with the "?" (anchor `needs-you.welcome`, article "Your first look around"), and the line "The shared record your AI agents work from.";
  - **three starts**, as cards in a row (stacked under 1000px), each with an h2:
    - **Create a project:** "Start empty…", *New project* (primary) opens the New project dialog (§6.7d);
    - **Import from Jira:** "Copy a Jira Cloud project into a new Docket project, after a dry run…", *Import from Jira…* opens the import (§9.2) with *New project* selected;
    - **Onboard a repo with an agent:** the line to give an agent, "Onboard this repo into Docket as project <KEY>, using onboard_project." with *Copy*, the `onboard` prompt name, and a callout "The agent needs to be connected first: see Connect an agent" (a link to Help → Connect an agent);
  - **"How Docket works:"** one line (agents claim items, log what they do and hand finished work back for review; you decide on Needs you; Docket doesn't start agents), then *Read Help*.
- **Work, Agents and Agent files** show one line instead of their empty states: "No projects yet. Start on the Welcome page to create one, import one from Jira, or have an agent onboard a repo." (the link goes to `/`). Work and Agents show only their h1 and that line; Agent files keeps its defaults list below it (they can be installed user-wide before any project exists).
- **The header** shows *+ New project* (§2).
- **After the first project is created,** the New project dialog lands on its "What next" choices (§6.7d) and the scope switches to the new project. Closing it leaves the Welcome page for the normal Needs you.

### 6.1 Overview (`/`; decision 43)

**Delivery speed (DKT-369; FR-010–011):** Beside Token use after the charts, a Delivery speed card follows the Overview project selector, including All projects. It reads the last two full UTC weeks against the four before from `GET /api/reports/estimates`, and shows the server's recent, before and Dec 9–10, 2026 DKT-only baseline values and word verdict for ticket time, time to land, review rounds, cost per ticket and on-estimate share. Each comparison value names its usable ticket count; missing values show a dash (DKT baseline accuracy with no historical estimates says "not estimated"), and the server's “not enough data (n)” label is kept verbatim. All projects offers a collapsed per-project ticket-time and time-to-land list. The card links to the Delivery report with the selected project in the URL, uses colour only to reinforce the verdict word, scrolls its table at phone width, and adds nothing to Needs you, questions, notifications or counts. At phone width, the older Planning queue and Deferred cards stack so their actions remain within the viewport.

**Preapprove a host step (DKT-352):** On an eligible explicit DKT host-install row for a Ready or In progress item, show the plain one-sentence grant summary: exact helper target, Docket host, agent, one use, seven days and the reviewed-merge prerequisite. Keep the technical source and scope under a closed *Grant details* disclosure. The kit *Approve once* button performs the owner action in one click; a successful row reads *Preapproved*, then *Approval used* after its one use. An error stays on the row and asks the owner to reload. Review items, derived-only rows, other step kinds and Gameflow or other production actions have no approval button. Preapproval does not create a current Needs you action or change its count. Use kit components and tokens without new colours; the opened batch and Needs you fit 1440×900, and axe passes in both themes.

**Owner steps ahead (DKT-351, DKT-404):** Directly below the four summary numbers and above Needs you, show one collapsed kit Section only when queued or in-progress work has future owner steps. Its plain summary reads “Coming up for you · N owner steps in queued work”, “in-progress work”, or the queued/in-progress mix. Opening it groups the bounded rows by epic or the project's No epic group, with each owning ticket link, step text and “Waits for” prerequisites; the total remains accurate when only the first 30 rows are shown. Use DKT-206's typed declarations and source-backed derived steps, including host-installed shared paths. Ready review packets and open questions are current asks and belong only in Needs you. The batch is hidden at zero and adds nothing to Needs you, its badge or tab-title count. It uses the existing kit disclosure and tokens, with no new colours. The stable ticket/kind/target row key does not include source, so DKT-352 preapproval stays attached to the explicit declaration only. The collapsed and open batch plus Needs you fit 1440×900, with the open rows in a keyboard-reachable kit scroll region; axe passes in both themes.

**DKT-181 owner-action view, grouped by DKT-404 and revised by DKT-637:** When `owner_actions` is present, each action carries its epic `{ id, title }` or the project's computed `{ group: "no-epic", project }`. Needs you shows one group per epic with its name, ask count and individual actions, ordered by the most urgent ask. A Docket Update never appears here. A grouped question or packet keeps its existing inline action and answer dialog. Answered asks leave the group on refetch. The badge and all owner counts still count individual actions, not groups. A separate collapsed **Handled by others · N** section counts and lists producer, coordinator and Docket findings with their next steps. The badge, tab title, Overview metric and Daily brief use `owner_actions.length`; Overview metrics stay metrics. The older presentation below remains as a compatibility path for a server response without `owner_actions`.

**Production update context (DKT-637, replacing part of DKT-402 and DKT-529):** An Update is never a Needs you action or count. The sidebar indicator is the signal that a Docket update is available. No epic waits for the Update, and no production check is requested. Beside the owner Update button, show a passive reminder only while a newer Docket release is available: 'Update whenever it suits you. Nothing is waiting for it.' The separate finished-work list includes Done epics and standalone tickets, never child tickets. Its Docket section shows Done epics whose own or a child ticket's merged primary PR is newer than the running published release, and standalone tickets with their own newer primary PR. The list says 'The newest release may not include all of it yet.' When the running revision cannot be matched to a synced merged PR, it explains that the comparison is unknown and lists no Docket candidates. Its other-project section shows Done work from the last 14 days, with no claim about what is live in those projects. Each project shows its total and up to five links to the item. The status refreshes every minute while idle and every two seconds during an Update attempt or request, while the page is active. The owner Update button retains its safety checks, published-release identity and failed-attempt reporting.

**DKT-227 proposal rows:** A pending agent-file or Workflow proposal occupies one short line naming the file, shortened reason, changed-line counts and net character change. The row links to that exact proposal on Agent Files. Its card preserves the reason's line breaks and shows the actual content as a scrollable monospace line diff, with Approve and Decline actions beside the diff. Neither Needs you nor the Daily brief prints replacement Markdown or escaped newline sequences.

**DKT-296 owner attention, amended by DKT-407:** Outcome and planning-set forms come first. Current questions and packets show their project; unanswered ordinary questions tied to ended or released runs remain owner actions and sit in one collapsed **Older questions · N** group with Answer and Dismiss. Dismiss records the owner and time and offers Undo. Pending decisions appear in every project scope with their project name, but only explicit owner choices count as owner actions. A scoped view names how many owner items belong to other projects and links to the all-project view. The page and digest count the same global owner-action set; shaped tickets waiting on their epic and producer-session custody do not enter it. The **For you now** number counts only current packet and question rows; the Needs you heading and owner-action list show every routed owner action even when that number is zero.
Questions on Done, canceled or archived items never appear in Needs you or its counts, including older questions awaiting startup cleanup and answered questions awaiting a lost-session successor (DKT-505).
For a DKT-203 held managed resource, the owner action appears only after producer triage and current host-verified presence proof. It has *Stop it* and *Keep it* choices with confirmation text, available only in the owner's browser. Stop only records authorization for coordinator action; if the resource remains present after 24 hours, coordinator recheck and fresh producer triage can return the choice. Keep records owner_kept without touching the host. An aged hold before triage or without fresh proof stays in **Handled by others**.
An answered no-claim question with a lost asking session appears here as one owner question action only while a live successor candidate exists. Its action opens the item picker. With no live candidate, it moves to **Handled by others** with the coordinator as resolver and a step to arrange one. A returned asker, live reviewed successor or delivered answer removes the recovery action.
Answers three questions in about ten seconds: are agents making progress, is anything stuck, do I need to do anything? For one project or All projects. At 1440×900 the four numbers and the first owner action show without scrolling. Metric definitions are in BUILD_SPEC §5.24. Contents, top to bottom:

1. **h1 "Overview"**, "N things to act on" when there are any, a **Daily brief** link (§6.1b; decision 48), and the **time window** (`24h | 7d | 30d`, a pressed-button group): 7d by default, remembered in this browser (`docket.overviewWindow`), and safe when storage is unavailable.
2. **Four numbers**, each a link to the view behind it:
   - **Completed:** "18 items (tickets and epics)" → `/overview/completed?window=`, then "+6 vs the previous 7 days" (the sign and words carry the direction). It counts distinct items whose status entered Done in the window, including workflow closures and items reopened later;
   - **Tickets with agents (B56):** "4 being worked" and "3 parked/waiting" → `/overview/agents_working`, `/overview/agents_waiting`. Tickets at producer level, never raw runs or sessions. *Being worked* is the sidebar badge, from the same `agents_now`, and the badge uses the same words. One line under the four cards says: "Counts tickets in Docket, not agent sessions. Orca can show more sessions, because coordinators and helpers don't each hold a ticket." No session count is shown or estimated;
   - **In flight:** "23 tickets" → `/overview/in_flight`, "Queued 7 · Blocked 5" (each → Work, *Queued* or *Blocked*; decision 57), "7 of 74 Ready can start" → Work, *Startable* (decision 48);
   - **Needs you:** "3 to act on" counts only the owner's actions, including reviews, questions, proposals and owner problems, each linking to its section. Ordinary recorded decisions add nothing; a concrete project rule proposal remains a governance action (DKT-340). "✓ Nothing for you" at zero; coordinator holds remain visible below.
3. **Needs you and Health** (`2fr | 1fr`, one column at ≤ 1180 px). **Needs you · N** (`#needs-you`) shows the full total of owner actions, separately grouped non-custody agent problems that reached you, and coordinator holds; the badge and tab title show only the owner's part. With no rows, one line says "Nothing needs you". **Health** (`data-card="health"`): "n problems need you" counts only owner problems (→ `#problems`) or "No problems need you"; the last backup (→ Settings; "!" when it failed, is overdue or never ran); the **at-risk worktrees line** (→ Agents → Workspaces; B56), which separates what needs the owner from what doesn't, such as "3 worktrees hold unsaved work. None need you: agents own 2, and you kept 1 for later." It has a ✓ when none need the owner, a ? when Docket can't tell who owns one (it says so), and a ! only when one needs an owner choice under decision 41's routing; the collapsed lines "Agents are handling N problems" and "You acknowledged N problems"; "n agent file changes proposed"; "Docket handled N overlaps today"; and *All runs →*. Each state has a ✓ or ! as well as its words. None of these lines adds to the badge.
4. **Completed per day** (per hour for 24h): one series in the Done token, with a one-sentence summary saying items (tickets and epics) entered Done, a **vertical axis** of whole-number ticks from 0 (steps of 1, 2 or 5 times a power of ten, at most four intervals) with gridlines, the first and last date, and a screen-reader table of the same values and items. **Each bar opens a tooltip (B56)** on hover or keyboard focus: the date or hour, the count, and up to 6 items (newest first, ID and title, each a link), then "and N more"; an empty bucket says "None entered Done". The bars are one tab stop: ←, →, Home and End move between them, Tab goes into the tooltip's links, and Esc closes it. The tooltip stays inside the window at every edge. **Workload · N open:** a status bar per epic (`StatusBar`, B47 tokens) with a legend and a text label, its count linking to Work filtered to that epic ("No epic" → `/overview/no_epic`). The top 6 epics, then *View all open work →*.
   **Flow per day** (per hour for 24h; decision 48, BUILD_SPEC §5.29; `data-card="flow-chart"`) sits between the two: three small panels, **Finished**, **Merged** and **Parked**, over one time axis, each named with its total and its own whole-number scale from 0, because parks can far outnumber finished items. The summary specifies that Finished means items (tickets and epics) entering Done and Merged means work PRs, excluding merge queue batches. The divergence note follows when there is one, in plain text with no colour or badge. Under the chart, one line always says where Merged came from: "Merged counts only work PRs an agent recorded in Docket; merge queue batches are excluded", with how many finished tickets have none recorded, or, with GitHub connected (decision 49), "Merged counts work PRs from GitHub, excluding merge queue batches; last synced 4 min ago", or that the last sync is old and recent merges may be missing. Each time slot is **one button across the panels**, one tab stop (←, →, Home, End), whose tooltip gives all three values on hover or focus; Esc closes it. Assistive tech gets the summary and a table of the same values. The three cards share a row above 1320 px. Below that, Completed and Flow share one and Workload takes the next.
5. **Your Planning queue** and **Deferred, not verified:** a count and the top 3, with *View all N →* whenever the list has anything, so each count links to its view.

**One entry per epic for its questions (DKT-659; only with `DOCKET_SEVERAL_QUESTIONS` on, until DKT-663):** When an epic and its tickets have two or more questions needed now, or one and saved answers the agent hasn't got, Needs you shows them as one entry (`data-row="question-entry"`): the epic's title and ID, "4 questions for you" or "2 questions left, 2 answered", each question in full with *Sets a rule* and *Needed now* chips, and with saved answers "Your 2 answers are saved. The agent gets them together with the rest." Its buttons are *Send these now* (with saved answers) and *Answer* or *Continue*, named "Answer the questions on RCP-1"; they open the questions window (§6.3) on the first question needed now, or today's answer dialog when one is left. One needed question without saved answers keeps today's row. The entry counts each question needed now, in its group, the heading, the badge and the tab title. Below the owner's actions, two lists show what doesn't count: **In discussion · N**, each with "You asked to talk about this at 14:10. The agent will ask again, or say why it no longer needs to. The work that needs the answer still waits.", *Open the chat* and *Answer after all* (*Open review* for a review), and **Can wait · N**, each with "Docket asks again when RCP-19 Print a list is next." and *Answer now*, which opens the window on that question. Each question has its own row, so two questions on one ticket are two rows. Kit parts and tokens only; Needs you fits 1440 × 900 and axe passes in both themes. Without `owner_actions` (an older server) each question keeps its own row.

**DKT-301 roadmap suggestion (FR-005; BUILD_SPEC §5.65; `data-roadmap-advice`):** one quiet line under the four numbers, "Next to start" then the suggested epic as a link to it, its global rank and the reason (`DKT-3 · rank 5 · needs a producer`), or, when no committed epic needs a producer, "None. No committed epic needs a producer." It reads `next_to_start` from `GET /api/needs-you` for the current scope (the selector the digest also uses) and is absent only when an older server sends no such field. It is advice, not an owner action: it is not a Needs you row or card, adds nothing to the owner-action count, the "N things to act on" line, the Needs you metric, the sidebar badge or the tab title, and has no badge, pill, alert role or red styling (muted text, existing ink tokens only). It starts nothing: only a producer claims the epic, and only the owner changes the order, on the Roadmap page (§6.1f), which shows the same suggestion above the order.

Radar insights get their own section between 4 and 5 when they exist; nothing renders there until then. **Token use** (§6.1c) is a card after the charts when its source is on, and absent otherwise. No other estimated metric is shown. `/overview/:metric` is a small table (ticket, title, status, epic, plus when completed or the producer) with the same count as the number.

**DKT-19 owner-first count and grouping:** The unchanged `GET /api/needs-you` rows supply both numbers. `needsYouCount` is the full visible count; `ownerNeedsYouCount` excludes problems whose `explanation.who` is `agent` (with an existing-kind fallback for older rows). The sidebar badge, tab title, Needs you metric, Overview h1 action line and Daily brief use the owner number. Overview's h2 and reconciliation ledger use the full number: owner actions + separately grouped reached non-custody agent problems + coordinator-held problems. The three groups are disjoint. Dispatch resources, dispatch custody and missing wake problems stay in coordinator holds even when their `reached_you` field is set; other agent-owned problems with `reached_you` appear once in Problems, outside coordinator holds and the owner badge. For the approved snapshot there were no separately grouped reached non-custody problems, so 83 total = 17 yours (1 question + 1 onboarding + 14 agent-file alerts + 1 retained-resource decision) + 0 separately reached + 66 coordinator holds (62 dispatch resources + 2 parked custody + 2 missing wake routes). The dispatch group has disjoint subgroups 57 unknown + 2 unknown with protected changes + 3 retained with protected changes = 62; summary labels may overlap. The live count may change independently of the snapshot.

Questions and review cards precede problem groups. Agent-file drift has its own owner group; other owner problems follow, then separately grouped reached non-custody agent problems, then collapsed coordinator holds. Each coordinator group and subgroup reports its exact record count. Native disclosure summaries are keyboard focusable; each record opens its existing per-record Problem row with its original actions and confirmation gates. Group headers have no acknowledge, release, stop or delete action. Record summaries keep explicit Unknown, Protected and Retained labels where the existing reason supplies them. When the owner has zero actions but separately reached problems or coordinator holds remain, the badge disappears and Overview says "Nothing for you to decide" while retaining the full ledger and rows. Loading shows an unknown metric until the response arrives; a failed refresh labels the last loaded count and offers Try again. A visible line explains owner and coordinator count changes since the last response; a polite status announces initial and changed owner/full counts. At ≤700 px the metrics form two columns and record actions follow their text.

**The owner's actions** (what Needs you was before decision 43):

3a. **Cards and rows:**
   - **For you now · N:**
     - **packet rows:** box icon; title + ID; "Round n packet · k to verify · about 10 min", plus a red "out of date: code changed after it was written" when stale; *Open packet* (primary);
     - **question rows:** ? icon; "codex asks: “…”". **With the question contract (decision 47):** the whole question, a "Recommended" line naming the option, and *Answer* opens the **answer dialog** (§6.3). **An older question** stays on one truncated line and keeps its inline reply (textarea, *Send answer*, *Cancel*, "codex reads it on its next query");
     - rows have an amber tint, and clicking a row opens the item;
   - **Problems · N:** at most 5 rows, then "N more". Each row has icon, ID link + title, a reason of **up to two lines with the key fact first**, and its action. The server writes the reason as facts joined by " · "; each fact is kept whole, so the line wraps between facts and a fact that doesn't fit is hidden whole rather than cut (the full reason is in `title`). A single long fact (an error message) ends in an ellipsis. **Recovery rows** (orphaned resources, unpushed work, parked, ready to resume) show the worktree's `WorkspaceStateChip` after the title.
     - **GitHub sync needs attention (DKT-346):** an enabled collector that fails or stops reporting appears here as a coordinator Problem, with an *Open Settings* action and no owner-action badge. Its explanation says to restart Docket Sync, or run `gh auth login` on the sync host when authentication failed. It clears after a healthy report.
     - **Merge queue repeatedly failed (DKT-164):** a coordinator Problem names the required CI job and two recent batch and Actions run numbers, with an *Open GitHub* action and no owner-action badge. It clears after a passing batch or when its observation is no longer current.
     - **Cleanup repeatedly failed (DKT-545):** after two failed passes, one coordinator Problem names the item, the expired claim or hold that remains and the action to diagnose it. It has *Inspect* to the item's Activity tab and no owner-action badge. One failed pass is quiet; a successful pass or separate release clears it.

     | Problem | Action |
     |---|---|
     | Stale run ("Lead silent for 47m · the lease expires in 13m · treated as unknown, not finished") | In *Agents are handling* while a producer or coordinator can act; otherwise *Inspect* → item, Activity tab |
     | Failed run | *Inspect* → item, Activity tab |
     | Cleanup repeatedly failed | *Inspect* → item, Activity tab |
     | Cycle | *Fix* → item, Dependencies tab |
     | Ticket link across epics (legacy) | *Fix* → item, Dependencies tab; shown as a problem on both tickets, with the two ways forward |
     | Date risk | *Timeline* → Work, Timeline layout |
     | Canceled blocker | *Fix* → item, Dependencies tab |
     | A blocker that must be verified closed with a deferred check ("RCP-22 needs RCP-12 verified, but 1 check was deferred") | *Open* → the blocked item, Dependencies tab |
     | Orphaned resources ("vite :5173 still running 18m after its run ended · stop it, then mark it released") | *Mark released* (once you've stopped it) · *Open* → Activity |
     | Work left in a worktree ("3 uncommitted files · commits already on main · C:/work/gf-280 · run ended (finished)") | *Keep for later* · *Safe to discard* (each opens a dialog saying what it does and doesn't do; undoable) · *Open* → Activity |
     | Parked for 24 h ("Parked since Nov 14 · waiting on the coordinator · keeps its claim") | *Open* → Activity (Release lead claim is also on the agent bar) |
     | Ready to resume, unattended ("Ready to resume: RCP-11 is done · parked 40m") | *Open* → Activity |
     | Extra backup copy failed | *Open* → Settings |
     | Backup failed or overdue (decision 41: "Last backup failed: …", "The backup due at Nov 21, 3:00 AM hasn't run") | *Open* → Settings |
     | In progress, but nobody is on it (decision 62: "GF-1 is In progress but nobody has worked on it since Nov 20") | *Decide…* (a dialog: *Move it to Ready*, *Move it to Planning*, *Move it to Inbox*, *Cancel it* or *Clear its branches*, each saying what it does; undoable) · *Open* → Activity |
     | No Workflow notes (DKT-60: "DKT has no Workflow notes, so owner-only defaults apply") | *Open Workflow notes* → Agent files |
     | A switch Docket can't read (DKT-60: "Line 4 of DKT's Switches, 'Ready authority: anyone', can't be read; owner-only Ready applies") | *Open Workflow notes* → Agent files |
     | A Transition section that outlived its reconciliation (DKT-60 slice 2; BUILD_SPEC §5.49: "GF's Workflow notes still have the Transition section, but GF-140 is Done") | *Open Workflow notes* → Agent files · *Open the reconciliation* → GF-140 (the ticket the section names) |

     **Decision 41 (B49), updated by DKT-19:** parked-too-long and unpushed-work rows go to the lead or coordinator first, so they sit under "Agents are handling N" until they reach the owner, with why ("No coordinator or lead is on GF-280", "Not handled by an agent for a day"). *Keep for later* leaves the worktree At risk; *Safe to discard* lets it count as Safe to prune and says so before it's confirmed. Both dialogs say "It doesn't commit, push, save or delete anything." On Overview, disclosure groups keep every counted record reachable; the older Problems card's "N more" rule applies where that card is still used. The badge, tab title and h1 action line use `ownerNeedsYouCount` from the same page response; there is no badge at 0.

     **Decision 37 (B42): every row says three things,** compactly so Needs you still fits one screen (a `dl`): after the ID and title, **who acts** as a "You" or "Agent" chip (its full line, "An agent (the lead of GF-228)", in the chip's `title` and for screen readers); **what's wrong** on up to two lines (the old one-line reason in its `title`); and **"Fix:"** on one line (the whole fix in `title`). An agent problem that reached you adds a `--warn` line, "Not fixed by an agent for a day" or "Nobody is working on GF-228". The item's banner shows the three lines in full. The actions sit under the text: the kind's own (table above; every *Open* now lands on the item's problem banner, `?problem=<id>`), then for agent problems *Remind the agent*, *Open the item* and *Not an active branch* (one per reported branch of a radar finding, named "Not an active branch: <branch>"; with two, "Not active: <branch>"), then *Acknowledge* on every problem not already acknowledged, and the "?" to "Problems and what to do".

     | Problem (decision 37) | Who acts | Actions |
     |---|---|---|
     | Out of date with main (a radar finding on one branch) | An agent | *Remind the agent* · *Open the item* · *Not an active branch* · *Acknowledge* |
     | Heading for a merge conflict (two items' branches) | An agent | the same, with *Not active: <branch>* for each reported side |
     | Every other row | You (or you or your coordinator, for recovery) | its own action · *Acknowledge* |

     On Overview these two lines sit in **Health**, each a disclosure button that opens its rows in place: **"Agents are handling N problems"** (agent problems within their grace period, with a "?") and **"You acknowledged N problems"**. Neither counts in the header or the sidebar.

     **Idle tickets (decision 62; BUILD_SPEC §5.45):** a ticket In progress with no open, parked or needs-input run and no activity for 3 days gets one owner problem. *Decide…* opens "What happens to GF-1?", a radio group of the five ways forward with one line each ("Any agent can pick it up again", "It needs shaping again before anyone starts it", "Back to an idea", "Nobody will do it", "It stays In progress, and the radar stops using its old branches"), *Cancel* and a primary button named after the choice; *Cancel it* makes the dialog destructive. The toast has Undo. Acknowledging it doesn't count as activity.
   - **Review moves** (decision 69; BUILD_SPEC §5.48): an agent's proposal to move a human review step to an agent check is a card each, counted as for you, after the proposed resolutions: "Move this review step to an agent check?", the ticket (ID link + title), the step as it reads now, "Replaced by:" and the check, "Why:" and the reason, and who asked and when. Actions: *Approve* (primary; removes the step as you and adds the check as a pending agent check, in one write, toast with Undo) and *Keep as review* (nothing changes; the card leaves). When a project has two or more pending moves, one line above its cards reads "N review moves in <project>" with *Approve all* (one write for every card shown, toast with Undo). A Release's accept item never gets a card: agents can't propose moving it.
   - **Self-readied tickets** (DKT-60 slice 3, FR-306; BUILD_SPEC §5.49): a ticket added to its epic after the epic started and moved to Ready by the same label that created it is a card each, counted as for you, after the review moves, until you acknowledge it: "Added mid-flight and readied by its creator", the ticket (ID link + title, its status chip), its epic, "Created and readied by <label> · <when>", and, once DKT-83 records readiness results, the readiness check that let it through ("Checked by dkt-3-verifier · pass · Nov 29 10:40"). Actions: *Acknowledge* (primary; the card leaves, toast with Undo), *Back to Planning* (while it's Ready; moves it as you; toast with Undo) and *Cancel…* (the usual cancel confirm with an optional reason). It never blocks a claim, so the ticket may already be In progress; the card says so ("codex is working on it").
   - **Recorded decisions** (DKT-340, amending decision 38): ordinary project, epic, item and label records, including relayed owner instructions, are not Needs you cards and add nothing to the badge, Overview or digest owner count. An unconfirmed agent project rule with concrete `Rule change:` and `Effect:` lines still raises its governance action; other specific questions or proposals enter through their existing paths. Project Decisions and item Details keep records visible and actionable. The long-term home for these records remains undecided.
   - **Proposed resolutions** (decision 37): a card each above the top band, beside the shared-changes questions, counted as for you: "claude · orca-w3 proposes how to resolve a problem on GF-228" (the ID links to the banner), the kind ("Proposed: Split the work"), the reason, the plan (Markdown), and *Go a different way* (opens "Which way instead (required)"; *Send: go a different way*), *Acknowledge* and *Approve*. Each has a toast with Undo.
3b. **The lower row** (two cards, each showing the top 3 with *View all N →*):
   - **Deferred, not verified · N:** item + review text + "Test ticket RCP-29 · inbox" or "No follow-up ticket" with *Create test ticket*. *View all* goes to Work with the Deferred review filter. Empty: "Nothing deferred."
   - **Your Planning queue · N:** item + type and epic, with *Move to Ready*. *View all* goes to Work with the In planning filter. Empty: "Nothing in Planning."

**Rows are one or two lines**; truncate with an ellipsis (Problems: whole facts, above) and put the full text in `title`. Reviews that are coming up do **not** appear here (they're the *Human review later* filter on Work).

### 6.1b Daily brief (`/brief`; decision 48)
Answers in about a minute what finished, what's stuck, what needs the owner and what changed in decisions, for one day and the current project or All. Read-only, with no notifications or scheduled sends. Definitions are in BUILD_SPEC §5.29.

- **Header:** *← Overview*, h1 "Daily brief" with its "?", a labelled **Day** date field (latest: today in the configured timezone), *Today*, and a line naming the day and timezone ("Nov 23, in Europe/London, so far."). `?day=` holds the choice, and a value that isn't a real day is ignored.
- **Four cards** (two columns, one at ≤ 1180 px), each with an h2:
  - **What finished · N:** ticket and the time it finished.
  - **What's stuck:** **Blocked · N** first (decision 57: each with why, in plain words, → Work *Blocked*), then **Parked longest · N** (how long, and the next step), **Blockers nobody owns · N** (status, and how many tickets it holds up) and **Held by your decision · N**, which says "These are waiting as you decided. Nothing is wrong." and names the decision. It appears only when a run has one (B58). A quiet last line says how many tickets are queued, "waiting their turn behind work that is moving. Nothing is wrong." (→ Work *Queued*). On a past day the card says it's shown as it is now.
  - **What needs you · N:** the same number as the badge, from the same query, one line per action.
  - **What changed in decisions · N:** the title, what happened and who did it.
- **Every line is a link** to its ticket. A decision wider than one ticket links to the project's Decisions page, and an action with no ticket to where it's handled. Each list shows up to 8 lines, then "and N more". An empty section says so in one line.
- **What it cost** (B63): a fifth card, only when the token use source is on (§6.1c): the four kinds, linked, overhead and not linked, the labelled estimate, and *Used the most*. With the source off there is no section or placeholder.

### 6.1c Token use (decision 48; B63)
Definitions are in BUILD_SPEC §5.34. **With the source off none of this renders**, with no placeholder, and nothing looks broken.

- **Always four kinds, side by side:** *New input*, *Cache reads*, *Cache writes* and *Output*, each with its number and share. There is no single total, because most tokens are usually cheap cache reads.
- **The estimate is always labelled:** "$18.64 API-equivalent estimate." then "Tokens are measured. Dollars are an API-equivalent estimate at list prices from 2026-11-23. A subscription plan may cost less." With no sourced price: "**Cost not available.**" and how many tokens that covers. In a table the cell says *Not available*.
- **Overview** (`data-card="token-use"`), after the charts, for the selected window: the four kinds, "72% linked to tickets", project overhead, not linked to a ticket, and the estimate. With no turns in the window, one line says so.
- **Ticket and epic → Details → Token use** (`data-section="token-use"`): the four kinds, sessions and responses, the estimate, then tables **By model** and **By session** (the latest 12), each with every kind in its own column. An epic adds its tickets up and adds **By ticket**, with links. Each table is a focusable, labelled region that scrolls on its own at 1024 px.
- **Daily brief:** *What it cost* (§6.1b).

### 6.1d Pause project (decision 53; BUILD_SPEC §5.37)

- **Pause project…** is in Overview's header with one project chosen, and on each project's row in Settings. Its dialog asks "Why are you pausing it?" (required, at most 300 characters) and says agents can't start or resume work, and that nothing is lost.
- **The banner** (`data-banner="paused"`) is on Overview, Work and the item page: "<Project> is paused. You paused it on <day>: “<reason>”. Agents can't start or resume work here until you resume it.", with **Resume project** and a Help link. With All projects, Overview and Work show one per paused project. An item page shows its own project's.
- **Paused marker:** the word "Paused" in the project switcher (the menu and the current project) and on the Settings row, and "(paused)" in project `<select>`s. Never colour alone.
- Both actions toast with Undo. Focus moves to the action that replaced the button, or to the page when there's none.
- Parked runs show the existing "Held by your decision" line. A pause adds nothing to the Needs you badge.

### 6.1e Delivery report (`/reports/delivery`; DKT-138)

Overview links to a separate report screen. Choose one project, a UTC **From** day and an exclusive **Before** day, then Show report. The URL carries the selection; a future Before shows the effective end at now. Sections are Tickets, Activity, Token use, Pull requests and CI runs; every section shows its source state and freshness or a named reason it is unavailable. The ticket table links to each item's Activity and shows Ready/Done event sequence numbers, timestamps, duration, open censoring and clock skew. Canceled attempts are counted separately with their Ready and cancellation evidence. Activity shows a disjoint observed/wait/unknown sum, conflict evidence and the interval's source event numbers. Token use shows four kinds, linked/overhead/unlinked counts over collected turns, estimated collector backlog and a bounded source-record table. Off, zero-turn, unfinished or earlier-than-known collection says totals unavailable. Pull requests show merged N and p50/p90, open/censored and closed-unmerged PRs last updated in the window, and a table linking exact PR/head and every ticket attribution. CI shows queue, execution and wall N/p50/p90, failed/terminal denominator, retry/all-attempt denominator, pending, prior outcomes unknown after retry, incomplete terminal job sets, skipped/canceled and missing-source counts. Its table links exact PR/head/run/attempt and shows observation age, source timing, clock skew and named missing states. Empty duration cohorts show no percentile. Tables scroll on narrow screens, remain keyboard reachable, and use text rather than color alone in light and dark themes.

After Tickets, **Estimates and phases** uses the selected project and UTC window, with the estimates route's 26-week cap and no future end. A visible note explains either clamp. By-week and by-project tables show closed-ticket counts; build, review, land, rounds, dequeues, cost per ticket and actual-over-estimate p50/p90; on-estimate and bigger-than-intended shares; and source-aware excluded counts with reasons. The week containing 2026-12-09/10 is labeled baseline. By-epic rows show build hours, planned and mid-flight tickets and their share, estimate versus actual total, cost, on-estimate share and exclusions. The GF-538 row reads the latest `postmortem-draft.md` measures table from GF-538 when its project and dates are in scope, with unknown where that record has no comparable estimate or actual total. Missing or unparseable records have an explicit unknown state. Every row has a keyboard-reachable Show tickets control with its row name that reveals the selected-window tickets with per-phase estimate and actual, rounds, dequeues, lines, cost and size flag. Empty results say no closed tickets; partial and unknown measures name measured and excluded counts and reasons. Each table scrolls in its own labeled region on a narrow screen.

### 6.1f Roadmap (`/roadmap`; DKT-292 S3, DKT-302; BUILD_SPEC §5.65)

One global order of committed epics across every project, the Inbox candidates below it, and the owner's two gestures: reorder a ranked epic and promote a candidate. It is an order, not a timeline: no dates. Only the owner changes it (the owner routes `POST /api/roadmap/reorder` and `/promote`); agents read it and no MCP tool writes it.

- **Nav and title:** primary nav item **Roadmap** between Overview and Work, `Scope / Roadmap` breadcrumb, *Roadmap* in the palette's Go to. No badge.
- **Filter:** the shell scope. A **Project** select on the page sets it (and `?project=` in a link), with a chip saying "One order across every project" or "Showing GF only · positions stay global". A filter narrows both lists but never renumbers: every number is the global position.
- **Page, top to bottom:** heading *Roadmap*, a one-line explanation, a muted help line (`data-roadmap-help`; DKT-323): "Drag a row by its handle, or use its Move menu (Move to top, Move up, Move down or Move to position…). Shortcuts: Alt+Up and Alt+Down move the focused row up or down one place.", **Next to start** (`GF-552 · global position 2 · needs a producer`, the epic linked, or "None. No committed epic needs a producer."; advice in muted text, as on Overview), a paused-project callout per paused project in view ("Gameflow (GF) is paused: agents don't start its work. You can still change its epics' positions."), then **Committed · N** and **Candidates · N** (N counts each list under the filter).
- **A ranked row:** drag handle (`role=img`, named "Drag GF-1 to reorder"), the global position (sr text "Global position"), project key, the epic ID (a link) and title; then its facts in words: workflow phase, step and next actor ("Build · ready · implementer next"; a promoted Inbox epic says "Committed · Planning not started"; an unknown state says "Workflow state unknown" and never guesses), "Waits on: DKT-1 (until done)" with up to three blocker links and "and N more", or "No open epic blockers", a progress bar (decorative) and "2/6 tickets done · 1 in progress · 1 blocked" (or "Progress unknown"), the producer ("No producer yet", "Producer: label", "(epic lead)", "(on a ticket run)"), and a "Paused · project paused" or "Paused · status pinned by you" chip. Then one compact **Move ▾** button (DKT-323, owner review of DKT-292: the three visible order buttons took too much space; drag stays the primary way to reorder). It is named "Move GF-1", has `aria-haspopup="menu"` and `aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"`, and opens a `menu` labelled "Move GF-1" with four `menuitem`s: **Move to top**, **Move up**, **Move down**, **Move to position…**. No other per-row order buttons are shown.
- **Derived waits (DKT-405):** the row includes unresolved ticket links crossing epics beside its direct epic waits. A grouped pair reads "GF-538 (through ticket links: GF-538-1 → GF-215-2)"; each ticket pair is named in words. Direct waits retain "(until done)" and their original count and three-item preview; derived waits have a separate count and three-item preview.
- **Stalled chain (DKT-406, DKT-472, DKT-473):** only an epic at the unblocked end of a chain can show this flag; an epic waiting on another open epic through an uncleared direct or derived edge never does. A current owner step or an open owner question on the epic or one of its tickets also clears it. An affected row says “Stalled: holds up N epics; waiting on [next step], nobody holds or has asked for it.” A paused project's row says “project paused” instead of the missing-holder clause. The flag is a read-only signal, with no order control or badge.
- **A candidate row:** drag handle ("Drag GF-3 into the order"), project key, ID, title, the server's row-size verdict and sentence when available, **Add to roadmap…**. Long titles and sentences wrap in full as on ranked rows, with no extra keyboard stops or hover resize; an older response leaves the sentence empty; adding one leaves it in Inbox.
- **Pointer:** drag a ranked row's handle onto another row: the upper half places it before that row, the lower half after it (a solid drop line marks the side). Drag a candidate onto a row the same way to promote it into that slot, or onto the end slot that appears while dragging ("Drop here to add it at the end of the roadmap": no anchor, it appends; for a ranked row, "after the last row shown"). A drop onto itself sends nothing.
- **Keyboard (the same moves, no pointer needed):** the Move menu is an ARIA menu button: Enter, Space or Down opens it on its first entry (Up: the last); Up and Down (wrapping), Home and End move; Enter or Space chooses; Escape closes it and returns focus to the button; Tab or a click outside closes it. Choosing an entry closes the menu and puts focus back on the row's Move button. **Move up** / **Move down** place the epic before the previous or after the next row *shown*, a global anchor; the first or last row of a page reads its neighbour from the page before or after. **Move to top** places it before the epic at global position 1, whichever project that is (read from the server when the page doesn't show it). **Alt+Up** and **Alt+Down** on the focused row (its Move button, its ID link or the row itself) do Move up and Move down; other modifier combinations and plain arrows do nothing; when the move is unavailable the live region says why and nothing is written. **Move to position…** and **Add to roadmap…** open a dialog listing the whole global order of all projects (100 positions at a time, *Show more positions*): "2 · take GF-1's place · title", the epic's own position disabled, and for a candidate "N · the end of the roadmap". *Move here* / *Add here* send the anchor that puts the epic at that position (after the target when moving later, before it when moving earlier or promoting; none for the end).
- **Every move** sends the `revision` the page read. On success: a polite live announcement and a toast "DKT-1 moved to global position 2." / "GF-3 added to the roadmap at global position 3." with **Undo** (6 s), the list turns to the page that shows the epic, and focus stays on the row: on the control used (the row itself after a drag; its Move button after the menu or the dialog; the same control, Move button, ID link or row, after Alt+Up or Alt+Down). A move to the epic's present position says "DKT-1 is already at global position 1. Nothing changed." with no Undo. Undo restores the order, announces "Undone. DKT-1 is back at global position 1." and refocuses the row on the page that shows it; the position is the one the epic had just before the move, taken from the server's whole order at the revision the move was sent at (a refused move's current order, or the last move's result), however many rows the page or picker has loaded, and never where the dialog first opened. If no order read at that revision is at hand, the page reads the epic's restored position from the server; if even that fails it says "Undone. DKT-1 is back where it was." A focus target that is not on the settled page falls back to its list's heading (Committed or Candidates), never the page body. Undo of a promotion announces "Undone. GF-3 is back in the candidates.", turns the Candidates list to the page it was promoted from and focuses its *Add to roadmap…*; if it is no longer on that page, focus goes to the Candidates heading.
- **Refused moves:** a stale revision (another owner tab moved first) refreshes the order, keeps the row's focus and the dialog's choice, and says "The order changed. Review the current list and try again." (a status callout, and in the dialog); nothing is written twice, there is no Undo, and the retry uses the current revision. Another refusal (a candidate ranked meanwhile) shows the server's sentence plus "The current order is shown." and refreshes.
- **Paging:** each list pages on its own: "21–40 of 108", *Previous* and *Next* named "Previous committed page" / "Next candidates page". A cursor the server refuses as stale is never a silent skip: the list walks back to the same position in the current order and says "The order changed while you were paging. Showing the current order from here." A filter change starts both lists again.
- **Unavailable controls** stay focusable with `aria-disabled` and a text description: the Move menu's entries say "DKT-1 is already at global position 1." (Move to top), "DKT-1 is first in this view. Use Move to position… to place it among other projects." (Move up) or "… is last in this view. …" (Move down), and choosing one does nothing and keeps the menu open; the Move button and pager say "A move is being saved." or "This is the last page." Never colour alone.
- **Empty:** "No committed epics yet." and "No Inbox epics to add."
- **Narrow (≤ 700px):** each ranked row stacks: handle, position and title, then its facts one per line, then the Move button on its own line (its menu opens rightwards from it, inside the window), names unchanged; candidates wrap their title and button under the ID. Down to 375px nothing scrolls sideways.

#### Roadmap headline (DKT-495)

For a ranked row with a server headline, the row-size `EpicHeadline` kit part shows the server's verdict word and sentence inline. It replaces the workflow phrase, direct and derived waits list, and Stalled chip described in the earlier row rules above. The row does not choose a verdict or compose a sentence. An epic waiting only for the owner's answer on another epic therefore shows the server's Waiting verdict. The progress, producer, paused state, rank, controls and candidate rows remain as described above. When an older server omits the headline, the row shows its available former facts without inventing a sentence. At 1440×900 and in narrow layouts, the sentence wraps without sideways overflow; the row is axe clean in light and dark.

### 6.2 Work (`/work`)
- **Stalled chain (DKT-406, DKT-472, DKT-473):** the Board epic tile and Work Map epic node show the same “Stalled: holds up N epics” signal and missing next step in visible words and their accessible descriptions only on an epic at the unblocked end of a chain with no current owner step or open owner question on it or its tickets. An epic waiting on another open epic through an uncleared direct or derived edge has no stalled flag. The tile wraps the full signal below its compact attention line so the words remain visible at board width. The problem belongs to agents handling work, not an owner ask.
- **Header row:** h1 "Work", and on the right a segmented control: Board | List | Map | Timeline.
- **Whole-page scope:** the Epic and Label selects remain above Board, List and Map in a group labelled "Scope for the whole page". Timeline keeps its existing scope chip.
- **Board epics (DKT-403):** Board shows epics, never ticket cards. The computed No epic group appears once per project with open loose tickets. Every epic tile opens its epic page's Map tab; No epic opens its project page. The Board requests `/api/work?level=epics`. `level=tickets` and omitted `level` retain the prior API response.
- **Epic layouts:** Board, List, Map and Timeline request `level=epics`; each shows epics and computed No epic groups, never ticket cards. Omitted `level` and `level=tickets` retain the prior ticket API response.
- **Epic filters:** the Board and List heading says "Epics · N" and its quick chips and Filters menu are grouped as "Filter epics". Active, Startable, Waiting, Queued, Blocked and In progress count epics (including a matching No epic group), and a filter applies to the whole view. Checks narrow the quick filter; removable pills, Clear, URL parameters, remembered choices and old `filter=` links retain their behavior. Map uses the same epic scope and has no Tickets panel.
- **Epic tiles:** each equal-height, three-line compact tile names its epic, progress and roll-up counts. Its tooltip and accessible description list the counts in words (for you, problems, waits, not ready) and the underlying ticket details. The No epic tile carries the same roll-up. Canceled epics do not appear.
- **A label filter** shows a callout: "Filtered by #label. Open the label page for its brief, progress by epic and bulk actions."
- **Loading and refetch:** each epic response loads as one view, keeping the previous view visible while a filter changes. The 30-second refetch reuses cached data when the server returns 304 for an unchanged ETag.
- **Cold Work entry (DKT-526):** a direct, authenticated Board or List navigation starts its exact Work read before the main app initializes. The page and early entry build the query from the same URL, saved filter and project scope rules. The page consumes that full response once only when its request URL matches; changed parameters, navigation away, missing authentication or a failed or late early read use the ordinary request and error/retry path. The early entry releases bootstrap when the Work body finishes, when navigation discards it, or at its three-second deadline; a response already handed to the page is never aborted by that deadline. After the live stream opens, Work makes one ETag revalidation after its first layout to catch writes between the early read and the stream; an unchanged board receives 304 with no second body. Native stream reconnections retain their Last-Event-ID behavior. Bootstrap may finish after the Work layout; its sidebar, Needs you count and title update when their own reads finish. Map, Timeline, `/work/`, unknown Work URL parameters and an onboarding project that cannot be resolved before bootstrap use the ordinary path. The HTML uses a separate same-origin script under the existing CSP; it does not add inline script permission. The script is served with `Cache-Control: no-store` so an Update never reuses an old copy.

#### 6.2.1 Board
- **Columns:** six status columns: Inbox, Planning, Ready, In progress, Review and Done. Each header names its status and epic count under the kit status rule. No epic tiles sit above the columns, one per project.
- **Fit (DKT-459):** each column initially shows up to two compact epic tiles, then *Show all N* (`aria-expanded`) when more exist. At 1440×900, the whole Board panel, including the No epic tile and every column's *Show all* button, ends within the first 900 px on Gameflow-sized data in light and dark themes. Expanding a column keeps every epic reachable. The columns may scroll sideways on narrower screens.
- **Settling (DKT-474):** the Board keeps the previous response visible while a changed filter loads. Its `aria-busy` is true while the Work query fetches or shows placeholder data, then false when the current response settles. This tells assistive technology that the visible tiles and per-column *Show all* controls may change; browser tests wait for false before counting or activating those controls.

#### 6.2.2 List
An epic table from `level=epics`, with one row per matching epic and one No epic row per project when open loose tickets exist. Columns: Epic (ID and title, opening its Map tab), Status, Tickets done/total, Headline, and Producer. The No epic row opens the project No epic page and names its open-ticket count. No ticket rows appear. Empty: "No epics yet."

#### 6.2.2a Epic headlines on Work (DKT-494)

Board tiles and List rows show the server's verdict word and sentence through the shared `EpicHeadline` kit part, in its tile and row sizes. Board keeps the epic title, ID, progress and matched filter count; the headline replaces the attention signals and Stalled line when present. The title stays on one line with an ellipsis and the sentence takes up to two lines. The whole title is in the tile tooltip. The full sentence is available through the tile's title and accessible link text, and through the sentence's title and keyboard focus. The tile's second line shows ID, bar and count only when a headline is present, or "No tickets" without tickets; an older response without a headline keeps its previous status text. List has one Where it stands column in place of Needs attention and Waits on; its row headers preserve the epic name's case, and its Producer column and the No epic group remain. Older responses with no headline leave no headline line on a tile or row. Work does not choose or rewrite verdict words or sentences.

#### 6.2.3 Map
An epic-only `ProgressMap` of the filtered `epics` and server-supplied `epic_links`; ticket cards never appear. Every direct epic link is solid and every derived ticket-link pair is dashed, even when the blocker has cleared. The grouped derived link has its ticket pairs in the Links details below the map. An edge to another project or a filtered-out epic adds an outside node with its project key and "Status outside this view" rather than guessing its state. The No epic group is a node when an edge names it. No implied-link hiding removes an epic link from this view. Choosing an epic node opens that epic's Map tab, which keeps the ticket graph; a No epic node opens its project page. At 1440×900, the map frame and collapsed link details fit the screen; the canvas can pan and zoom for 60 or more epics. Light and dark themes carry the same words and patterns.

A ticket's critical-path link opens its epic's Map tab. A loose ticket's link opens its project's No epic page with `?goal=<ticket>`; ticket chains do not appear on Work Map.

#### 6.2.4 Timeline
- **Week grid:** one row per matching epic, plus one No epic group per project with open loose tickets, from `level=epics`; no ticket rows. The epic ID and truncated title appear at left, then week columns. An epic without plan dates still has a row marked "No planned dates." Its screen-reader description includes actual dates when present. No epic has no entered plan until the owner gives that group dates.
- **Per row:**
  - an entered-plan bar (rounded, `--info-soft` fill), with `title` "Planned Nov 4 → Nov 11 · set by claude";
  - an actual-time line (5px violet) below it;
  - bar text when relevant: "✓ done", "⊘ blocked", "overdue", or "⚠ blocker ends later";
  - text under the bar **only** when there's a blocker: "after DOC-4 ends Nov 10", with the risky one in bold `--bad`;
  - a dashed vertical tick at each blocker's planned end; a red "Now" line.
- **Bottom:** a forecast lane per project (§9.1), a legend (Entered plan, Actual, Forecast, Blocker's planned end, Now) and an undated epic and No epic list.
- **Burn-down card** above the grid (§9.1), collapsed to its one-line summary until opened.
- Archived items are excluded.

#### 6.2.5 Pick next epic (decision 54; BUILD_SPEC §5.38)

**Decision 67:** an epic with a legacy Release ticket names that ticket in its row, how many other tickets it waits for and its open bugs; an epic releasing on itself (DKT-151) has no Release ticket to name. There is no finish-line selection or "No finish line" state. An unready Release keeps an epic in Not ready to start, as any unready child does.

- **Where:** a **Pick next epic** button in Work's header with one project chosen opens `/projects/:key/next-epic`. With All projects there's no button.
- **The limit,** once, under the h1: "Based on dependencies recorded in Docket."
- **One table** (`data-pick-epic`), with a row group per fit: **Good to hand off**, **Already being worked**, **Likely to park**, **Not ready to start** (decision 58: an epic not yet started with Inbox or Planning tickets; never Best next). Columns: Epic, Can finish on its own ("18 of 18"), Can start now (the count and the first three IDs, then "Queued N · Blocked M" when either is above 0; decision 57), Waits on (each epic links to it; "No epic" for loose tickets), Unblocks elsewhere, Not shaped yet, Being worked (who, and lead or producer).
- **Best next:** a text chip on the top available row, with its one-line reason. A likely-to-park row says why in words. Each row links to the epic and to its critical path on the Map.
- **Sorting:** every column heading is a button with `aria-sort`. First press sorts, second reverses, third returns to the best-fit order. Rows stay inside their group.
- **Paused project:** the column reads **Can start once resumed**, with one line saying so. The counts aren't zeroed.
- **Empty states:** no open epic with open tickets says so; no epic that qualifies says so, and nothing is marked Best next.
- **Added mid-flight (decision 62; BUILD_SPEC §5.45):** on an epic In progress or in Review, "+ Added since it started: 3 tickets · 2 untriaged: GF-9 (**untriaged**), GF-10 (Ready), …", each ticket a link, on the epic page header (after the readiness line). The Work epic tile shows only `2 untriaged` when above zero, with the untriaged tickets in its tooltip and accessible description. The map marks each such card "· added mid-flight" (title "Added after the epic started"), on the epic Map tab and Work → Map.
- **Readiness (decision 58; BUILD_SPEC §5.41):** under the epic's name, "◌ Not ready to start: 2 unshaped tickets: GF-3 (Planning), GF-5 (Inbox)", each ticket a link; on an epic already In progress, "· Started with 1 unshaped ticket: …". The epic page header keeps those full lines. The Work epic tile shows `Not ready: 2 unshaped` only before start; its tooltip and accessible description name the tickets.
- **Release (decision 67; BUILD_SPEC §5.47):** under the epic's name, "Release GF-12 · waits for 3 tickets · Waiting on 2 bugs" for a legacy Release ticket, or "Releases on itself · waits for 3 tickets · Waiting on 2 bugs" when the epic has none. With no holders the self-release line ends "no tickets holding it". It never changes the fit or Best next.
- **Indicator:** the epic page header says **✓ No outside dependencies** or **⊘ Waits on 2 epics** (`data-epic-deps`) and links each dependency. The Work epic tile shows only **Waits on 2 epics** when present, with names in its tooltip and accessible description, outside the link name. Only open epics with open tickets show the dependency signal.

### 6.3 Ticket and epic (`/items/:id`)

An open epic with a stalled chain shows the same words above its tabs in the roll-up, even when it has no other roll-up rows. Its producer or the coordinator sees the signal in Handled by others; it adds no owner ask or item problem banner.

When an engine write group is enabled, the owner API pins a manual `PATCH /api/items/:id` status only if it disagrees with computed facts. A definition-permitted move such as standalone Planning to Ready stays unpinned and follows later events. An epic Inbox-to-Planning request is routine and unpinned. Returning an epic to Planning resets its document approval before deciding whether the move needs a pin. `DELETE /api/items/:id/status-pin` clears it and lets the engine reconcile the stored status in the same mutation; for an epic, eligible checked Planning tickets move with it. DKT-263 owns the screen control and the disagreement display.

**Header:**
- **First line:** ID, type badge, "in ◆ Epic" link + epic ID, labels, and an "Imported from Jira" chip when imported.
- **h1:** the title. Editable inline: an *Edit* pencil button appears on hover or focus (see "Inline editing" below).
- **Second line:**
  - status chip and the Queued, Blocked or Held chip;
  - **Needs shaping** (decision 65): an info chip, "Needs shaping: no outcome and shared changes not declared", plus "· you asked a planner" once you did;
  - closed provenance on done items: "Closed after your human review", "Closed · n review deferred, not verified", or "Closed by agent: checks passed, no human review";
  - Priority select (P1–P3);
  - contextual actions:
    - Inbox: *Move to Planning*;
    - Planning: *Move to Ready* (primary) with "Planning is yours. Move it when you're satisfied, or ask an agent to."; when the Ready gate refuses it (decision 65), a `--warn` panel opens under the actions and takes focus: "GF-12 can't move to Ready yet. It needs:" and a list of exactly what's missing ("An outcome", "Acceptance criteria", "Its shared changes declared, or "none" (needed for Ready)"), an optional "Note for the planner", *Ask a planner to shape this* (primary; marks it Needs shaping with your note and toasts "Asked a planner to shape GF-12. It's in the producer's digest as Needs shaping." with Undo), *It changes no shared part* (only when the declaration is missing; declares none) and *Close* (or Esc). Once you've asked, the panel says "You've asked a planner to shape it." instead of offering the button again. With open known gaps it reads *Approve gaps and move to Ready* (decision 58), records your approval as a decision on the ticket, answers Docket's open question about them, and toasts "Approved GF-1's known gaps and moved it to Ready." with Undo;
    - Ready, In progress or Review: *Back to Planning* opens a keyboard-accessible confirmation, with *Keep item* focused. It lists the status change, the active claim and any live planner or verifier runs ending with their run records retained, withdrawal of an open review packet, and fresh Ready acceptance and known-gap approval. It says Undo restores the previous status and packet but leaves ended runs ended, so agents must claim again. On an epic it says the child items keep their statuses and cannot start again until the epic is Ready. *Move to Planning* makes the one-step owner mutation and offers Undo. A Planning epic with no lead offers *Start planning* immediately;
    - Bug regression refusal (DKT-328): the item page shows **Owner override reason** only after its existing Move to Ready action is refused by the Bug gate. The owner enters a reason, then chooses *Override and move to Ready*. Review approval accepts an owner reason for Done. Each override records an explicit event in History.
    - **No-packet Bug Done (DKT-331):** a *Mark Done* action appears only when the server's item-detail eligibility says the owner may close this Bug from In progress or Review without a human-review packet. The confirmation is a focus-trapped dialog titled "Mark RCP-14 Done?" with *Cancel* focused first. It names the status move, the lead run ending if one is present, and that Undo restores the prior status and pin but cannot restart an ended run or erase the owner-override history. When the Bug regression gate lacks evidence, a labelled *Owner override reason* is required before *Mark Done* enables; the existing owner PATCH records the reason. Cancel or Esc changes nothing and returns focus to the trigger. A refused PATCH stays in the dialog and shows the server's reason in an error toast. Success shows an Undo toast; Undo itself can refuse when the close also ended an expired lease or resolved overlaps. DKT-360 permits a reasoned owner Epic Done PATCH for a pending release step; it adds no Epic Done button.
    - Done: *Archive*, or "Archived" chip + *Unarchive*;
    - any open status: *Cancel item…* in a "⋯" overflow menu at the end of the actions row. It opens an inline confirm, "Cancel RCP-31? Optional reason", with *Keep item* (focused) and *Cancel item*. For an open bug in an epic it reads "Reason (required)", with "While it's open, this bug holds GF-1's release. Say why it can ship without the fix; Activity records it.", and *Cancel item* stays disabled until there is a reason (decision 64). Afterwards there's a toast with Undo. For an epic with open children, the confirm instead lists them and offers no Cancel button. For an item an agent leads, the confirm adds: "codex is working on this; its run will be interrupted."
    - any open Exploration, Design, Implementation or Bug: *Split ticket…* in the same menu (decision 48). The dialog asks for the new ticket's title and type; each acceptance criterion, blocker, shared part and step is a labelled select (*Keep here*, *Move*, *Copy*); a radio group says how the tickets relate; and a live preview lists what stays and what goes. It warns when a lead is working on the ticket and when moving criteria will mark an open packet out of date. A toast offers Undo. The header then shows "Split from RCP-12" or "Split into RCP-33" as links.
    - History marks a question an agent retracted with a **Withdrawn** chip and its reason (decision 48).
    - Canceled items show the status chip "Canceled" and a struck-through title, and they leave the board, list and timeline (they're still in search).
- **Finished partly (decision 61; BUILD_SPEC §5.42):** under the status row, when the newest lead exit is partial, a panel (`data-finished-partly-block`): "◐ **Finished partly: 2 items left** · claude · w3 · waiting on its producer", then a numbered list, each item with "Why: … · Needs: …" and the named ticket as a link. Once someone acts on the ticket the list goes and the line ends "· Settled: the items were moved (codex · producer)". The run's own line in Lead and runs is its parked reason or how it ended, never an earlier "doing" line.
- **Epic header:** status chip; "Project · N items · n done"; on a Planning epic, *Move to Ready* with "This epic is still a brief."; the dependency line, then the readiness line (decision 58: "◌ Not ready to start: N unshaped tickets: …" or "· Started with N unshaped tickets: …", each ticket a link with its status; decision 65 adds "· Needs shaping: N" and "(Planning, needs shaping)" on each such ticket). Then the release line (decision 67; BUILD_SPEC §5.47): "⚑ Release GF-12 (Ready) · waits for 3 tickets: GF-20, GF-21, GF-22 · Waiting on 2 bugs: GF-20 (Ready), GF-21 (In progress)" with a legacy Release ticket, or "⚑ This epic releases on itself · waits for 3 tickets: …" without one; both say "· no open bugs" when none are open, and each ticket ID is a link. Then the added-mid-flight line (decision 62: "+ Added since it started: N tickets · M untriaged: …"). **DKT-60 (FR-306, FR-401, FR-405; BUILD_SPEC §5.49):** each ticket in that line also shows its mid-flight reason after its status ("GF-9 (Ready · planning miss)", "GF-10 (In progress · known gap)") or "no reason yet" in `--warn` text ("GF-11 (untriaged · no reason yet)"), the reason's note in its `title` (a default says so first); a self-readied ticket you haven't acknowledged adds "· readied by its creator" with *Acknowledge GF-9* beside it; the line ends "· 1 without a reason, holding the Release" while any has none. On the Map, such a card reads "· added mid-flight · planning miss".
- **Unstarted epic with active work (DKT-122):** beneath the readiness line, the epic header warns "Epic has not started, but N child tickets have active or parked work", linking up to five children and counting the rest. It is a read-only warning; the explicit epic start gate still applies.
- **Epic Planning control (DKT-669):** *Move to Ready* appears only after approval and the independent current verification both pass. The headline and four Planning steps name missing work once. A held Planning child is named separately, with *Clear pin* on its ticket page as the action; an epic's own hold uses *Let Docket set the status* in its menu. Agent instructions say the hold is by the owner. An old client's Ready request receives the same missing-step or held-child words. Clearing a pin can carry eligible checked Planning tickets with the epic; the existing pin chip and control labels stay as they are.
- **Ticket header (decision 67):** on an epic's Release while any other tickets remain open, "⚑ The Release of GF-1: it finishes after 3 tickets: GF-20, GF-21, GF-22 · 2 bugs open. Review and Done wait for them, with no open bugs, unsettled known gaps or partial exits, and its own checklist done." On an open bug in an epic: "⚑ While it's open, this bug holds GF-1's release: fix it, move it to another epic as a follow-up, or cancel it with a reason."

**Inline editing** (spec clarification 2026-11-14). The owner edits the **title, description, outcome and acceptance criteria**. Planned dates, effort and blocker links stay agent-edited in V1.
- **Entry:**
  - title: the pencil next to the h1;
  - outcome and description: *Edit* in the Outcome section header (Details tab);
  - acceptance criteria: *Edit* in the same section, which turns the list into one input per line, with *+ Add criterion* and a remove (×) on each.
- **Editing:**
  - the title is a single-line input;
  - description and outcome are Markdown textareas that auto-grow, with a *Preview* toggle;
  - *Save* is primary and *Cancel* is a ghost button;
  - `Ctrl+Enter` saves and `Esc` cancels (and asks to confirm if anything changed).
- **Save:**
  - sends `expected_version`;
  - on success, a toast "Saved. Agents see it on their next read." with Undo;
  - the Activity tab shows "You edited the outcome".
- **Conflict** (an agent changed the field since you started): the editor stays open with an inline `--warn` callout, "codex changed this at 10:52. Their version is shown above; your text is kept below to copy back." The two texts appear stacked, with *Use mine anyway* (re-sends against the new version) and *Keep theirs*.
- **Limits:** title 200 characters, outcome and description 20,000, each criterion 500. A counter appears once 80% of the limit is used.
- **Accessibility:** the edit button's label is "Edit title" (etc.), and focus moves into the field on open and back to the button on close.

**Agent bar** (B20), directly under the header, on every tab, so the coordination state is never a tab away. A `section` labelled "Lead agent".
For epics, DKT-470 moves this complete panel to the top of Activity. Tickets keep it under the header on every tab. The epic header's *Agents on it* link opens Activity at the panel.
- **Planning claims (DKT-228):** an Epic or standalone ticket may show its lead while still in Planning; its planner and verifier child runs and planning documents belong to that item. The claim does not imply Ready. A child ticket waits for its parent epic's held lead claim, and the existing epic Ready gate still controls its start.
- A Ready child whose parent has no held lead reads "Waiting for epic GF-3 to be claimed" in Ready/Waiting; it is absent from Startable and from Pick next epic's Can start now count.
- **With a lead:** one line: the lead's `RunLine` (`state · client · label`) · "last signal 40s ago" · "step 2/4" (the step it's on, its text in `title`) · the worktree's `WorkspaceStateChip`, then at the right *Release lead claim…* (stale or parked lead on a ticket; any active lead on an Epic, including Planning or Ready) and *Copy resume note* (stale or parked). The producer's lead is visible while the Epic stays Planning or Ready. A first non-Exploration ticket start also moves a Ready Epic to In progress only when the epic's full start gate passes; otherwise the ticket starts while the Epic remains unstarted, with the DKT-122 warning for an active child run. These are the Lead and runs actions (§6.3.2), the same code and dialog.
- **Parked lead:** a second line, "Parked: waiting on the coordinator since 10:57" (or "waiting on RCP-12", "a person", "until …"; a day and time once it's over 24 h), with the park's own reason in `title`, plus a "Ready to resume" chip when it can.
- **Activity lines (DKT-135):** under the first line, the item's two activity lines (§5) with *Details* open in place, the same reading as its Work and map cards.
- **No lead:** nothing, except a quiet dashed bar while the item is In progress (its run failed, or was released) or in Review: the activity lines ("Blocked · run failed", "Current activity unknown · No agent on this", "Waiting on owner review"), or "No agent on this" without them. A Ready item's Queued, Blocked or Held wait stays in its banners. Epics use the same bar so a producer can be handed to another provider mid-epic.
- It updates in place from the live stream without moving focus. A polite live region announces only a change of run state ("claude · orca-w4 is stale on RCP-17."), never the ages ticking.
- Activity → Lead and runs stays: it is the full run history.

**DKT-470 epic Activity and actions:** The epic's agent panel is at the top of Activity, with its current lead's run, quiet time, wait, full workspace and resources, instructions and hand-over controls. When another run exists, the existing `runs` section is called "Other runs" and omits that current lead; without a current lead it remains "Lead and runs". The header keeps Priority and links to the panel. Its "⋯" menu holds Move to Planning in Inbox; Move to Ready or Approve gaps and move to Ready in Planning; Back to Planning in Ready, In progress and Review; Archive or Unarchive in Done; and Cancel item… while open. When the owner pinned the status, the menu also says "You set this status by hand" and offers *Let Docket set the status*. Each action retains its existing endpoint, confirmation, Undo and refusal. The menu uses keyboard arrows and Escape, opens by touch, and returns focus to "⋯" when dismissed. Back to Planning and Cancel close the menu before their existing confirmations open; Keep item, Escape and completion return focus to "⋯". Ticket controls do not change.

**Across its tickets (DKT-401):** An epic page shows this kit card above its tabs when at least one open child ticket has a roll-up row. Group the rows as *For you now*, *Coming up for you*, *Problems agents are handling*, *Held up by other epics*, and *Partial exits*. Each row names and links its ticket, states the signal, and links to that ticket's existing action: Answer, Open packet, Review gap, Open problem, Open blockers, or Open partial exit. A declared owner step with no direct action yet links to its ticket as *View ticket*, while an open review packet links to its review page. Problem rows name the resolver. Empty groups and the entire empty card are absent. The card's rows use the kit's 240 px keyboard-reachable scroll region so the header, roll-up and tab row fit the first 900 px. The ticket header's epic link lands on this section. A project's `/projects/:key/no-epic` page uses the same card for its loose open tickets, with a No epic heading and Work breadcrumb. When a loose ticket's critical-path link opens this page with `?goal=<ticket>`, a kit panel above the roll-up names the next ticket and shows the ordered blocker chain. Clearing the goal hides the panel while keeping the No epic page.

**Epic owner rows and counts (DKT-470, DKT-498):** The new epic header takes current questions, open review packets and open points from its tickets. It shows at most three rows before *Show all*, ordered by how much work each ticket holds up, then by the kind of ask and ticket ID. Each button retains its existing destination. The same declared owner step on several tickets appears once and says how many tickets it covers; steps that are not due yet appear only under *Things for you later*. Separate counts open in place for later steps, problems agents are handling and epics waiting for this one. Zero counts are hidden. Completing an ask removes its row on the next read. This does not change the Needs you list, its order or its badge number. **With several questions on (DKT-659)**, the questions of the epic and its tickets that are needed now are one row for the epic with the words of Needs you, "3 questions for you" or "2 questions left, 1 answered", and *Answer* or *Continue*; that row and the header's *Answer* open the questions window in place, on the first question needed now. What can wait and what is discussed have no row, and a review in discussion has none either.

**One-sentence epic header (DKT-496):** Above every epic tab, show the epic ID, editable title, status, completed-ticket count, Priority and the existing "⋯" menu. The page-size `EpicHeadline` immediately follows with the server's verdict, sentence, optional detail, action, owner rows and count disclosures. The headline is the only status summary in the header: the former dependency, readiness, release, added-work, run and Across its tickets summaries appear in Details, Release, Activity or the headline's rows and disclosures as specified for DKT-470. The header does not repeat those facts. Its action uses the supplied label and destination; *Start planning*, *Resume* and answer actions operate in place. The answer dialog returns focus to its opener or the headline when the action disappears. A lost asking session with live successor candidates on the epic or an open ticket uses the same server choice as Needs you, replaces the sentence with the approved *Who should get your answer?* state and a single *Choose* action for that question's item; choosing refreshes the epic headline in place. Other successor statuses add no header control. A silent unparked run does not hide an epic wait as Being built; a parked run still holds its item. At 1440 × 900 the header, including up to three owner rows, fits above the tabs in light and dark without horizontal overflow, and each state passes axe; with a one-line title, a two-line question, document links and a waiting-epic count it is at most 225 px tall with targets at least 24 px.

**Banners above the tabs** (visible on every tab):
- **Problems** (decision 37; first): a `section` labelled "Problems with GF-228", shown while the item has a problem, until it's resolved. Each problem is a `--warn` banner (a `group` named by its title, focusable): a warning icon (an exclamation, `role="img"`, named "Problem" or "Problem (acknowledged)"), a short title ("Out of date with main", "Heading for a merge conflict", "Lead agent silent", "Dependency cycle", …), the You/Agent chip, the three lines, "Why you see it", "Acknowledged by you 5m ago", any proposed resolution with its choices, and the row's actions (without *Open the item*). Several stack under "n open problems". **Decision 62: acknowledged problems aren't open.** They aren't counted, and fold after the open ones into one quiet line, a disclosure button "You acknowledged N problems ▸" (`aria-expanded`), which opens them in place, each with "Acknowledged by you <when>" and its actions; `?problem=<id>` on an acknowledged one opens it. A problem comes back as open only under decision 37's rules (a material change, or a new proposed resolution), and one whose proposed resolution still waits for the owner stays in view. The Work filter *Has problems* leaves acknowledged ones out too. Open overlap and undeclared-changes questions on the item stack here too, as their Needs you cards with a warning icon. `?problem=<id>` focuses that banner (outlined) and scrolls it into view.
- **Packet ready:** amber banner, "Handoff packet ready (round n). k things to verify, about 10 min. The ticket can't close until you approve.", with *Open packet*.
- **Open question:** the question, then either the recommended option and *Answer* (decision 47), or, on an older question, an answer textarea and *Send answer*. After answering with a lead present: "You answered: “…”. Answer not yet delivered." When the lead has gone and the answer will pass to the next claimant, show "Delivered to the next agent who claims [item]" and *Mark answer moot*. That action requires a plain reason, confirms *Mark moot*, removes the pending banner and keeps the answer and reason in activity. When a no-claim asking session is lost, show its client, label and question time. *Choose successor* opens a dialog listing the item's current lead first, then the epic's current lead if connected through a different session. The first row says *Recommended*. Each row names agent label, client, item, unique run, worktree or dispatch (or clearly missing location), and connection time; unclaimed and unrelated sessions are absent. The owner selects one and confirms it by label and run. A stale selection shows the server's plain reason. The success toast offers *Undo* for 60 seconds; after delivery, Undo explains that the answer was already read. With no safe candidate and no next-claimant route, the banner says the coordinator can arrange one. After an explicit takeover of an asking run's claim, the banner instead names the recorded taker run while it is a live related lead, and otherwise the item's current lead or the next claimant (DKT-550); no owner pick is shown. If a picked successor loses its related lead claim before reading, the answer remains unread and the picker can offer a new lead.
- **One entry (DKT-659; with several questions on):** on an epic, or a ticket of one, whose epic has two or more questions needed now, or one and saved answers the agent hasn't got, the banner (`data-banner="question-entry"`) shows the epic's entry in the words of Needs you: "3 questions for you on RCP-1 Meal planning MVP" (or "2 questions left, 1 answered"), each question, the saved line, *Send these now* and *Answer* or *Continue*, which open the same window on the first question needed now. The open-question banner shows instead for a single question, and still for an answered one. While a newer question fills the banner, an older answer no agent has read still offers *Choose successor*.
- **Question delivery status (DKT-37):** For a typed answered question, show the recorded coordinator and relay state (pending, attempted with attempt count, acknowledged, withdrawn, or none) separately from answer delivery to the asking agent. Show the delivery time only when the typed read records it. Relay acknowledgement never reads as answer delivery or as owner approval. The answer dialog shows the typed uncovered action and non-action boundary and each option's consequence before confirmation.
- **Answer dialog (decision 47):** titled with the plain question. *Background*, *Why this matters*, then *Your choice*: each option as a selectable card with its description and "If you choose this", the recommended one marked with "Why it’s recommended", and a last card, *Something else*, which swaps the optional note for a required free-text answer. *Technical details* stay collapsed. The recommended option starts selected and focused, so *Answer* then *Send answer* (or Enter) picks it in two actions. Arrow keys move between cards, Ctrl+Enter sends from a text box, Esc or *Cancel* closes and returns focus to *Answer*, and what was typed is kept if it is reopened. The header and footer stay visible while the body scrolls, at 1024 px and 1440 × 900 with the longest allowed text. The success toast has *Undo*.
- **Questions window (DKT-651; only with `DOCKET_SEVERAL_QUESTIONS` on, until DKT-663):** *Answer* first reads the open questions of the epic and its tickets. When there are several, one window opens on the question whose *Answer* was pressed. Otherwise the answer dialog above opens, unchanged; it also opens when several questions are switched off or Docket doesn't reply within five seconds. While it reads, the button keeps its focus, ignores a second press and, after 200 ms, says "Opening…".
  - **Frame:** "Questions on RCP-12 Share a shopping list", then "Question 2 of 4 · 1 of 3 needed now answered". The list on the left has *Needed now*, *Can wait* and *Finish → Your answers*, each question with its number or mark and a word: Answered, Skipped, Withdrawn or In discussion. Nothing moves while the window is open; a new question joins at the end of its group. At 1440 × 900 the window fits, and only the list and the question scroll.
  - **A step:** the question; "Needed now" or "Can wait until RCP-19 Print a list"; which ticket asked, and when; the document links; *Background* (three lines, then *Show all*); *Why this matters*; *Your choice*; an optional note; *Technical details*, closed, with the uncovered choice and its boundary. The recommendation of an ordinary question is picked; for a rule and every kind below nothing is, so *Save and next* never grants or approves by itself. The last choice is *None of these*, "Say what you want instead, or just say no."; its text is optional.
  - **Other kinds:** a permission, outcomes, an approval, Docket's own questions and an older question without choices keep the fields of the answer dialog in their step, with *Something else* and without *None of these*.
  - **How far the answer reaches (DKT-653):** beside "Needed now" every step says "Applies to this ticket only", "Applies to this epic only", "Sets a rule for everything in Recipe App" or "Sets a rule for every project"; the answer dialog of one question says it too. A question asked before reaches were recorded says "Reach not recorded" and, on the next line, "The agent asked this before Docket recorded how far an answer reaches. Your answer is kept on RCP-12."
  - **A rule (DKT-653):** its step starts with a violet note: "This sets a rule for everything in Recipe App"; *The rule:* its sentence; *It affects:* "2 epics being planned or built now: RCP-12 Share a shopping list, RCP-30 Meal plans" (Docket lists the epics in Planning, Ready, In progress or Review, in the project or in every project, its own project first) and "Every later ticket in Recipe App"; *It replaces:* while it is still in force, the decision's title in quotes, a rule question still being asked ("…”, a rule that is still being asked"), or "No earlier decision. The rule is new." Then the question and its choices, with nothing picked, so a rule takes two presses: a choice, then *Save and next*. After the choices, "How far should your answer reach?" offers "Everything in Recipe App" (or "Every project"), picked, and *Only this epic*. *Only this epic* replaces the note with "You limited this to this epic. It sets no rule. Other epics keep what they do today." and the line beside "Needed now" with "Applies to this epic only". It is offered only where Docket offers it (`can.only_epic`): a rule on an epic or one of its tickets that can still be answered, never on a permission.
  - **Moving:** *Save and next* saves this answer and opens the next needed question without one; *Skip for now* goes on without saving; *Back* and the list open any question. After the last one comes *Your answers*. The second press of a double click never saves or skips the next question. An answered question shows its answer, and a withdrawn one the agent's reason.
  - **Saving:** each answer is saved by itself, with the version the owner read, and its toast has *Undo*. With no connection the step says "Docket can’t be reached, so this answer isn’t saved" and keeps what was picked and written; any other refusal stands in the same place. After a refusal for an older version the step shows the question as it is now: the choice is cleared and the text stays.
  - **What is typed (DKT-667):** what is picked and typed stays for its own question, in this tab only, through *Back*, *Skip for now*, the list, closing, a reload and a lost connection, until the answer is saved or the question closes. It is never an answer by itself. While an answer is being saved its fields are read only; when the window is closed during a save, *Answer* waits up to five seconds for it. The answer dialog has the same text when it opens for that question. When the page changes the question while the dialog is open, the dialog goes until the new one is read and starts with the new one's own text. When the agent changed the question meanwhile, the text stays and the choice is cleared. For a permission, outcomes, an approval and Docket's own questions the text and the edited limits stay and no option is picked after reopening, so one press never grants or approves.
  - **Narrow (DKT-667):** below 820 pixels the list is a menu, *Go to*, above the question, with the same numbers and words: "2. Who may change a shared list? (Answered)". The window fills the page, nothing scrolls sideways at 375 pixels, and the buttons stay in view. Toasts stand over the title, beside the cross, so none covers a button of the window; one with *Undo* and an error always show, a plain one only while it is the newest.
  - **Keyboard and screen reader:** every step moves the focus to the question, and a live region says "Question 2 of 4". Going through the menu with the arrow keys keeps the focus there. Enter on a choice and Ctrl+Enter in a text box save. Esc closes and returns the focus to *Answer*, or to the page when that button is gone.
  - **Your answers (DKT-652):** the last page. Its heading is "Your answers so far" while questions needed now are left, else "You answered everything that is needed now", then "The agent gets these together with the rest. You can also send them now.", "The agent gets your answers when you press Send, or 2 minutes after your last answer." or, with nothing left to send, "The agent has your answers." Every answer is a row: the question, the answer in the owner's words ("Everyone", "Only the maker. Note: …", "None of these: …"), its reach ("Applies to this epic only", "A rule for everything in Recipe App") and *Change* ("Change: <question>"), which opens that step with the answer in it; the answer is read again first, so a step the agent got meanwhile says so before the change, and after *Change my answer* the window comes back here. So is every other way into an answered step: *Back*, the list, the menu and a window opened on it. When that read fails the owner stays where they are, and the window says "Couldn’t check your answer to “…” with Docket, so it can’t be changed yet. Check your connection and try again." with *Try again*. *Still needed* lists the open questions needed now with *Answer*, each with "Recommended: …", "Sets a rule, so it needs your own answer", "Asks for a permission, so it needs your own answer", "Asks for your approval, so it needs your own answer" or "In discussion". With two to 50 plain questions there that Docket offers it for (`can.recommendation`), *Take the recommendation for 3 of these* saves their recommended answers at once; the toast says "Saved the recommended answers. You can change any of them here." with *Undo*. *Can wait* lists the rest with "Docket asks again when RCP-19 Print a list is next." and *Answer*. The page is an overview, not another approval. The footer has *Back*, *Close* and, while answers wait to be sent, *Send these now* (questions needed now are left) or *Send to the agent*, which sends every saved answer, closes the window and says "Sent. The agent has your answers."; the questions left stay open. Kit parts and tokens only; it fits 1440 × 900 and 375 pixels, and axe passes in both themes.
  - **One question** can be opened alone, also an answered one: the same step without the list, with *Cancel* and *Send answer*.
  - **Let's discuss (DKT-608):** a quiet button in the footer of a step and of the answer dialog, on a question Docket offers it for (`can.discuss`: an agent's question, outcomes or a planning approval that is still open). It opens a field in place (`aria-expanded`), focused: "What do you want to talk about? (optional)", *Start talking* and *Cancel*, and "The question stays open but stops counting in Needs you. The agent asks again or withdraws it." Ctrl+Enter starts; Esc or *Cancel* closes only the field and returns the focus to *Let's discuss*. Starting approves nothing. The toast says "In discussion. The talk is in the epic’s chat." when the epic's lead works in its Docket chat, and otherwise "In discussion. The agent will see your words on the question." (a ticket without an epic, or a lead outside Docket's chat). In Needs you, an *In discussion* row offers *Open the chat* only for an epic's entry; a ticket without an epic has no chat tab to open. The window moves on to the next question and its list says In discussion, and the answer dialog closes. A refusal stays in the field as an alert. Needs you then lists it under *In discussion* (§6.1).
  - **Asked again after a talk (DKT-608):** a question that replaced a discussed one starts with a notice: "Asked again after your talk", "What you agreed on:" and the list the agent gave, then "Your answer here is what counts, not the talk." Kit parts and tokens only; axe passes in both themes.
  - **Changing an answer (DKT-668; also with the switch off):** *Change* on an answer in *Your answers* of a ticket or epic, and on a decision that came from an answer, opens the window on that question; nothing else opens it while a window or the answer dialog is open, and when it can't be read the toast says "That answer can’t be opened now. Reload the page and try again." An answered question the owner can still change says "You already answered this", "Your answer: …" and "Pick something else below to change it."; once the agent has the answer it says "The agent already has this answer", "Your answer: …" and "If you change it, the agent is told and the earlier decision is marked as replaced." The step starts from the saved answer, also the text of *None of these*; the main button reads *Change my answer*, and its toast "Answer changed." or, once the agent had it, "Changed. The agent is told.", with *Undo*. The same answer again is refused: "That is already your answer. Nothing was changed." When an answer was saved elsewhere after the window opened, the step says "An answer was saved elsewhere after you opened this, so yours isn’t saved" and "This is the answer as it is now. To change it, choose again. What you wrote is still here." Outcomes, an approval, a permission and Docket's own questions show why they can't be changed here and what to do instead (move the epic back to Planning; *Withdraw grant* under *Typed grants*; move the ticket on its page), as does an answer on a closed item ("… is closed, so its answers can’t be changed. Leave a note on it instead."). A change typed and not saved stays for that question in this tab, also when the questions are read without it, until it is saved, the question moves on to a newer version, or the tab closes.
- **Proposed action grant (DKT-334, DKT-339):** When the selected option is the question's grant approval option, the same answer dialog shows one plain-language sentence from the current grant: the action, exact target, exact permitted environment, scope, use count, expiry, each red line, and the choices reserved for the owner. It never infers a production boundary from an environment name; it names a prohibition only when the grant has that red line. A one-line explanation and *Edit details* disclosure button (`aria-expanded`) follow. The fields are collapsed by default, including after a draft is restored; the summary uses restored edits. Approving without opening the disclosure sends the proposed grant unchanged. The editable typed fields are project, scope and descendants; exact operation, target and environment; required outcome; red lines; delegated and owner-only choices; use limit, expiry and optional predecessor. Agent proposals are limited to the asked item, one use and at most 30 days. If the owner widens scope, uses or expiry, the warning stays visible even with details closed. An invalid grant opens *Edit details* for correction and keeps the dialog open. Each red-line operation, target and environment has a separate input, preserving literal characters in exact values. *Send answer* confirms the grant and owner answer together, with no separate decision confirmation or Prepare grant step. A refusal or *Something else* shows no grant editor and creates no grant. The grant keeps the answer event as owner provenance, and action-time reservation checks still apply. The editor remains usable at 1024 px and axe-clean in both themes.
- **Grant role (DKT-338):** The answer editor and the separate Prepare grant form offer Agent as their sole role option. An older proposed grant with another role requires the owner to select Agent before approval; the server names the allowed role if the submitted grant is invalid. Confirmed grant history still shows its recorded role.
- **Open tab after update (DKT-337, DKT-361):** If bootstrap reports a different built-web identity or API compatibility version, a persistent error banner says Docket was updated and offers *Reload page*. Owner action controls are disabled until reload. A server-only update changes the displayed running version but shows no banner. Question answers, notes and edited grant fields are kept in this tab's session storage by question ID until an answer succeeds, so a reload preserves the draft. A server refusal for an approval missing its typed grant explicitly says to reload, review the grant fields and retry in an error toast; the answer remains open.
- **Planning approval form (DKT-258):** the same answer dialog shows the outcomes to confirm or links to the exact planning-set versions. A re-approval shows changed lines (at most 4,000 characters) above the choices, followed by links to the full approved and current versions.
  - **Where each outcome applies (DKT-648)** <a id="dkt648"></a>: under *Outcomes to confirm* each outcome is numbered and says where it applies, "Applies to this epic only" or "Applies to RCP-15 only". Below them, apart, *Rules you already agreed to on the way* lists each rule the owner already answered in its own question, with a violet "Rule for everything in Recipe App" (or "Rule for every project") and "You decided this in its own question at 14:06. Confirming the outcomes doesn’t change it." Outcomes in the old form, one text, show as written with "Applies to this epic only". The answer dialog, a step of the questions window and the chat card show the same (`OutcomesToConfirm`, `OutcomeReach`). An outcome whose reach changed since it was asked shows its reach now and, under it, "Changed since you were asked:" with what changed ("You answered its rule question for this epic only, so it applies to this epic now."). *Confirm outcomes* is then shown unavailable, "Not available: These outcomes changed since the agent asked. Request changes so the agent asks again.", without its *Recommended* tag; the dialog picks *Request changes* first, tagged "Suggested because the outcomes changed" (Docket's hint, never "Recommended"), and the note starts with "These outcomes changed since the agent asked." and "Outcome 2: …", in the dialog, the window and the chat card. When the owner had picked *Confirm outcomes* in a kept draft, that pick is dropped and a notice says so: "These outcomes changed since you picked Confirm outcomes"; what they wrote stays, after what changed. A confirmation sent anyway is refused with what changed. While the dialog sends an answer its fields are read only, keep their content and the focus, and can be edited again when the save fails, as in the window. Kit parts and tokens only; axe passes in both themes.
- **Planning question links (DKT-492):** An open question on an epic in Planning shows "Open first: Prototype · Spec · Plan" when those planning documents exist. Docket supplies up to four document links, prototypes first, then `spec.md`, `plan.md` and other planning documents, followed by *All documents* to the Planning tab. An approval question uses the exact versions named in its form; another question uses each document's newest version. The same line appears by the question above the epic tabs, in Needs you and at the top of the answer window. Each document opens its rendered Docket page in a new tab. Questions on tickets and questions without planning documents have no line or empty placeholder. The answer window retains the full question and shows the asker, time, recommendation, any link check and help. Questions without a form open the same window with a text box and send the text through the existing answer action. Needs you keeps its existing entries, order and count.
- **Known gaps question (decision 58):** Docket's "Approve moving GF-1 to Ready with these gaps?" uses the same dialog, with a *Known gaps* numbered list under *Background*; *Approve with these gaps* is recommended, and choosing it moves the ticket to Ready.
- **From review:** "Created from your human review of RCP-12 (…)".
- **Out of scope:** "RCP-21 belongs to Recipe App, outside the project you're viewing.", with *Switch to Recipe App*.

**View tabs** (`ViewTabs`, §4). One column of `Section`s per tab.

| Tab | Ticket | Epic | Label extras |
|---|---|---|---|
| **Details** (default) | Known gaps (decision 58; first, hidden when none): "Known gaps" in Inbox or Planning, "Known gaps to shape" after, summary "n open · needs your approval to move to Ready", "n open · approved by you Nov 24" or "all settled"; a numbered list, each gap with "Settled: …" or "Open"; Outcome (summary "n acceptance criteria"); Decisions (summary "n in scope · n by agents"; hidden when there are none); Documents (summary count); Dates and effort (summary "Nov 4 → Nov 11" or "not set"; DKT-365: an Estimate row, when set, after Effort: "build 0.75 h · review 0.5 h · land 0.25 h", the baseline kept at the first Ready, with "set by <label>, Dec 10" below, or "re-estimated by <label>, Dec 11: review 1 h" naming the changed phases; DKT-367: an Actual row after it, on a ticket once any phase has started, in three lines: "wait 0.5 h · build 0.7 h (on) · review 0.6 h (on, 2 rounds) · land 0.3 h (on, 0 dequeues)", then "release 0.2 h · total 1.8 h (on) · 480 lines · $14.48", then "Parked 0 h · declared waits 0 h" with "· Bigger than intended (over twice the estimate)" when flagged; before Done the open phase reads "(running)" with hours so far and later phases are left out; an unknown phase reads "unknown (reason)", a skipped land "skipped (no merge queue)", a release that fell back to Done carries its reason, rounds and dequeues stay beside their phase whatever its state, with their own reason ("3 rounds counted to merge: queue facts unavailable", "rounds unknown: no push reports or CI attempts"; a count unknown for the phase's own reason isn't repeated), unknown lines or cost read "lines unknown (reason)" and "cost unknown (reason)", before Done too, and an unestimated ticket shows "(not estimated)" once, on the total; BUILD_SPEC §5.70) | Planning (DKT-153; first, below); Brief and documents; Decisions (this epic's own, plus a link "n project decisions"); Shared changes (DKT-239: each ticket-declared part with its ticket links, plus the count and links of undeclared tickets, including Planning); Tickets in this epic (summary "n/N done · Queued n · Blocked n · n for you"; decision 57; with no tickets, "No tickets yet · Status", the same as its card, and the empty text "No tickets yet. Add one with + New item in this epic."), grouped by status. Each row: type icon, ID, title, then the same pieces a Board card uses: the `WaitChip` (Queued, Blocked or Held), a `ForYouChip`, and the lead's `RunLine`. Archived tickets fold into "+ N archived · Show". | — |
| **Checklist** | Work (summary "n/N done · the agent's plan"; *Checklist history* in the header when there are revisions); Agent review ("n/N passed · what the agent verifies itself"); Human review ("n items · packet ready · what you verify yourself"; *Open packet* in the header when ready) | Same three sections, at epic level | Count: work done/total on tickets; total item count on epics; amber dot when a packet is ready |
| **Dependencies** (ticket) | A plain card. h3 "Waits on n · unblocks n"; the 1-hop view (§6.3.3); a cycle callout with a *Remove "A blocks B"* button per cycle link; each legacy cross-epic ticket blocker with links to both tickets and epics and the ways forward (link the epics, or move the tickets into one epic, then remove the ticket link); "Relates to (doesn't block): …"; *See it on the epic map →* | — | Count = links; red dot when in a cycle |
| **Map** (epic) | — | Epic-level review strip (when the epic has human review), then a list of any existing ticket blockers crossing this epic's boundary, naming both tickets and epics and advising "Link the epics, or move the tickets into the same epic", then a `ProgressMap` of its children | Count "done/total" |
| **Release** (epic) | — | Release path and gates, coverage and integrated journeys, owner review and packet, tickets and bugs, then postmortem | — |
| **Activity** | Lead and runs, the full run history (summary "codex · orca-w1 · stale" or "unclaimed"); History (summary "n updates shown" while older pages remain), with the *note for the agent* box at the top and *Load older activity* after 200 entries | Lead and runs, including an immediate producer handoff; History with *note for the agents* and the same older-page control | Amber dot on stale, failed or claim-conflict runs |

**Epic details and release (DKT-488; DKT-470):** The epic Details tab carries the facts formerly in its header. *Status details* appears only when it has facts. Its parts are What it waits for (each epic link and title followed by that epic state reason, or its open-ticket count if no reason is available), Epics waiting for this, Tickets that need finishing, Added since it started (reason, note and Acknowledge for a creator-readied ticket), Unfinished work, Review waiting, Closed, a status disagreement, and Where it came from. Each part is independent so later problem cards can join the section. *Your answers* appears for the newest answered question that has not been withdrawn, even after an agent reads it. With DKT-668 it lists the epic's answers, newest first (up to 20, the question above each), each with *Change* ("Change: <question>") while it can still be changed; a ticket's Details shows the same section, after its outcome, when the ticket has answers. It says what happens next for the newest from that question delivery state; before an agent reads it and while no lead holds the epic, the owner may Withdraw this answer with a reason and Undo. Older answers link to Decisions. Older server responses use the still-open question answer; when neither source has an answer, this section is absent. Ticket Details stays as before.

**Epic problems (DKT-493; DKT-470):** Problem cards, proposed resolutions, overlap and hold decisions, acknowledged problems, and the notice that an epic belongs to a project outside the current view appear once under Details → *Status details*, with their existing actions, confirms and Undo. An epic's `?problem=<id>` link opens Details and focuses its named card, expanding the acknowledged group when needed. With no problems, there is no empty problem part. Ticket problem banners remain above the tabs on every ticket view. The epic section uses the kit's cards and tokens and fits 1440 × 900 without sideways overflow in light and dark.

The epic Release tab has *Tickets and bugs*: open tickets and open bugs as links, separate from the gates. Mid-flight facts live in Status details. A legacy Release ticket remains linked at the top. Empty Status details, Your answers and Tickets and bugs sections are absent. At 1440 x 900, Details and Release fit without horizontal overflow and pass axe in both themes.

**Activity history (DKT-192):** A new receipt-only note is one concise attributed line linked to its retained check, run, artifact or GitHub detail. The optional receipt target is projected from event data; an older note without it keeps its existing rendering. A narrative note over 240 characters shows a bounded preview and an accessible *Show full note* expand control containing the complete stored text. Imported Jira notes retain their structured headings when expanded. A blank historical note says `(Empty note)`; no rows says `No activity yet.` Repeated exact receipts are absent because the write path returned the original pointer, not because Activity hid rows. The link and text do not imply check, merge, CI or owner approval.

*+ New item in this epic* sits at the right of an epic's tab row.

**Type-specific ticket details (DKT-114 FR-001):** after Outcome, Exploration shows explicitly named findings or recommendation documents and the visible closing reason, labelled by source; when neither is visible it says so. Design shows its documents for review, human-review decision requests and the latest owner question with its answer or waiting state, with an empty state for each missing record. Release shows checklist work or checks explicitly named as integrated journeys and checks or documents explicitly named for coverage; it shows the recorded state and evidence, never an inferred pass. Missing journeys or coverage have separate empty states. These projections reuse existing item records. The epic postmortem remains the separate DKT-89 section.

**Planning** (DKT-153, DKT-188; BUILD_SPEC §5.52; `routes/items/EpicPlanning.tsx`): the first section of an epic's Details tab (not on a canceled epic), read from `epic_planning`. Summary: "Not planned yet", "Requested · waiting for a producer", or "dkt-151-producer planning · 2 of 4 planning steps complete" ("In planning · …" without a lead). The epic checklist remains a separate tab for work steps.
- **Unplanned** (Inbox or Planning, no lead, no request, no planning documents): "**This epic hasn't been planned yet.**", a *Note for the producer (optional)* text area (500 characters) and *Start planning* (primary). It sends `POST /api/items/:id/planning-request`; an Inbox epic moves to Planning; the toast "Planning requested for GF-3. A producer picks it up." has Undo. With planning documents or a picked-up request but nobody leading now, the same control reads "**Nobody is planning this epic now.**". Docket only records the request; it starts no agent.
- **Requested:** "**Planning requested** by you 5m ago. Waiting for a producer.", "Your note: …" when there is one, and *Withdraw* (`DELETE`, toast with Undo). No *Start planning* while it waits.
- **Picked up and planning:** "Your planning request was picked up by **gf-3-producer** 2m ago." and "gf-3-producer leads this epic's planning." A concise Planning substatus names the current stage, next owner and exact next action; it says "awaiting owner Ready" only when all four steps pass (DKT-246). **Planning documents** shows planning documents with version and author. **Planning steps** always shows exactly Clarified spec, Technical plan, Ticket breakdown and Verification, each with Done, Current, To do or Blocked, its computed evidence or incomplete reason and the active planner or verifier label when available. Ticket breakdown stays incomplete while any ticket lacks a shared-changes declaration, and its evidence lists those IDs as `undeclared: GF-4, GF-5` (DKT-238). The four steps appear even before any document exists. Delivery and release checklist steps appear only on Checklist. The Planning section has no separate readiness paragraph or ticket count; those facts are evidence on the four steps.
- **Ready after the current check (DKT-669):** once all four current steps read Done, Docket moves the epic to Ready and eligible checked Planning tickets out of Planning together; a ticket with an already open Build PR may compute In progress. The owner's manual Move to Ready is offered only at that same point, and any deliberate Planning hold stays held until released. A changed document or ticket removes the action until verification passes again. An open ordinary question holds the planning steps while the epic is in Inbox or Planning, but does not stale verification; once the epic is past Planning, it does not undo a completed step. An outcomes or planning approval form holds the steps at any status. An open Ready-with-gaps question removes the action until answered without staling verification; withdrawing a planning form or Ready-with-gaps question requires a fresh pass. The card links to the epic.
- Words carry every state; nothing relies on colour. The Work board card shows no planning line (DKT-135 owns card activity; known gap on DKT-153).

**Release** (DKT-166; DKT-151 FR-011–FR-013; `routes/items/EpicReleaseTab.tsx`): an epic-only tab. It names the legacy Release ticket as a link when there is one, including on a closed epic where `epic_release` is absent but `release.id` remains; otherwise it says "This epic releases on itself" while open. Each `epic_release` gate shows Passed or Holding, with the holding ticket links or checklist lines. Coverage and integrated-journey checks show their recorded state and evidence, with a link to the checklist. For a legacy Release, these checks and review state come from that ticket. Open tickets and bugs are linked separately from the gates. Owner review lists each declared item with its state; an open packet shows its round, count, verify target and *Open packet*. The latest decided packet stays visible with its round, outcome, owner decision time and a link to that round, including while a newer packet is open. The postmortem is last. On a closed epic, the tab keeps a written postmortem and says the release is Done; no gate state is inferred when `epic_release` is absent. The tab has states, gates, items and actions, with no explanatory subtitle.

**Postmortem** (DKT-60 slice 4, FR-403–FR-405; BUILD_SPEC §5.49; `routes/items/EpicPostmortem.tsx`): a section at the end of an epic's Release tab, once the epic has started (and on a closed epic that has one). Summary: "Not written yet" (with "· holding the Release" once the Release is in progress), "3 lessons · 2 planning misses answered", or "Nothing to report" (set and empty).
- **Mid-flight:** one line of counts by reason, from the record ("Mid-flight: 2 planning miss · 1 known gap · 1 external"); the tickets with their reasons are on the epic's mid-flight line in the header. Filtering the list by a count, and correcting a reason from a select on the row, are a follow-up (DKT-89 known gap); until then you correct a reason through `PATCH /api/items/:id`.
- **Signals:** coverage gaps ("1 coverage-gap bug"), refused claims by kind, partial exits, readiness re-runs, parked hours and packets sent back, as one compact line of counts (links to Activity filtered to each are a follow-up).
- **Lessons** (up to 5), each a row: the text, the `cause_step` as a chip ("plan", "breakdown"), up to 3 tags, the evidence as ticket links, and the route: "Kept as a note", or "Proposed to GF: Workflow notes" with the proposal's state chip (*Pending*, *Approved*, *Declined*) linking to Agent files' proposals, or the amendment ticket. A lesson whose evidence names an earlier epic's lesson shows "Recurring · also in GF-1" (linked).
- **Planning-miss answers:** each `planning_miss` ticket with its note and "Covered by lesson 2" (a lesson naming it in its evidence, or the answer's lesson) or its one-sentence reason; one with neither reads "Not answered yet" in `--warn` text.
- The producer writes it through `update_item` and may change it until the epic closes; after that only you can. Editing lessons and answers inline on this page (as a ticket's own fields, toast with Undo) is a follow-up (DKT-89 known gap); until then the owner edits through `PATCH /api/items/:id` `postmortem`, undoable. Empty before it's set: "The producer writes this during the Release run. The Release waits for it."

**Tab memory and entry points:**
- An item opens on Details, or on the tab you last used for it.
- *Inspect* opens Activity; *Fix* opens Dependencies; *See it on the epic map* opens the epic's Map.
- Arrow keys move between tabs (ARIA tabs pattern).

#### 6.3.1 Checklist rows
- **Work step:**
  - layout: state icon (done ✓ green, current violet ring, todo dashed, blocked red) · text (bold) · who and when, right-aligned;
  - a revised step shows the old text struck through, plus "Changed: <reason>" in `--warn`;
  - "Added from your review, round n" with a person icon;
  - "Stopped here: see the failed run" on blocked steps;
  - subagent contributions are nested underneath, each with provenance badge, name, source and outcome;
  - owner-added steps show "added by you" and *Remove* (while not done).
- **Agent check:** state icon · text and evidence · provenance badge, or "not run yet". Owner-added checks: "added by you", and *Remove* while still todo.
- **Human review item:**
  - person icon · text · "added by claude" or "added by you" · state chip;
  - *Edit* and *Remove* while declared;
  - while in a packet: a lock and "In the current packet" in place of the actions;
  - edit mode is an inline textarea with *Save* and *Cancel*;
  - the last decision note shows underneath with its provenance badge.
- **Add rows:** one input with an *Add* button at the end of each section. Enter adds. Placeholders:
  - Work: "Add a step for the agent, e.g. Handle an empty week plan"
  - Agent review: "Add something the agent should verify, e.g. Run the full test suite on a clean checkout"
  - Human review: "Add something you'll verify, e.g. Try it on your phone"
  - On epics, the Work and Human review examples become "Update the release notes" and "Walk through the whole feature before the PR merges".
- **Notes under Human review:**
  - "The agent writes a handoff packet when the work is built. This ticket can't close until every item is decided." (open, no packet);
  - "No human review declared. When its checks pass, the agent can close this without you." (none);
  - "None on this ticket. It is reviewed with its epic: ◆ …" (a child of an epic-level review);
  - "New items aren't in the current packet; the agent includes them next round." (packet open).

#### 6.3.1a Step dialog (decision 33)
- **Opening it:** clicking a step's title, or its details icon (shown when the step has details, with an accessible name of "Details for <step>"), opens a dialog. There's no inline expansion. The row also shows the step's source, muted, after the icon (B34). A link with `?step=<id>` (B35; the palette's sub-task key hits) opens that step's dialog, and the parameter then leaves the URL; moving and closing are local, as before.
- **Contents:**
  - the title, status chip and source (a Jira key linking to the Jira issue when the project has a Jira site);
  - the rendered details (Markdown, sanitized);
  - the history (wording changes with reasons, state changes by whom and when);
  - subagent notes with their provenance.
- **Editing:** *Edit details* opens the inline editor in the dialog, with `expected_version`, the conflict callout, *Ctrl+Enter* to save and Esc to cancel.
- **Moving around:** *Previous* and *Next* step buttons, with "Step 2 of 5" (and ← → when focus isn't in a field or the editor; both are off while editing). Esc closes, and focus returns to the row of the step last shown. Esc inside the editor cancels the edit, not the dialog.
- **Data** (B34): `GET /api/items/:id/work/:stepId` gives the step, its history (the same as `get_step`'s) and the project's Jira site; the dialog opens on the row's data and fills the history when it arrives.
- **Size:** it's sized for long text (up to 960 px wide and 85 vh tall, with the body scrolling), and works at 1024 px.

#### 6.3.2 Lead and runs
**Worker panel (DKT-278, DKT-453).** On the Details tab of a ticket that has a Docket worker this week or waits to start, above Outcome, a kit card labelled "Worker" reads the same `GET /api/workers` answer as Agents → Workers and says each state in its words ([DKT-452](decisions/DKT-452.md)). Each worker (one per role, its newest) has one line: state, "Implementer on This PC with Codex (gpt-5.5)" (a parked worker: "no process while parked"), who started it and when ("started 01:52 by Docket", "started 01:52 by you", "asked for by its producer at 01:52"; Docket's restart is Docket's, the owner's Start the owner's), elapsed time and cost ("tokens not reported", never 0), with the runner's raw text behind Details and its last sign of life under it. A restart says "Starting again (1 of 2): …", a lost worker what was observed, a stopped one "Stopped by the owner". A ticket that waits says "Waiting to start: " and its one reason. With the runner off: "Workers need the Docket runner on this PC", linked to its start step. The messages between worker, producer and owner stand oldest first ("You → worker", "Producer → worker", "Worker → producer"; Docket's own notes aren't messages), with their time; the newest to the worker and the owner's undelivered one say "queued: delivered after its current step", "delivered" or "not delivered". A box "Message the worker" (Enter sends, Shift+Enter a new line) sends the owner's next prompt where Agents offers Message. Stop, and Start with its over-cap confirm, are Agents → Workers' own (DKT-687, DKT-738), with the same rules. The panel adds no ticket chat.

**Epic Workers line (DKT-278, DKT-453).** On the epic's Activity tab, under its agent panel and never in the header (DKT-470), a "Workers" group says the epic's workers in DKT-452's words ("2 workers: 1 working · 1 parked", "· new starts held", "· 1 waiting to start", tickets waiting counted with workers starting again, so the parts add up to the head), "Worker cost this week ~$31.20" with *Open Workers* (Agents → Workers), and the checkbox "Hold new starts for this epic" ("Running workers finish; nothing new starts here."). Hold prevents new starts and wakes there while existing workers continue. It shows for an epic of a project that Docket starts workers for, or one with Docket workers this week.

- **Wait card (decision 45):** under a parked lead's line: "Waiting for GF-381 (planning, clears when done)", "Waited since 20:48" (when this run first parked on it, with the ISO time in `title`), "Next: orca · GF-381: shape it or assign it", the exact sentence on how the same run resumes, a warning chip per raised flag, and, when a blocker was linked after the claim, "GF-381 was added after work started: confirm it holds the whole story. If only part is held, split that part out and let the rest proceed." On a blocker: "Unblocks GF-243, waiting since 20:48". Advisory: it has no controls and holds nothing.
- **B86:** the card says that every listed item must clear, while a date is a separate way to become ready. A coordinator wait names the external event, next actor and deadline when recorded, and says Docket cannot wake the session. Needs you and the digest show a single actionable row for a missing, cyclic or overdue wake; a reported failed/exited Orca dispatch or unavailable supervisor with a parked Docket claim uses a distinct custody row. Both are advisory: the UI never offers an automatic restart, release, host action or project unfreeze.
- **Coordinator's park (decision 44):** the status line reads "Parked by X until Nov 22 14:20" in place of "Status updated by X", with the deadline's ISO time in `title`. After it runs out: "Park by X ran out at 14:20. It has a short lease to call back." until the run speaks or its lease ends.
- **Status line (decision 42):** under the agent bar, "Producer X", "Status updated by Y" and "Activity since parked: 2 commits, RCP-25 cleared", or "Commits while silent… Its session may not have Docket." A story between workers reads "Between workers: X holds this until 14:32" instead of "No agent on this". Board cards show "Producer X" or "Between workers · X".
- **Run rows:** the run's `RunLine` (`state · reason · agent`, the agent in bold, the last-signal age), a "lead" chip, "started 30m ago", and "what" (current step or last report).
- *Release lead claim…* and *Copy resume note* are shared with the agent bar (§6.3): one implementation, one dialog.
- **Where the work lives** (owner decision 26), one compact block under each run row:
  - `branch · worktree path` (path truncated in the middle, full path in `title`, *Copy*);
  - `last commit 4be1c09 · pushed ✓`, or `2 commits not pushed !` in `--warn`, plus `uncommitted changes` when `dirty`;
  - the orchestrator's IDs, muted (`orca · ctx_6f2d…`);
  - the brief as a link that opens the document viewer;
  - a resource list (`dev server :5173 · running` / `released 03:20`), with *Mark released* on unreleased ones once the run has ended;
  - **parked runs** show "Parked · waiting on RCP-12 · since 10:40 · reason …" and, when resumable, a "Ready to resume" chip.
- ***Copy resume note*** (on interrupted, stale and parked runs) copies a plain-text block for a coordinator:
  ```text
  Resume RCP-15: worktree <path> on <branch> @ <pushed_sha>
  (<n> unpushed commits / uncommitted changes, or "clean"),
  brief <document link>, checklist <done>/<total>, claim_lead first
  ```
- **Claim conflict:** a warning callout, "claude · orca-w2 tried to claim lead at 10:58. Rejected: codex · orca-w1 still holds the lease."
- **Error output:** in monospace on `--bad-soft`.
- **Stale lead:**
  - *Release lead claim…* opens a destructive dialog titled "Release lead claim on RCP-15?". Body: "codex · orca-w1 has been silent for 47 minutes. Releasing will:", then the bullets "mark run r-58 as **interrupted**, not finished", "keep its checklist, log and partial work on the ticket", and "update RCP-15 from its remaining work". Footnote: "If codex comes back, it gets a conflict response with the current state." Buttons: *Cancel* (focused) and *Release claim*. The success toast names the stored status returned by the release.
  - Under the button: "Or wait: the lease expires on its own at 11:13."
- **Epic producer handoff:** *Release lead claim…* is available on the Epic's agent bar and Activity → Lead and runs even when its lead is live, including while the Epic is Planning or Ready. The destructive dialog says the current run becomes interrupted, its work stays, and the Epic keeps its current status so another producer can claim it immediately. The action has no Undo; the previous run cannot resume. It does not start the Epic or rerun its start gate.
- **Failed run:** *Return to Ready*, with "This service never launches agents. A connected agent picks it up next."

#### 6.3.3 1-hop dependency view
A vertical stack:
1. "Waits on" plus a node per blocker (marked "other epic" or with the project when outside);
2. ↓;
3. the current node (highlighted);
4. ↓;
5. "Then unblocks" plus a node per dependent.

Nodes are the map cards from §6.3.4. A done blocker that still blocks shows "done · waiting for merge" or "done · waiting for your verification", with the link's rule in `title` ("This link needs RCP-12's PR merged (reported by the agent)"). Empty: "No blocking links."
Each linked card shows "Why: <reason>" or "Why: no reason given" for an older link. The relates list shows each link's reason and says it does not block. A question or History note that claims another ticket blocks work shows a Link check beside it: direct blocks direction and reason, relates with its reason and "doesn't block", or "no blocks link exists".

Every dependency stays listed (decision 60). A link the epic's map hides as implied gets a quiet line under its node, "Also implied through GF-2" (or "GF-2 → GF-5" for a longer chain), worked out from the epic's map data with the map's own code, so it matches the picture. There's no note without an epic, or when this browser shows implied links.

#### 6.3.3a Workflow state surfaces (DKT-263)

**Pending release step (DKT-350).** When `workflow_state.pending_steps` is nonempty, the item Checklist shows each `Waiting for: <label>` line and its `satisfied_by` text after Agent review. Its summary says how many release steps remain, so a 4/4 agent-check count does not read as a complete release. The Work workflow status line shows the same requirement on Board cards and List rows; the Epics row shortens it to a `Waiting for: <label>` attention signal and puts `satisfied_by` in the tooltip and accessible description. Overview inherits the full line where it already shows `WorkflowLine`. The UI reads this structured result and does not parse `next_action` or reconstruct release facts. The line clears when the engine emits no pending steps. At 1440×900, Work fits; item and Work pass axe in both themes.

**Built, waiting (DKT-383; revised by DKT-637).** A release-phase Epic with a genuine pending review step reads Built on its Work tile and page header. An owner-actor step or matching `workflow_state.owner_step` says "Waiting for you" only for a current owner judgment. The line names an agent step, its actor and whether a lead is assigned. Production smoke and Update are not pending review steps. Historical declarations remain in the Checklist history without holding the epic. The UI does not infer owner acceptance from prose.

The server supplies `workflow_state` on item detail, the first 60 filtered Work rows (the initial rendered set), Needs you owner actions and handled rows, and map items within that Work cap. Remaining Work rows retain their ordinary card data and open the item page for the full workflow state; Work never evaluates an unbounded set of workflow states on one read. The UI displays its `substatus`, `next_owner`, `next_action`, and flags as received; it does not infer workflow rules from status, runs, questions, or documents. Work Board cards and List rows with a projected state use a compact substatus and `next: <owner> · <action>` line. Needs you routes planning work by `next_owner`: owner work appears in Needs you, other work in Handled by others. On an owner-action row, the action from the Needs you API is shown as `next: you · <owner action>`; the item's substatus remains visible but its next actor does not replace the owner's wait. A planning-set approval links to the epic's Planning tab. Maps expose the substatus and next actor on card hover when supplied.

The item header places the substatus before `next: <owner> · <action>`. Blocking facts in action copy use plain-language labels, never internal fact identifiers. It displays owner waits, problems, pinned, and disagrees flags as text chips. The pinned chip offers **Clear pin** to the owner through `DELETE /api/items/:id/status-pin`. The epic opens on Map by default and has a Planning tab with the Clarify, Explore/prototype, Spec+plan loop, the planning steps, pinned document version IDs, and **Approve set** through the existing owner question answer route. The approval button is available only when that question and option exist. Once the server's workflow state marks planning historical, the tab shows the request and lead provenance, recorded documents, the four steps completed at Ready, and approved pinned versions without a current step or approval control. Verification names the passing verifier run, a formatted UTC time and the number of checked ticket versions; a disclosure lists each ticket and version. Later Build changes never turn a recorded step Blocked. Grandfathered and other legacy epics say they were planned before the workflow model. An owner move back to Planning reopens the active Planning tab and Start planning action.

Planning-set links in the approval form, changed-line full versions and the Planning tab's pinned list open the exact version on the formatted document route in a new tab. The original approval and its draft stay mounted; closing the document tab returns to its link. The route reads the stored version name and MIME by ID before choosing a preview. `?name=` is optional and cannot override the stored type; an unknown ID shows a document-not-found message. The route reuses the Document viewer's Markdown preview and Download action. HTML prototypes are fetched as text and rendered as pages through `iframe srcdoc` with exactly `sandbox="allow-scripts"`: scripts work in an opaque origin, while same-origin access, forms, popups and top navigation remain blocked. A restrictive frame CSP blocks ordinary fetch/XHR and embedded resources, and the hosting page CSP permits only `blob:` frame destinations. PDF previews use an unsandboxed blob frame with the MIME forced to `application/pdf` so the native viewer works without executing active non-PDF bytes. Its content and controls fit a 1440×900 window and pass axe in both themes.

Workflow substatuses are words, not additional status colours. Queued and In progress keep the shared hatch rule; status edges remain solid. Needs you rows stay compact at 1440×900, and all changed surfaces must pass the axe check in light and dark themes.

#### 6.3.4 Progress map

Each drawn blocking arrow exposes its link reason on hover; older links say "no reason given". Relates links remain in the ticket's Dependencies list, not the blocking map.

**Decision 67:** an epic's legacy Release ticket sits alone in the last column, after the Bugs column, outside dependencies and waves; an epic releasing on itself (DKT-151) has no Release column. Its card says Release and the remaining ticket and bug counts; automatic dependencies create no arrows. Exploration, Design, Implementation, Bug and Release use distinct type icons; an intermediate Implementation rollout says Rollout in words. Work → Map and label maps keep their ordinary layouts.
Used on the epic Map tab, label pages and Work → Map.

- **Header:**
  - "n / N done" (big n); canceled tickets may remain visible for context but are excluded from N and from the epic Map tab's progress count;
  - a bar split by status in order: done, review, progress, ready, queued, blocked, planning, inbox, in the §5 status colours (decision 57: Ready behind an open blocker is its own **queued** or red **blocked** segment, so the bar adds up to the total);
  - status counts with swatches, including "n queued" and "n blocked" (only that one in red);
  - "n ready to start · working on wave x of y".
- **Columns are waves:**
  - "Wave 1 / nothing blocks these";
  - "Wave n / after wave n−1";
  - before them, a dashed "Outside this epic / blocks work here" column (or "Outside this view" / "Without this label");
  - cycle members get a "Cycle" column;
  - **Bugs (decision 64; BUILD_SPEC §5.43), on the epic Map tab:** a "Bugs / n bugs open" column ("none open" when all are closed) comes first, left of everything. It stacks the epic's bugs that have no drawn link, with their status and no arrows, instead of putting them in Wave 1 as starting work. A bug in the chain (a ticket waits on it, or it waits on one) stays in its wave with a small "bug" marker by its ID. Work → Map and label pages draw bugs as ordinary cards;
  - wave index = the longest `blocks` path from a root within the scope set;
  - cards within a wave are ordered to reduce crossings (a deterministic barycenter pass) and sit on rows shared across the map, so the map doesn't jump between renders.
- **Card** (200px wide):
  - type icon · ID (+ "other epic ↗" or project) · title (2 lines) · "Status · run state" or "· after RCP-12" on Planning items, and "· needs shaping" on a ticket waiting for a planner, with what it lacks as its `title` (decision 65); "· added mid-flight" on a ticket that joined its epic after the epic started (decision 62);
  - left edge in the status colour;
  - done = green fill with ✓;
  - Blocked Ready = red border and "blocked"; Queued Ready = a dashed `--st-ready` outline (the left edge keeps the status colour) and "queued", each with the plain sentence as its `title`;
  - human review person icon at the top right (§5);
  - the epic's Release (decision 67) sits alone in the last column and says "Release" under its status; while bugs in the epic are open it also says "Waiting on 2 bugs". No arrow runs to it from the Bugs column; Hide implied links works on the arrows that remain;
  - each card is a focusable button that opens the item.
- **Spacing:** columns 200px with gutters of at least 76px; at least 16px between rows; both grow with the number of arrow lanes they carry; the canvas padding is 18px 22px; maximum height 540px; dotted background.
- **Arrows:**
  - rounded orthogonal SVG paths from the right edge of a blocker to the left edge of the blocked item, with arrowheads;
  - **an arrow never crosses a card** other than its two ends, at any zoom: it runs only through the vertical gutters between waves and the horizontal channels between rows (B47);
  - parallel arrows get their own lanes, and several arrows on one card spread across its edge;
  - solid `--ink-3` = still blocks; dashed `--ok` = cleared (blocker done);
  - redraw on resize (80 ms debounce) and on zoom;
  - hover or focus on a card highlights its links, paints them on top and dims the rest.
- **Pan and zoom:**
  - drag the background with a mouse (grab cursor), scroll with the wheel, a trackpad or touch (the browser's own scrolling, which a touch never also drags), or use arrow keys while the canvas is focused;
  - edge fades plus clickable *More →*, *← More*, *More ↓* pills when content overflows;
  - "Drag to pan" hint text only when overflowing;
  - zoom controls − / percentage / + / **Fit width**: steps 50, 67, 80, 100, 125%, default 100%.
- **Fit width (decision 63):** the button reads **Fit width**, is a toggle (`aria-pressed`) and its tooltip says "Fit every wave to the width. Scroll down for the rest.":
  - it scales the map so every column (the outside column, the waves and Cycle) fits the canvas's width, whatever the height, and scrolls the canvas back to the top left. The map then scrolls down for the tickets below, within the canvas's 540px;
  - never above 100%, so a narrow map keeps its normal size; never below 50%, the smallest zoom step, where a card still reads. A map too wide even at 50% stays at 50% and scrolls both ways;
  - it follows the canvas's width while on (a resize refits it, without moving the scroll), and the canvas keeps room for its vertical scrollbar so the scrollbar appearing can't change the fit;
  - pressing it again goes back to 100%; − and + leave it at the next step from the fitted zoom;
  - on every map with the zoom controls: the epic Map tab, label pages and Work → Map.
- **Hide implied links (decision 60)**, beside the zoom controls on any map with arrows:
  - a switch labelled **Hide implied links**, on by default and remembered in this browser (§2). Its tooltip and accessible description: "Hides an arrow when a chain of other arrows already connects the same two tickets." While it hides any, "n hidden" sits beside it;
  - **display only:** the map leaves out an arrow when a longer chain of drawn arrows already connects the same two tickets (the transitive reduction of what's drawn). Links are never changed or deleted, and hidden arrows aren't routed or traced;
  - it is worked out from the arrows currently drawn, so when a chain breaks (a middle ticket is canceled, removed or outside the view) the direct arrow comes back on its own. A canceled ticket never carries a chain;
  - **strength:** a hard (`blocks`) link is hidden only by a chain of hard links, and one that still blocks only by a chain of links that still block; a soft (`relates`) link by any chain. The map draws only `blocks` links today, so the soft rule applies once soft links are drawn;
  - an arrow with an end in a cycle, and a critical-path arrow, is always drawn;
  - blocking, epic readiness, Pick next epic, the digest and MCP results are unchanged.
- **Key** (one line under the map): "Arrow = blocks · dashed green = cleared · hover to trace", plus the two person icons with "packet ready for you" and "your review later".
- **Critical path (decision 48, B60)**, on the epic Map tab and Work → Map:
  - *What's holding up* picks a ticket or epic as the goal (`?goal=`). The ticket's Dependencies tab and the epic's Map tab link to it;
  - above the map: **Move next**, the ticket, its reason as a labelled chip and one plain sentence, then the chain's length and the number of open blockers. A blocker loop gets a callout;
  - *The chain as a list* is the same chain as an ordered list, first ticket to move first, each with its status in words, and "Queued: Starts after …" or "Blocked: <why>" while it has an open blocker (decision 57);
  - on the map, chain cards are outlined and read "Step n of N" ("Move next · Step 1 of N" on the first), chain arrows are heavier, and other arrows fade. Other cards are muted without opacity, so their text keeps its contrast. The ticket to move next scrolls into view;
  - chain tickets outside the view are added as outside cards and aren't counted in the header.

#### 6.3.5 Decisions
Decision records (BUILD_SPEC §5.14) appear where they apply:
- **ticket Details:** the decisions made for it: this item's, its epic's and its labels' (decision 38);
- **epic Details:** the epic's own and its labels', then the decisions the owner's answers wrote on its tickets (decision 38; DKT-570);
- **label page:** the label's own records;
- **the project Decisions page** (§6.3.7): project-wide records, and the decisions for every project. Settings → Projects links to it.

**Decisions from answers (DKT-570; BUILD_SPEC §5.80).** An owner answer is kept as an owner decision where its reach says. Its text reads "Question: …", "Rule: …" (when there is one) and "Answer: …". On an epic, a group "On its tickets" (heading level 4, accessible name "Decisions on its tickets") follows the epic's own records, with one group per ticket, headed by the ticket key as a link to its Details; the scope chip names the ticket. A decision for every project is listed only on the project Decisions page: a ticket or epic shows one more line under the project line, "2 decisions for every project also apply · View" ("1 decision for every project also applies"), whose *View* (accessible name "View the decisions for every project") opens the *Every project* section there. None of them appears in Needs you.

**Decision 38 (B44): project records aren't listed on tickets or epics.** Instead, under the listed records, one line: "3 project decisions also apply · View" ("1 project decision also applies"), counting the active project records, shown only when there is at least one; *View* (an underlined link, accessible name "View RCP project decisions") opens the project Decisions page. On a ticket the section is hidden only when nothing is listed and no project record applies. The header counts and *Show withdrawn and superseded* cover what's listed.

**Each section:**
- **Header:** "Decisions", with the summary "n in scope · n by agents". *+ Record a decision* sits in the section header.
- **Label paging (DKT-457):** the label page reads one bounded page first and offers the kit *Load more decisions* button while another page exists. Its header says "n shown" until all pages are loaded, then "n in scope"; an empty active page says "No active decisions shown yet", and an inactive count says "n shown" while paging. A `?decision=<id>` link reads later pages only until that record is found or the cursor ends, reveals an inactive record, scrolls to it and focuses it. The linked section opens even when Decisions was previously collapsed. A failed later page keeps loaded records and shows Retry; automatic link paging stops until Retry succeeds, and repeated Retry clicks while loading do nothing. Load more keeps focus while loading. After the final page, focus goes to the first visible new record, or to the inactive toggle when the new records are hidden; a successful Retry with more pages returns focus to Load more.
- **`DecisionRow`:**
  - the title in bold;
  - the decision text (2 lines, then *Show all* / *Show less*, shown only when the text is longer), and the rationale under *Show reasoning* / *Hide reasoning* (collapsed; shown as "Why: …");
  - a scope chip ("◆ Epic name", "#label", "This item" on ticket Details; "This epic", "#label" on epic Details, where records are inherited);
  - the authority badge (§5); a relayed record (DKT-60 FR-406) adds a "Relayed · unconfirmed" chip, outlined like the badge, with "Relayed by <agent> from: <relayed_from>" under the text, until you confirm it, after which the chip reads "Relayed · confirmed by you";
  - the author and date ("claude · Nov 6").
  - when linked, "Built by <ticket>" and its waiting state or retirement evidence. A retired row remains under *Show retired, withdrawn and superseded*.
- **Actions:**
  - on an agent record: *Confirm* (makes it an owner decision) and *Withdraw…*;
  - on an owner record: *Withdraw…*;
  - on an active decision that came from an answer the owner can still change: *Change* (DKT-668; its name for a screen reader is "Change: <title>"), which opens the questions window on that answer (§6.3, *Changing an answer*);
  - *Supersede* opens the record form prefilled, and saving marks the old one superseded.
  - *Withdraw…* asks for an optional reason inline (no dialog) and shows an Undo toast.
  - *Building ticket* edits or clears the ticket and selects Code or Agent file. An owner can correct a retired link; the derived status updates on the next read.
- **Order:** owner records first, then newest. *Show retired, withdrawn and superseded* reveals the inactive records, greyed.
- **Record form** (inline, under the header): Title (required, ≤ 120), Decision (required, Markdown, ≤ 4,000), Why (optional), Scope (preset to where you are; on a ticket you can pick This item, the epic, or the project), optional Building ticket and Code/Agent file kind. *Save* and *Cancel*. Records you create are owner decisions.
- **Typed grants (DKT-37):** Only a source record marked as an owner decision with a source event and version offers *Prepare grant*. Its form pins that event/version and asks for the exact operation, target, environment and role, required outcome, red lines, routine delegated choices, owner-only choices, use limit and expiry. A review stage says the proposal has no authority until the owner confirms it; a stale source keeps the form open with a conflict. Active grants show their exact bounds and withdrawal. Grant history shows confirmed grant ID/version, status and reason (including expired and invalid source), source event/version, scope, use count and expiry, with *Load older grants* for pagination. A proposal is local to the form until confirmed. The history omits secrets, private paths, target and choice details.
- **Empty** (ticket): the section is hidden. Elsewhere: "No decisions recorded. Agents record conventions and choices here; yours are authoritative."

Agent decisions for an item, epic or label show here and in the item's Activity ("claude recorded a decision: …"). Project records show on the project Decisions page. Ordinary recorded decisions, including relayed ones, do not appear in Needs you or add to the for-you count; a concrete project rule proposal remains a governance owner action (DKT-340; §6.1).

#### 6.3.7 Project Decisions page (`/projects/:key/decisions`, decision 38)
Project-wide decisions, managed in one place.
- **Breadcrumb:** project name › Decisions. **h1** "Project decisions · <project name>" with the "?" to "Decision records", and one line: "Decisions that apply to every item in RCP. Agents get them with every item's context; tickets show only their own, their epic's and their labels', with one line pointing here."
- **Filter:** a `SegmentedControl` labelled "Show decisions", *All* and *Needs your review (n)*: agents' active, unconfirmed records. It is in the URL (`?filter=review`).
- **The Decisions section** (§6.3.5), always open here (it is the page's content, so a collapse saved on a ticket doesn't apply and its header isn't a toggle), with every project-scope record: *Confirm* on agent records, *Supersede*, *Withdraw…*, *Building ticket*, *+ Record a decision* (scope Project, shown as text), *Show retired, withdrawn and superseded*; each action toasts with Undo. Empty under the page-local *Needs your review* filter: "Nothing to review. Agents' project-wide decisions wait here until you confirm, supersede or withdraw them."
- **Every project (DKT-570):** under the Decisions section, a section of its own titled "Every project" (anchor `#every-project`), with the decisions for every project, whichever project they were answered in. The same row actions, except *Prepare grant*; *+ Record a decision* records one for every project. Hidden under *Needs your review*. Empty: "No decisions for every project. Your answers to questions that reach every project are kept here." Every project's page shows the same list.
- **`?decision=<id>`** (a kept review note's link or direct link): once loaded, the record scrolls into view, gets focus and a focus ring. A withdrawn or superseded record opens with *Show withdrawn and superseded* on, so the link still lands.
- **Opens from:** the "also apply" line, the project switcher's *Project decisions*, Settings → Projects ("n decisions") and Help.
- An unknown key shows "There's no project XYZ." with a link to Settings. Fits 1024 px; axe-clean in both themes.

#### 6.3.6a GitHub (decision 49)
- **A ticket's Details tab** gains a **GitHub** section after Shared changes, hidden when the connection is off and there's nothing to show. Each pull request shows its number and title, a state chip (Open, Merged, Closed, plus Draft), a CI chip (CI passed, CI failed, CI running, No CI), when it merged and its branch, each linking out to GitHub and saying so to assistive tech. **Related** is a separate list: "These mention this ticket, but aren't its pull request." The last line says how fresh the data is, with an **Out of date** chip when it's stale.
- A reported branch that doesn't name the ticket shows a "Branch name" chip, the branch and the suggested name. It is advisory.

#### 6.3.6 Shared changes (decision 36)
- **An item's Details tab** gains a **Shared changes** section, listing:
  - each declared part with its change (add, change or remove) and note;
  - "None" when declared none, or "Not declared yet" (warn);
  - overlaps with other items (linked, with their state);
  - leases held (with *Release lease*);
  - radar findings;
  - **Branches** (B40; B41: several): the branches the radar trial-merges, a list of "<name> · reported by <who>" with *Remove* on each. With none reported, "Branch found by the radar: <name>"; with several matches, "Several branches match; add the branch: <names>" (warn); with neither, "No branch yet". *Add branch* opens a small dialog (suggesting the matches when none is reported). Removing a branch moves focus to *Add branch*; removing the last lets the radar look again. Both are undoable. A finding names both branches ("<own> vs <other>") and adds "branch found by the radar" for a found one.

  The owner can edit the declaration with the same editor pattern as elsewhere.
- **Needs you:**
  - **Overlap questions**, a card for each pair: "GF-240 and GF-312 both change model Token", with *Run one after the other*, *They're compatible* (an optional note) and *Open both*;
  - **Undeclared-changes holds:** *Add to the declaration* or *Send back*;
  - **Problems:** radar findings ("Heading for a conflict"). Decision 37: they're agent problems ("Agents are handling N problems") until nobody leads the item or a day passes; overlap and hold cards show the three lines (§6.1).
- **Decision 39 (B46), who is asked:**
  - **The ticket's Overlaps** show each outcome on both tickets: a chip ("Docket: in parallel", "Docket: in order", "waiting for you"), why, what it rests on (each item's declared change), any design note, and the files whose lines collide. On an outcome Docket chose: *Run in parallel* or *Run in order*, with Undo on the toast.
  - **A radar conflict** on the ticket says who goes first ("This item merges first" or "Rebases after GF-240 merges"), with the honest line: "The radar sees committed local branches only. A clean trial merge means git can combine them, not that they work together."
  - **A change to an approved design** always gets a Needs you card and a ticket banner, with or without an overlap and in every mode: "GF-312 changes an approved design", the item with a "paused" chip, the three lines, each part with its change and note, "Other work continues", and *Approve the design change* or *Send back* (which opens a required note, "What should the agent do instead?"; an empty note keeps focus there with an inline error). Both have Undo on the toast. The ticket's Shared changes lists its reviews under "Approved-design changes" ("waiting for you", "approved by you", "sent back", with the owner's note).
  - **Needs you** gets an overlap card only for level 3: a cycle, a dispute, what the setting asks, or a sequence unresolved after the grace period ("Not settled by agents for a day"; *Run in parallel* or *Keep this order*). Everything else is one quiet line, "Docket handled N overlaps today", which opens them in place, each linking to its tickets.
  - **The declaration editor** takes a member in the part field, plus "Changes an approved design" (with a required note) and "Ownership is disputed" per part.
- **Work cards:** a small "overlap" or "conflict ahead" marker when relevant.
- **Settings → Projects → <project> → Shared parts** (B39: its own page, `/settings/projects/<key>/shared-parts`, linked from the project row):
  - Its declarations are explicitly labelled in flight (Ready, In progress or Review); a Planning declaration is on that ticket's page and in the epic's Shared changes rollup.
  - the registry (key, kind, paths, single-writer, append-only, in-flight declarations); only table/model kinds can be marked append-only, a marked ledger requires a named member with an add operation on every declaration, and an existing bare in-flight declaration appears as a Problem with the member-key fix;
  - the radar settings (repository path, main branch, *Run radar now*, last run). **B76:** the field is "Repository folder on this computer" (a full host path, placeholder `C:/code/recipe-app`), and the intro says the helper on this computer trial-merges every few minutes. The chip reads Off, **Waiting for the helper**, **Out of date**, Not run yet or On. Waiting and Out of date add a warning callout (`data-radar-helper`), in words: "Waiting for the host helper. The helper on this computer reads the repository for the radar; until it reports, no conflicts are found or cleared." or "The host helper's facts are out of date (last read 25m ago). The findings below may be out of date: none clears until it reports again.", each ending with a link to Settings → Connections → Git checks. *Run radar now* then toasts "Waiting for the host helper: nothing was checked." or "The host helper's facts are out of date: nothing was cleared."

### 6.4 Human review packet (`/review/:id`)
Not in the sidebar. It opens from *Open packet* (Needs you, the ticket banner, the Checklist), Review cards, and handoff packets in a ticket's Documents. While it's open, Needs you is the active nav item.

- **Layout:** three columns, `230px | 1fr | 300px`, gap 14 (narrower: see §2).
- **Build-stale epic packet (DKT-637/DKT-551):** when a Build ticket closes after a packet was sent, the stale packet leaves Ready for you and the epic names the producer as next. Once Build is finished again, the producer sends a replacement round in one transaction. The old round remains visible in packet history as replaced by the producer, without attributing its withdrawal to the owner; the new round tells the owner which round it replaces because Build changed. An owner question stays in Ready for you even when producer work is primary.
- **Left, queue:** "Ready for you · N" lists packet buttons (ID, a "Round n" chip, title, "about 10 min" and "out of date" when stale). A review the owner is discussing (DKT-657) adds an "In discussion" chip and isn't counted in N. Viewing a decided packet adds a "Viewing" group; a round its agent withdrew after a talk reads "Withdrawn by the agent" there. Empty: "Nothing else is waiting on you."
- **Middle, packet:**
  - **Header:** ID link + title; round buttons, each showing "sent back" (amber) or "approved" (green), plus a dot on the current round; on the right, "codex · Nov 6 10:42 · pkt-9c0e · built from 9c0e7f2 · about 10 min". **A commitless packet** (decision 69: a Design or Exploration ticket, or a Release whose epic changed no code) reads "built from documents" instead of the commit, and a **Built from** section above *What you're verifying* lists each named document version ("design-note.md v3"), each opening that version. The owner decides each item as usual.
  - **Earlier round:** callout "Earlier round. Its decisions are shown below and don't carry over." Read-only.
  - **Out of date:** red callout with *Ask for a fresh packet*.
  - **In discussion (DKT-657, several questions on):** after *Let's discuss*, an info callout: "In discussion. You asked to talk about this review <when> and wrote: “…”", then "The talk is in the epic's chat." (the epic's lead works there) or "codex sees your words with the review.", and "It isn't a decision: RCP-12 stays in Review until codex sends the review again with what you agreed, or withdraws it. You can still decide it here." The items stay decidable.
  - **Sent again after your talk:** a round sent with what was agreed shows it first, above the items: "Sent again after your talk", "What you agreed on:" and the list, then "Your decision here is what counts, not the talk."
  - **Sections:**
    - **What you're verifying:** each item is a bordered box with the number + text and a verdict radio group: *Looks good* (✓), *Needs changes* (×), *Move to later work* (‖), except a Release accept or **Must pass before release** item cannot move. A Must pass item shows its reason and says it must pass before this release can finish;
    - **How to verify:** ordered list;
    - **Already checked by the agent:** provenance badge + text + evidence;
    - **Known gaps:** bullets;
    - **Attachments:** buttons that open the document viewer.
  - **Looks good** reveals "Notes for later (optional)", a textarea with the placeholder "e.g. Fine here, but next time put the fixture in tests/fixtures/" (decision 35). Once the note has text, "Keep it for" [This ticket | The epic's future tickets | All <project> work] (the project's short name; *This ticket* is the default), and a line under it says what the choice does: "Posted as a note for the agent on RCP-12.", "Also saved as an owner decision on RCP-1: agents get it on the epic's other tickets." or "Also saved as an owner decision for Recipe App: every agent working on it gets it." Without an epic, *The epic's future tickets* is disabled, and "RCP-20 has no epic, so the note can't go to an epic's tickets." (its description) shows under the control. A blank note sends nothing.
  - **Needs changes** reveals "What needs to change (required)", a textarea, and "Send it back as" [Checklist item on this ticket | New bug ticket].
  - **Move to later work (DKT-549)** alone reveals two required questions: "Why move this?" and "Where will this be done?" The latter offers a new ticket in the same project or a searchable ticket or epic picker. Search accepts number or title; each row names the ID, title and status, and omits canceled, archived, Release and source items. A Done destination is shown only when it has an existing review item that can cover the work. The producer's proposed destination is preselected. Only when that destination has review items does "It is already covered by…" offer a specific existing item; otherwise the review item is added there. Looks good and Needs changes show no move fields. The record and item say "Not verified here" and link to the new home. A bare Defer from an old tab is refused with a reload message.
  - **Must pass before release (DKT-549, DKT-726):** the Human review section shows the mark and its required reason on the item. Before it enters a packet, the owner can choose **Mark Must pass before release**, enter why it must pass, and save, or choose **Remove Must pass mark**. Marking closes any pending move-to-check card. A rehome refusal for a marked generated copy names the available step: decide or withdraw its open packet, or remove the mark if the copy is not in a packet and has not been approved. An approved copy says it was verified at the old home and needs no new home. A marked item in the packet offers Looks good and Needs changes only; an old tab's Move is refused by the server. An agent cannot remove, reword, move or unmark it.
  - **Chained moves (DKT-720, DKT-742):** choosing a new home for any source in a chain rehomes its current live copy in one action. The Undo toast and Activity say “Moved the live copy on T3 to T2” using the real IDs. If the move repoints a superseded copy, Activity on that copy's own ticket names its review-item ID and the new home. The source, packet and deferred-work links point to the current home. A superseded generated copy remains visible in history with “Superseded copy · current review home T2” and that link, or a reason when no live copy remains; it offers no Move control. The server refuses an old tab's attempt to move it.
  - An earlier bare deferral with no follow-up offers the same Move form in the source item's Human review section. A producer proposal pre-fills why and where, labeled as a proposal; the owner confirms or changes it. The page shows at most one Needs you action per open source when placement is its remaining close gate, and none for a Done source. A destination carrying moved review work cannot be canceled or archived until the owner selects another home.
  - **Past rounds** show the decision provenance badge, the note, and "→ checklist item", "→ bug RCP-30" or "→ test ticket RCP-29". An approval's note reads "Note for later: “…”"; when it was kept for the epic or the project, "→ decision for the epic's future tickets" or "→ decision for all the project's work" links to the ticket's Details, whose Decisions list it (its *Why* reads "From your review of RCP-12, round 2: …"). The item's History row for the review adds "· See the decision".
- **Right, decision:**
  - "Your decision · round n", "n of k items decided";
  - On a Bug, an optional **Override regression evidence** reason is sent only with the owner's review decision. If approval closes the Bug without qualifying RED/GREEN evidence, History records the explicit owner override and its reason.
  - the primary button names the outcome:

    | Situation | Button label |
    |---|---|
    | Not every item decided | *Decide every item first* (disabled) |
    | Any item needs changes | *Send back to codex* |
    | Any item moved | *Close ticket (1 moved)* |
    | All approved | *Approve and close ticket* |

  - a callout below says exactly what will happen ("Approving records your decision on pkt-9c0e and closes RCP-12, which unblocks RCP-22, RCP-23.").
  - **Code packets (DKT-122):** the primary button says *Approve review* (or *Record review (N moved)*), and the callout says a ticket with an unmerged linked PR stays open. The decision is recorded now; the agent closes that ticket after merge evidence arrives. Document-only packets retain the labels above.
  - **Built-in Release with the `release` writer enabled (DKT-267):** *Needs changes* offers *New implementation ticket (new scope)* or *New bug ticket*. Past rounds link to the created Implementation ticket. With an approval the button says *Accept review*; with moved items it says *Record review and moved work*. The callout says moved work was not verified here and does not hold the epic open; the Update is separate. Bug fixes keep Review open; new scope returns the epic to In progress. With the writer disabled, the labels above remain in use.
  - After submitting: a toast with Undo, and the queue advances to the next packet.
  - ***Let's discuss* (DKT-657):** with several questions on, a ghost button under the decision, on a ticket review and a release review alike, until the owner starts the talk. It opens the same fields as on a question (UI_SPEC §6.3, DKT-608): "What do you want to talk about? (optional)", *Start talking*, *Cancel* (Esc closes them and the focus goes back to the button), and "The review stays open and the ticket stays in Review, but it stops counting in Needs you. The agent sends it again with what you agreed, or withdraws it. You can still decide it here." The toast reads "In discussion. The agent will see your words with the review." The Checklist's Human review summary then reads "n items · in discussion" instead of "packet ready".
  - **Past rounds** add "Withdrawn by the agent after your talk: “<the agent's reason>”" for a round its agent withdrew, and "Sent again after your talk, with what you agreed, in the next round." for a round the next one replaced after the talk.

### 6.5 Label page (`/labels/:project/:name`)
- **Header row:** "#name" + "Project · n/N done"; on the right, *Show on the board* and *Move N to Ready* (primary, only while something with the label is in Planning).
- **Below, one column:**
  - Brief card (or "No brief. Add one if this label is an initiative with shared decisions."), with "written by owner · Nov 2";
  - Progress across epics: a `ProgressMap` with "Without this label";
  - By epic: a group per epic (or "No epic") with done counts, and rows of type + ID + title + status + human review chip;
  - Decisions: the label's records (§6.3.5), with bounded *Load more decisions* paging; a chat-card link carries `?decision=<id>` to reveal and focus its record.

### 6.6 Agents (`/agents`)
h1's adjacent *Resource register* link opens `/resources`. The register is global because a resource may outlive a project's current scope; the route sits beside Agents after DKT-151's epic Release UI landed, rather than inside an epic tab.

**Resource register (`/resources`; DKT-176):** read-only. The ticket, run, kind and state filters live in the URL; the default is all kinds and states, including held, declared and unknown rows. Each row shows kind, custody (Exact, Declared or Held), state, ticket and run owner, age, lease and holder, source and observation freshness, measured size or *Unknown size*, and the next action. An exact after-start receipt says *Receipt after start*. No host identity, path, command line, request key or raw payload is displayed. The list pages through the private register API with *Load more resources*. A separate *Unmanaged creation coverage* section reads DKT-175's host coverage: kind, source, observation age, scan completeness, unmatched count, held state and next actor. It says *Unmanaged creation coverage: not reported yet* after an empty response; while waiting, it shows a kit skeleton. This section is never narrowed by register filters. Empty register filters say *No resources match these filters*; loading, error and retry use the standard inline states. Rows reflow to two columns on narrow screens and one column below 700px, with no horizontal page scroll.

h1 "Agents", then one line with the ticket counts the sidebar and Overview show and what this page lists instead: "2 tickets being worked · 0 parked/waiting. The lists below show individual runs, so one ticket can have several." The **Workers** section (DKT-278) comes first, followed by the existing three collapsible `Section`s (B20) in this order:

**Workers.** The machines strip lists This PC, added SSH machines and box providers in user order, each with working/not working state, slots used/total, free memory, CPU load and last report; an unknown fact reads “unknown”, and an SSH machine or provider with no report yet reads “Not checked yet”. The worker list groups by epic, with the epic's producer as its first row (machine, agent, state, epic worker cost and Open chat action), collapsed by default and expandable to its ticket workers. Each child row shows ticket, role, machine, agent, state in words, elapsed time, last sign of life and estimated cost. Standalone tickets appear under **No epic**. A waiting queue names every Ready ticket's single dispatch wait reason. The owner can Hold the selected project's new starts, Message a worker and Stop one here; an epic's Hold is in its Workers line on the epic's Activity tab (DKT-453), and its group says “new starts held”. A ticket and role show one row, their newest worker (DKT-452). Stop (DKT-687) is on an open worker that isn't parked, ending or a producer; its destructive confirm, which starts on Cancel, says that the agent stops now, a claimed ticket stays claimed with its run parked until a message from the owner or its producer wakes it, and a worker that hadn't claimed the ticket isn't started again by Docket. The row then says “Stopped by the owner” (an older row's “Stopped by owner” still reads Stopped). Start (DKT-738) is on each implementer in Waiting to start that has no open worker, and on a worker row the owner stopped whose ticket is In progress and isn't waiting there (a parked one, or an ended one with a run). When only the caps hold it and Settings allow it, a confirm that starts on Cancel asks “Start <ticket> past the limit?” — “Every worker slot your Settings allow is in use. This worker starts anyway; the others keep running.” — Cancel · Start anyway; any other refusal is shown as the server words it. The server enforces the caps. Hold prevents new starts and wakes, while running workers continue and messages still reach them. Link each worker row to its ticket. **Cloud boxes left behind** (DKT-701), above the epic groups and closed by default like them, gives one plain line per box whose worker ended, was lost or is parked and that isn't reported deleted: ticket, branch, why, “It may still cost money” with the hourly price, and what to do (every sentence: [DKT-701](decisions/DKT-701.md)). Closed, its row says how many, what they may cost an hour together (or that a price is unknown) and how many hold work not yet on GitHub. A provider whose box starts fail says “New boxes fail” only while one of its boxes still runs work. It shows whatever state the section is in, also when no project starts workers here, and adds no Needs you item. Only an ended or lost line has **This box is gone**; its destructive confirm, which starts on Cancel, says that Docket can't check the provider itself, and a refusal stays in the dialog in the server's words. The line clears once the box is reported deleted.

Worker states use words: starting, working, waiting, parked, stalled, finished and lost. A 30-minute silent working turn is Stalled; it says when its producer was told, only when a wake was recorded. A worker that ended or was lost is listed for the rest of the week as Finished, Failed, Stopped, Ended (when Docket didn't record how) or Lost, with when; a lost one says what was observed and for how long it gave no sign. The section never says who must act: that is decided in Problems and Needs you. A restart says which of its two it is and what it waits for; once both are used, Waiting to start says that Docket won't start the ticket again until somebody claims it, or moves it to Planning and back to Ready. A parked worker names the ticket that it awaits. Why its wake, or a ticket's last box start, failed stands behind Details. A reason is a known plain sentence or stands unchanged behind Details; the owner's undelivered message stays in the row, also after a restart (every sentence: [DKT-452](decisions/DKT-452.md)); a usage-limit switch names the next agent and reset time (“Switched to Claude until 08:59”, first in Last sign of life, on Workers and the ticket's Worker panel; DKT-447). **Limits reached** shows the agent and reset or the weekly cloud cap and amount, with waiting tickets kept visible. **Runner off** says “Workers need the Docket runner on this PC” and links to its install/start step; queued work stays queued. **Not set up** (no shown project starts workers through Docket and none runs) says what Docket needs: the runner, the agents signed in and who starts workers, with a link to Settings. “No working agent for implementers” (or the affected role) is one of the limits. Unknown machine or runner state is never shown as finished. A provider that repeatedly fails says “Not working” with its reported message, or “New boxes fail” while one of its boxes still works. These states add no Needs you badge by themselves; a producer wake or actual owner question follows the usual routing. Use kit components and tokens, plain words, 1440×900 fit and axe in both themes. Final row copy and responsive layout within the approved prototype are build-time choices.

1. **Active now** (summary: "n runs"). Runs in the order **needs input, failed, stale, parked, live, reported**, newest signal first within a state.
   - `?state=parked` shows that state only: the summary reads "1 parked run" and the header has *Show all*.
   - Empty: "No runs yet. Connect an agent from Settings." when nothing has ever run, else "No active runs." (or "No parked runs right now." when filtered).
2. **Workspaces** (summary "n at risk"; anchor `#workspaces`), below.
3. **Recent** (summary "n in the last 24 h"), **collapsed by default**, its open state remembered like any section: finished and interrupted runs that ended in the last 24 h, newest first. Empty: "No runs ended in the last 24 h."

Active now and Recent share one table, with these columns:
- State (the `RunLine` without the agent: "parked · waiting on RCP-12");
- Agent (bold, never wrapped);
- Item (link);
- Doing / did;
- Last signal ("40s ago");
- Lease ("Until 12:02", "Expires 11:13", "Paused", "Released", "—");
- How we know: "Active client observed" when live, `Provenance` for agent-reported, observed or relayed, or the gray chip "Unknown: no heartbeat" when stale.

Rows link to the item. **Subagent log entries aren't listed here;** they show on their item's Checklist (§6.3.1).

**Workspaces** (the second section on Agents; owner decision 26): every recorded worktree, so you and a coordinator can see what's safe to prune.
- **Columns:** State chip (*In use*, *Parked*, *At risk* in `--warn`, *Safe to prune* in `--ok`, *Unknown*), **What to do** (B56), Path (with *Copy*), Branch, Item, Last activity, Pushed (`✓`, or `n behind`), Resources (unreleased count).
- **What at risk means (B56):** with any at-risk row, a line above the table explains it and says to leave the worktree in place until the work is dealt with. **What to do** comes from `at_risk_owner`: "Needs your choice." with a link to Problems, "Nothing for you" with the reason (an agent owns it, you kept it for later, you acknowledged it), or "Docket can't tell who owns it. Ask your coordinator to check it." It never suggests deleting anything.
- **Sort order:** At risk, In use, Parked, Unknown, Safe to prune.
- **A filter chip** "Hide safe to prune", in the section header, is on by default.
- **Empty:** "No workspaces recorded yet. Agents report theirs when they claim work."
- **Every worktree (decision 48, B60).** A switch in the header, *Recorded by agents* / *Every worktree* (`?worktrees=all`), shows every worktree of the project's repository. With All projects in scope, a Project menu picks one. **B68:** the status line says when the helper on this computer did the check. When the helper hasn't reported or is out of date and any row is Unknown, one line says why and where to look (Settings → Connections → Git checks). **B76:** Docket reads no git itself, so with no rows yet a callout says "Waiting for the host helper." and how to turn it on (`data-worktree-host-empty`), never an endless "Checking". Each row keeps its source in `data-source`, with no extra column.
  - **Columns:** Verdict (labelled chip and why), Branch and folder, Ticket or "Not tracked by Docket", Last activity, What it holds (uncommitted files, commits not on a remote and merged to main, each labelled), What to do. A value git couldn't read says "Unknown", never 0.
  - **Groups,** in order: Holds work, In use, Unknown, Kept for later, Safe to remove, 50 rows each until *Show all*.
  - **Filters:** a chip per verdict with its count, *Not tracked by Docket*, and text over branch, ticket and folder.
  - **What to do:** the at-risk owner's words (B56) on Holds work. *Show command*, with the full command on its own row to read and copy, on Safe to remove only, under a note that Docket never removes a worktree, to check each command first, and that ignored files go with the folder.
  - A status line gives the check's age, that the helper checks every few minutes, and that remotes are as of the last fetch. B76: no *Check again*; the view refreshes every minute.

### 6.7 Settings (`/settings`)
h1 "Settings".

**Settings > Workers (DKT-278).** With a project selected, show “Who starts workers” (`Orca` or `Docket`), the project's total worker cap (default 4), the existing epic run cap, and “Your own starts”: “Past limits after confirm” (default) or “Keep to limits”. The latter refuses over-cap owner starts. Show project and epic Hold state and the ordered machines: This PC, SSH hosts (name, SSH target alias, working folder, slots and Node/Git/ACP checks), and box providers (nonsecret create/reach/list/delete command configuration, setup, slots, hourly price and weekly cap). Provide add/edit machine actions and show runner/agent setup status, including when the runner is absent. Per role choose a working configured ACP agent; workers use the one usage-limit fallback order from Settings > Chats, with its wait/switch state shown here. Show the optional free-memory threshold, off by default; free memory and CPU load remain visible without one. For each remote agent choose “Copy my sign-in from this PC” or “Signed in on that machine”; the GitHub token is saved through the runner's private manage flow and never displayed by Docket. Show provider weekly estimate and each epic's worker cost, and say estimates are not bills. When an agent supplies no usage, show “tokens not reported” instead of a zero token count or invented cost. Existing projects begin on Orca; switching does not change open runs. The precise form grouping and final copy are build-time choices within the approved prototype. Built in DKT-454 at `/settings#workers` ([DKT-454](decisions/DKT-454.md)). Since DKT-757 the runner checks each machine without a worker: a machine reads “Not checked yet” only until its check answers (“The runner checks a machine when it starts and when you change the machine.”), and one that doesn't work reads “Not working: {the runner's reason}”, a box's failed starts first; a reason Settings doesn't know stands behind Details, and “the runner gave no reason.” is left for an older runner. A machine with no reported memory says “Memory unknown”, and with a threshold set while no machine reports memory the field says “No machine reports its free memory yet, so this rule holds no start until one does.” ([DKT-757](decisions/DKT-757.md)). Until DKT-787 the box presets are not shown, and a box provider is entered as raw commands.

- **h2 "Projects":** one row per project:
  - colour swatch, name (+ "Current" chip, + "Paused" chip; *Pause project…* or *Resume project*, §6.1d), "KEY · n epics · n items · n documents · n for you";
  - label tags;
  - **Coordinators** (decision 42): names, comma-separated, who may correct a run's status with `update_run_status` here, and nothing else;
  - a mini status bar with "n done · n active · n review · n planning";
  - "Blockers clear when": a select with **Done** (default), **PR merged** and **Verified by you**. Its `title` reads: "When a blocking item counts as finished for its dependents. Agents can override it per link. PR merged is reported by the agent." Changing it shows the toast "Blocker rule for Recipe App set to PR merged. 2 items are blocked again." with Undo;
  - "n decisions", a link to the project's Decisions page (§6.3.7; decision 38 replaced the dialog);
  - *Switch to*, and *Delete…* (danger text);
  - *Import from Jira…* at the bottom (§9.2).
- **Delete dialog:** titled "Delete Sample · Recipe App?". Body: "This permanently removes **N work items**, their checklists, runs and history, and **N local documents** including handoff packets. Agents will get “not found” for these IDs." Then a warning callout: "Backups keep a copy until their 14-day retention ends. Removing the Docker container alone doesn't delete data." Then an input "Type RCP to confirm" and *Cancel* (focused) / *Delete project* (enabled only when the input matches).
- **h2 "Connections":**
  - **Updates card** (DKT-100; `data-card="updates"`): running and newest version, the host updater's status, the last check and attempt, and *Update…* (§6.7f);
  - **Client compatibility table** (Client, Transport, Last seen, Status chip Verified / Not verified, Results: Text only / Structured per MCP_SPEC §3 Results, Notes), with "Smoke test: claim, plan, log, read back" in the header. Surfaces that are off by default ("Agent in another container") are a **footnote under the table**, not a row: "**Agent in another container** (Docker network): not configured. Off by default. Needs an explicit network path (O02).";
  - **Client setup card:** Codex | Claude Code segmented control, a code block, and *Copy*. The token placeholder is `$DOCKET_TOKEN`; show the token itself only behind *Reveal token*, which needs a click and auto-hides after 30 s;
  - **Measure token use from local agent logs** (decision 48; B63; `data-card="usage-source"`): a labelled switch, **off by default**, with its status beside it ("Off", "On, but the helper isn't running.", "On. Last read 2m ago."), and the owner's note always visible, before it's turned on: "Turn this on for more accurate token use per ticket and epic. To do this, a helper on this computer needs access to your local Codex and Claude Code session logs, which include your conversations with those agents. Docket doesn't use that content. The helper keeps only token counts, model, session ID, time and working folder, and nothing else is stored or sent. Turn this off at any time to stop reading the logs." A second line says turning it off stops reading on the next cycle and does nothing else, and that counts already collected stay, hidden, until it's turned back on or their project is deleted. Once on, **Coordinator folders** lists the folders whose sessions count as project overhead, with *Remove* and an add form (project, folder);
  - **Endpoint card:** MCP URL, Web UI URL, Bind "Loopback only", Auth "Bearer token", Origins;
  - **Service health card:** Version ("Docket 0.1.0", the running image's `release.json`; DKT-100 FR-014), Database and Documents with ready chips and sizes, Volume, Backups: one row per location, "In the data volume · Nov 6 03:00 · kept 14 days", and, if configured, "Extra copy: /backups-extra · Nov 6 03:01". When the extra location isn't configured, a muted line explains how to add it ("Mount a host folder and set DOCKET_BACKUP_EXTRA_DIR; see the README"), Restarted (with "2 open runs were kept. Agents continue with the same run; one that doesn't return ends when its lease runs out."), *Download diagnostic log* (the last 7 days of agent calls, without contents), and *Lock this browser* / *Rotate owner key*.
  - **GitHub card** (decision 49; `data-card="github"`): a *Connect to GitHub* checkbox, off by default; status as a chip with one plain sentence (Off, Needs a repository, Helper not running, GitHub CLI not found, gh not signed in, Waiting for GitHub's limit, Can't reach GitHub, Sync failed, Connected); last sync with an **Out of date** chip when stale; last error; the repositories and their projects; numbered steps to connect while it isn't connected; and a table with each project's repository, Branch naming (Off or Warn) and exempt branches. The card says Docket stores no GitHub token and never writes to GitHub;
  - **Git checks card** (B68; B76; `data-card="worktree-helper"`, heading "Git checks"): Docket runs no git itself; the helper on this computer reads the repositories. Two status lists, each a chip and one sentence with the last check and last error: **Worktrees** (`data-worktree-helper`) and **Conflict radar, branches and commits** (`data-git-helper`: Waiting for the host helper, Up to date, Out of date, Last check failed). The git one says the only file names it sends are the files in a real conflict, and that an older helper doesn't read these yet. When either isn't up to date, "Start or update the helper" lists the steps;
  - **This browser card:** "Desktop notifications" with a switch, a status line ("On", "Off", "Blocked by the browser. Allow notifications for 127.0.0.1:7420 in your browser settings.") and *Send a test notification*. Theme is also set here.

**Overlap handling** (decision 39; B46): a section after Projects. A default for all projects as three radios (*Agents resolve*, *Ask on shared data*, *Ask on every overlap*), each with one line saying what reaches the owner (a change to an approved design always does), and a table with one select per project ("Default (…)" or an override). Owner only: no MCP tool writes it. Leases, merge checks and decided overlaps are the same in every mode.

### 6.7b Agent files (`/agent-files`, decision 29; redesigned in B25)
The list shows the kit skeleton beside the page title after 200 ms, before the long launch card and other sections. A failed list or one still waiting after 8 seconds shows the kit error with *Retry* in that same visible position; the stalled request is canceled. On All projects, the one list response includes which projects customized each file, so those cells do not wait on separate per-project requests. The proposals and drift sections show their own kit loading and retry states. Template versions and install-log sent versions show a loading state while their detail reads finish.
**Start a session with Docket connected (decision 42):** a card of copyable per-launch commands for Claude Code, Codex and Codex in protected mode. They apply to that session only and change no config file.

Its own nav item, after Agents. It isn't under Settings and isn't marked service-wide: like the other pages it follows the project switcher (All projects, or one project). The screen shows **two ideas, not three layers**, and never uses the words bundled, layer, override, effective set or service-wide:
- **Default:** what every project uses (stored as the bundled version plus the owner's service-wide edit). It reads "Docket's version", or "Edited" with a small marker when the owner edited it; *Reset to Docket's version* removes the edit (B23's revert of the service layer).
- **<Project>'s copy:** exists only once the owner customizes a file for that project (the project layer). Its presence is the indicator.

**The rules line (decision 69; BUILD_SPEC §5.48, revised by DKT-637):** under the Workflow notes, the switches Docket read and their source, in the words `get_context` uses after `rules:`: "Rules: Workflow notes v3 · Ready by producer · solo off · epic run cap 4 · production updates owner", "(default)" after a switch the Switches block leaves out, "(line N unreadable)" after one it can't read (a `--warn` line, with the line's text), or "Rules: none · owner-only defaults apply" with no notes. The saved notes accept `Production updates: owner | agents`: no line, no notes or an unreadable value means the strict `owner` default. An unsaved edit or a pending proposal doesn't change the line.

**With one project selected** (h1 "Agent files · Recipe App", with *Install into Recipe App's repo* on the right):
```
Workflow notes   Rules agents get with every Recipe App item (in get_context)      [Edit]

FILE                     USING
docket-worker          Recipe App's copy · edited 2d ago      [Edit] [Use default]
docket-coordinator     Default                                [Customize for Recipe App]
docket-planner         Default (edited)                       [Customize for Recipe App]
AGENTS.md block          Default                                [Customize for Recipe App]
⚠ The default docket-worker changed since Recipe App's copy was made.   [Compare]

Install log · Recipe App
```
- **Workflow notes** (top): the versioned Markdown editor (optional note, history with diffs, "Saving an empty text clears the notes"). Each version in History shows what it was based on ("based on Docket default 1.0") or nothing.
- **Using Docket's default** (DKT-60 slice 2, FR-202; BUILD_SPEC §5.49; replaces *Start from template*): with no notes of its own, the section reads "Using Docket's default 1.0" with an info line, "Agents get Docket's default notes, with owner-only switches until you approve <Project>'s own. Project specifics are unset.", the default's text below (read-only, the first 12 lines with *Show all N lines*), and *Make it <Project>'s* (primary), which opens the editor on the default's text; saving (the note is optional, as for every save) creates the next version, based on default 1.0. *Edit* isn't offered until then. The rules line uses `get_context`'s words: "Rules: Docket default 1.0 (no notes of its own) · owner-only until the kit is approved · Ready by owner · solo off · epic run cap 4 · production updates owner". An onboarding with a kit waiting adds *Review the kit* (→ its Needs you card).
- **The default changed** (FR-209): when the notes are based on an older default than Docket's current one, an info callout above the editor: "Docket's default workflow changed since <Project>'s notes were based on it (1.0 → 1.1)." with *Compare*, which opens the comparison: the default's own change (a diff of 1.0 to 1.1; the current default in full if 1.0 is no longer stored) beside the project's notes, stacking on a narrow screen, so the owner sees what an agent would carry over. An agent's proposal that applies it shows in Proposed changes as usual, and approving it records "based on Docket default 1.1". It never changes the notes by itself.
- **Not based on Docket's default** (FR-209): notes that don't name a default (a project onboarded before the kit) show one info line, "<Project>'s notes aren't based on Docket's default; reconciliation GF-140." (linked), or "…; no reconciliation ticket yet." It isn't a warning: the project has rules.
- **The constitution** (FR-209): once the host helper has read it from main, one line "Constitution (`docs/CONSTITUTION.md` on main): based on Docket starter 1.0.0." (or "it names no Docket starter."), and, when a newer starter ships, an info callout "Docket starter 1.1.0 is out; <Project>'s constitution is based on 1.0.0. Take it in by an amendment PR in the repo." Docket never writes it.
- ***Customize for <project>*** opens the editor on a new copy, starting from the current default; saving (note required) creates it. ***Use default*** removes the copy (B23's revert of the project layer); its versions stay in History, and the toast has Undo.
- **"The default changed since <project>'s copy was made"** shows when Docket shipped a new version since the copy (the server's bundled-updated flag on the project layer) or the default was edited after the copy's current version. *Compare* opens the file on that comparison.

**With All projects selected** (h1 "Agent files · Defaults"; decision 50: no install button in the header, and the install card below asks which project):
```
FILE                 DEFAULT                          CUSTOMIZED IN
docket-worker      Docket's version              Recipe App
docket-planner     Edited · 1d ago  [Reset]         —
AGENTS.md block      Docket's version              —
```
- **Templates** (DKT-60 slice 2, FR-201): a second group after the files, "Templates for new projects", listing *Workflow notes*, *Constitution*, *AGENTS.md paragraph* and *Reconciliation ticket*, each with its version label ("Docket default 1.0", "starter 1.1.0") and "Docket's version" or "Edited · 1d ago" with *Reset*. They are edited only as the default (no *Customize for …*, no install, no drift and no proposals); a line under the heading says "Onboarding uses these for every new project. Projects edit their own copies after approval." With a project selected the group isn't shown.
- Opening a file edits **the default**. "Customized in" links to that project's view of the file. A default edited before Docket shipped a new version says "Docket's version of … changed since you edited the default" with *Compare*. The full install log sits at the bottom.

**Opening a file** (`?file=`, under the list): the rendered text and a *Raw* toggle; *Edit* (or *Customize for …*) with a required note; *Use default* or *Reset to Docket's version*; *History* (the copy's versions, or the default's edits and Docket's versions, each with *View* and *Compare with the one before*); and *Compare with*: the default, or any earlier version. A flagged file has a warning callout with the two comparisons (what changed in the default, and the default next to the copy; B23's three-way view, relabelled). Versions are named "Docket's version v2", "Edited default v1", "Recipe App's copy v3". With a project selected and no copy, a line links to All projects to edit the default.

**Install dialog** (*Install into <project>'s repo*, from a project or from All projects after choosing one; decision 50 removed user-wide):
- **Clients** (decision 34): a checkbox each for Claude Code and Codex, each with its install-state chip (below) and "found in the repo" when Docket saw that client's markers. The ticked defaults come from `GET /api/install-state` (`defaults`): the clients the repo has markers for (`.claude/`, `CLAUDE.md`; `.codex/`, `.agents/`, `AGENTS.md`) or that are installed, else both; a state row's *Install*, *Update* or *Reinstall* opens it with only that client ticked. With none ticked, the button is disabled and "Tick at least one client." shows. A ticked client whose files changed outside Docket shows a warning with *Review changes*;
- *Repo folder*, prefilled from that project's last install that had a path (the install log has it), so it is remembered without new storage;
- the method is automatic: **push** when the push folder is ready and the folder is inside it ("Docket writes the files into this folder itself", with a *Copy a command instead* link), otherwise the command, with a line saying why and, when push isn't set up, *Set up one-click install* (to Settings → General → One-click install).;
- **What will be written** is a collapsed disclosure; it says that only the marked Docket section of AGENTS.md/CLAUDE.md is touched;
- the **no-rules warning** (decision 69; BUILD_SPEC §5.48): when the project has no Workflow notes, one `--warn` line, "<Project> has no Workflow notes, so owner-only defaults apply", with *Open Workflow notes*. It never blocks the install. Once Docket's default notes ship (DKT-60 slice 2, FR-202; `GET /api/install-state` `workflow: default`) it reads "<Project> has no Workflow notes of its own. Agents will follow Docket's default until you approve its own." with *Review the kit* (the onboarding card if one is waiting, else Agent files);
- a **kit install** (DKT-60 slice 2, FR-207, FR-208; opened by the kit card's *Approve and install* or *Install the kit*): the dialog carries the seeds and says what they do above **What will be written**: "From the approved kit, once: docs/CONSTITUTION.md (only if it doesn't exist) and the project paragraph above the Docket section of CLAUDE.md, where the file has no text of its own. Neither is in the manifest, so later installs and updates never change them." A push result lists the constitution as *Created*, or *Unchanged* with "it exists, so Docket left it", and notes the paragraph on the instructions file it went into; a command prints the same lines when it runs. Seeds aren't in the install state, drift or updates;
- the **placeholder warning** fires only when the block being installed still has a `{{…}}` (the shipped block has none; `{{KEY}}` is filled for a repo install), with *Edit block* and *Install anyway*;
- **the button** (push) says what happens to the ticked clients: *Install* (not installed), *Update* (update available), *Reinstall* (up to date, or changed outside Docket), or the verbs joined when they differ (*Install and update*), so an installed client is never offered a plain *Install*. A command install's button stays *Create the command*; one command installs every ticked client;
- **What will be written** lists each ticked client's files, and with Claude Code ticked says that a new CLAUDE.md starts with `@AGENTS.md` when the repo has an AGENTS.md (decision 34);
- the result is **one summary**: a section per client listing its files, each with what changed (push: *Created*, *Updated*, *Unchanged*) or what the command will write, with notes ("its Docket section only", "starts with @AGENTS.md…"); for a command, the PowerShell and bash commands come first, each with *Copy*, and "Run from the repo folder" when no folder was given.

**Install state** (decision 34; the card *Installed in <project>'s repo*, above the install log): one row per client, with its chip and one action:
```
Claude Code   [Installed · up to date]        pushed Nov 19 10:40  C:/code/recipes   [Check] [Reinstall]
Codex         [Installed · update available]  2 files newer in Docket · …            [Show the command]
              Your project's coordinator will take this in, as one small PR on its own branch …
              main has older files.
```
- **Installed · up to date** (ok): *Check* runs the push check inline (or shows the check command for a command install), *Reinstall* opens the dialog;
- **Installed · update available** (info, decision 56): the main guidance is "Your project's coordinator will take this in", and *Show the command* reveals the PowerShell and bash commands to copy. It offers no push. The Install dialog shows the same with no button that writes, until that client is unticked;
- **On the main branch** (decision 56), a line on each installed row: "On main: current.", "main has older files.", "Not on main yet." or "Docket can't read this repo's main branch, so it can't tell what has been merged.", plus "An update was fetched on a branch …" while one is waiting to land;
- **Changed outside Docket** (warn): *Review changes* scrolls to the drift section (§6.7b-1);
- **Not installed** (neutral): *Install* opens the dialog with that client.
The state comes from `GET /api/install-state` (BUILD_SPEC §5.17b); it is refreshed by installs, agent-file edits and drift events.

**Installed in your projects** (decision 50; All projects, above the install log): a *Project* select with *Install into its repo*, saying "Nothing is installed yet. Choose a project to install into its repo." when nothing is, then a table of Project, Client, Where and State. A project with no install shows *Not installed* and *Install*. Others have *Open* and *Uninstall*. An install in a worktree says "Installed in worktree X, not merged yet" (`GET /api/install-overview`).

**Uninstall dialog** (decision 50): the rules in plain words, then *Create the command*. The result has the PowerShell and bash commands, what it may remove, and *Read the script it runs*. Focus moves to the result.

**Install log** (bottom): one project's installs with a project selected, every install with All projects. A legacy row reads *User-wide (no longer supported)* and has *Mark as removed* (toast with Undo) and *Uninstall*. A removed row shows what was removed and each file kept, with why. Each row has the time, client, target, method and file count, *Versions sent* (linked to each file), and *Check* (push) or *Check command* (command); an edited file in a check result has *Show diff*.

**The push folder card** stays in Settings → General, under "One-click install" (`/settings#push-folder`), because it's service setup: the status (*Not set up*, *Ready*, *Not writable*), the host and container paths, *Test*, and the plain-language how-to that fills in the `compose.yaml` line, the `.env` lines and the restart command. Settings has no tabs any more.

Help anchors: `agent-files.page` (the h1), `agent-files.workflow`, `agent-files.install-log`, `agent-files.install-state` (decision 34), `settings.push-folder`, all claimed by the "Agent files" article.

### 6.7b-1 Proposals and drift (decision 30)
- **Proposals:** on the project's Agent files page, a "Proposed changes · n" section above the files. Each shows the file, the proposing agent and run, the reason, and a diff against the current version (three-way if the file changed since), with *Approve*, *Edit, then approve* and *Decline…*. An intentional bundled `docket-*` proposal shows its override reason and `shadows future bundled updates`; a project-layer override also says `project-only`. When an approved override remains the version in use, the file view shows the same warning and reason. Needs you shows one linked summary of pending agent-file proposals; when any are intentional overrides, the summary counts how many shadow future bundled updates. Proposer withdrawal decreases the summary count or removes the summary when none remain.
- **Drift:** a Problems row, "Agent files changed outside Docket · <project> · <file>" → the Agent files page's "Changed outside Docket" section: where (path, install), how it was found (scheduled check, or reported by <agent> on <item>), a diff when content is known, and *Adopt as <project>'s copy*, *Restore Docket's version* and *Keep local*.
- **Runs:** the Lead and runs section and the agent bar show "Instructions: <file> · <source> v<n>", with a ⚠ "edited locally" chip linking to the drift entry.
- **Files:** a file row shows "1 proposal" and "changed outside Docket" chips when they apply.

### 6.7d New project and onboarding review (decision 31)
- **Settings → *New project*:** a dialog with key (2–5 letters, uppercase as you type, checked for uniqueness), name, colour and *Blockers clear when*. After creating, it offers "Onboard it with an agent". That shows the line to give an agent ("Onboard this repo into Docket as project GF, using onboard_project"), the prompt name for clients that support prompts, and *Import from Jira…*.
- **B32: "What next".** The dialog opens from anywhere: the Welcome page (§6.0), the header's *+ New* menu, the project switcher's *+ New project*, and Settings → Projects. After creating, it is titled "<Name> created" and lands on **What next** (h3, with the "?"), three choices in order:
  1. **Import from Jira:** "Tickets in Jira? Import them first, so an agent enriches them instead of duplicating them." *Import from Jira…* opens the import with the new project as its target;
  2. **Onboard it with an agent:** the explanation, the line and the prompt, each with *Copy* (as in B30);
  3. **Install agent files:** "Put Docket's AGENTS.md block, skills and connection file into the repo, so agents there find Docket." *Install agent files* opens Agent files for the project (`/agent-files?project=GF`).
  The footer has *Switch to GF* (not shown for the first project, which is already switched to) and *Done*.
- **The Needs you card,** when an onboarding is ready for review: "<Project> was set up by <agent> · review". It shows the counts (created, enriched, documents, decisions, proposals) linking to filtered views, the agent's summary and questions, the proposed Workflow notes (linking to the proposal), *Install agent files*, and *Mark reviewed*.
- **Agent-created projects** show a "created by <agent> · review" chip in Settings and in the project switcher until reviewed. In Settings it links to Needs you; in the switcher it sits under the project's name.
- **B30 details:**
  - *New project* sits in the Projects card's footer, next to *Import from Jira…*. A taken key says "GF is taken. Pick another key." and *Create project* stays disabled. "Onboard it with an agent" shows both lines with *Copy* (the prompt as `/mcp__docket__onboard GF`, the Claude Code form), *Import from Jira…* (opening the import with the new project as its target), *Switch to GF* and *Done*.
  - The card sits above For you now, one per session. *Created* and *Enriched* open Work filtered to the affected epics (`?onboarding=<id>&onboarding_change=created`); the epic's Tickets section shows its individual items. A removable chip says why the view is short: "Onboarding by claude (GF) · created". *Documents* and *Decisions* open Settings, where the project's decisions are; the proposal link opens Agent files' proposals for the project. The footer says "n items in GF · nothing was made Ready".
  - Each card counts toward the for-you badge and the tab title. `onboarding.finished` notifies (§6.7a).
  - Agent files lists the guide as "Onboarding guide", after the AGENTS.md block, editable as the default or per project like the others.
- **The workflow kit** (DKT-60 slice 2, FR-203–FR-207; BUILD_SPEC §5.49): the onboarding card gains a **Workflow kit** section under the summary, before the counts:
  ```
  Recipe App was set up by claude · review
  Fresh project: no workflow material found.                 [Treat as existing]

  Workflow kit · based on Docket default 1.0
    Workflow notes      Docket default + 6 project lines      [Show changes] [Edit]
    Constitution        docs/CONSTITUTION.md · starter 1.1.0  [Preview] [Edit]
                        2 to fill in: mission, private data
    AGENTS.md paragraph above the Docket block                [Preview] [Edit]
    Role guidance       Docket's default roles and 7 skills   [What agents get]
    Install into        C:/code/recipes · Claude Code, Codex  [Change]

    [Approve and install]   Approve without installing
  ```
  - **The mode line** comes first: "Fresh project: no workflow material found", or "Existing project: found a constitution (.specify/memory/constitution.md), Spec Kit, and 9 project skills", each signal linking to its path in the repo (shown as text when there's no repo link). *Treat as existing* / *Treat as fresh* switches it before approval only, with a status line saying what approving will do: to existing, Docket creates the reconciliation ticket and adds the Transition section to the proposed notes; to fresh, it cancels the ticket and removes the section. The switch is sent with the approval and applied in the same write (DKT-78), so switching back and forth makes and cancels nothing. After approval there is no switch.
  - **Rows:** *Show changes* diffs the proposed notes against Docket's default, so only the project lines show; *Edit* opens Agent files' proposals for the project, where *Edit, then approve* is. *Preview* shows the constitution or paragraph read-only under its row; *Edit* opens an inline text box, kept on the card and sent with the approval (saved as a new version of the kit document). Each `<fill in>` left is listed under its row ("2 to fill in: Mission, Private data", by the label before its colon or the nearest heading), not hidden; approving with them leaves a visible gap in the repo file. With no notes proposal, the row says so ("None proposed: the project keeps its own notes").
  - **Existing mode** adds a row, "Reconciliation    GF-140 · moves to Ready when you approve" (linked), and rows the agent didn't propose because the project has its own read ".specify/memory/constitution.md · the project's own; none proposed".
  - ***Approve and install*** (primary) approves the notes proposal ("proposed by claude · approved by you"), records the mode, the kit date and the constitution path, moves the reconciliation ticket to Ready as you, and opens the Install dialog prefilled with the seeds (§6.7b). *Approve without installing* does the same without the dialog. The approval is not undoable (one toast, no Undo). After approval the rows stay for reference, the edit buttons go, and a line says "You approved the kit on Nov 29 (fresh project)." with *Install the kit*, which opens the dialog with the seeds again.
  - *Mark reviewed* stays separate: it is about the imported work, never approves the kit, and the card leaves when it's done.

### 6.7e Trust mode and connecting (decision 32)
- **Settings → Connections:** a "Security" line says "Local trust: anything on this computer can use Docket. Turn on protected mode to require an unlock and an agent token", with how to turn it on (the setting, then restart). *Lock this browser*, *Rotate owner key* and *Reveal token* appear only in protected mode.
- **The Install dialog** lists the connection files it will write, and says "Then open Claude Code (or Codex) in this repo and approve Docket when it asks."
- **Activity** shows owner actions made by a script as "owner (script: <user agent>)".

### 6.7f Updates (DKT-100; BUILD_SPEC §5.50)

Updating Docket from its UI. Docket only records the owner's request and shows the host updater's reports; the updater on this computer does the work. Everything here reads one query, `GET /api/updater` (query family `updater`), refreshed by the `update.*` events and polled every 2 s while an attempt runs (stage reports raise no event).

- **Version indicator** (sidebar below Health, `data-version-indicator`): shows the running Docket version from bootstrap while the updater query loads, then its current status. Its second line says *Up to date*, *Update to <version>*, *Waiting to update to <version>*, *Updating to <version>…*, or the failed outcome in words; if the query fails it says *Update status unavailable*. Available, waiting, running and unacknowledged failure states have a visible dot and corresponding tone; the failed outcome stays until acknowledged (FR-026). It is absent on the first-run and locked screens. The top Update banner is removed.
- **Installation popup** (`role="dialog"`, `data-version-popup`): opens from the indicator with focus inside, traps Tab, closes on Escape or outside click and returns focus to the indicator. It shows running and newest versions, *What's new* (release notes in a new tab), updater connection and last seen time or numbered install/start steps, the last attempt and its outcome, and *Settings → Updates* for full history. *Update…* follows the same blocker rules as the Updates card and opens the existing confirm dialog. *Show progress* or *Details and acknowledge* opens the existing progress view. At the collapsed sidebar breakpoint, the icon and state dot remain visible, the full version and state remain in the button's accessible name, and the popup opens beside the rail.
- **Updates card** (Settings, first under Connections; `data-card="updates"`, heading "Updates"):
  - **Running version** and **Newest version** (with *What's new*), or "Docket is up to date.";
  - **Updater:** a chip and one sentence: Connected (last seen, updater version, host), Not connected ("The updater on this computer hasn't reported in the last 3 minutes."), or Not installed (no report ever), with numbered steps to install or start it (`tools/docket-deploy`, the same way as docket-sync) while it isn't connected;
  - **Last check:** when the updater last looked for releases, and "Couldn't check: <code>" when it failed;
  - **Last attempt:** version, requested and finished times, and the outcome as a chip (Updated, Held, Rolled back, Rollback failed), with *Details* (the progress view);
  - **Update history:** every attempt, newest first, with source and target versions, requester, request time and outcome chip. Each row expands to show every ordered stage, its result and detail; the attempt history has no cap.
  - *Update…* (primary), disabled with its reason as visible text, not only a tooltip, when no updater is connected, an attempt runs, a request waits, or nothing newer is available. When the newest release names a `min_updater` higher than the connected updater, the button stays disabled and the card shows the command that updates the updater.
  - **A waiting request:** "Waiting for the updater to start the update to <version>." with *Cancel request*; an expired one reads "The updater didn't start the update to <version> within 10 minutes. Nothing changed." with *Dismiss* (cancel).
- **Confirm dialog** (`role="dialog"`, titled "Update Docket to <version>?"):
  - the version, *What's new*, and the stages that will run as a short ordered list: wait for quiet (when chosen), check the release, back up, prove it on a copy, swap, check it's healthy, roll back if it isn't;
  - **Runs in flight:** with open runs, "n agents are working" and the list (ticket ID, title, agent label; "and n more" past 50), then two radios: **Update when quiet** (default): "Waits until no agent is working, up to 30 minutes. If they're still busy, nothing changes." and **Update now**: "Agents working now see Docket unavailable for about a minute, then continue with the same run." Parked runs are counted in one line, "n parked runs are kept." With no open runs, the radios are not shown and `when` is `quiet`;
  - "Docket restarts during the update. Writes made in the last couple of minutes can be lost if it has to roll back.";
  - *Cancel* (focused) and *Update*. *Update* sends `POST /api/updater/request`; while sending it shows a spinner but stays enabled and focusable, so focus stays in the dialog. A refusal shows its message in the dialog (`role="alert"`).
- **Progress view** (`data-view="update-progress"`, a dialog opened from the popup or card, and reopened after a reload while an attempt runs):
  - the stages as a list, each with its state as text and icon (Waiting, Running, Passed, Failed, Skipped, Held) and its detail; the running stage is announced through a polite live region;
  - during `swap` and `readback`: "Docket is restarting. This page reconnects when it's back.", waiting on `/readyz` with the same poll, never an error state;
  - **Outcome:** Updated ("Docket is now <version>."), Held ("Nothing changed: <reason>."), Rolled back ("The update failed at <stage>: <reason>. Docket is back on <previous version> with the backup from <time>. Changes made after <time> were lost."), or Rollback failed (the stage, the reason, and the recovery steps from the report, in `--bad`). It lists the runs the restart ended, and "Parked runs were kept" or not;
  - *Acknowledge* on a failed outcome sends `POST /api/updater/acknowledge` and clears the indicator's failure state.
- **Activity** shows "Update to <version> requested (when quiet)" with the owner, "Update to <version> canceled", and the outcome line as Docket (system).
- **Accessibility:** both themes and the collapsed rail pass axe; the indicator's accessible name contains its visible version and state, popup focus stays inside until closed, and outcome chips carry text, not colour alone.

### 6.7c Help (`/help`, `/help/:slug`, decision 29)
- **`/help`:** a searchable list of articles, each with its title and one-line summary, grouped as Getting started, Working with agents, Recovery, Planning and Operations.
- **An article:** the rendered Markdown, with "Related" links.
- **Contextual "?":** a small `IconButton` with an accessible name of "Help: <topic>", next to headings and states that have an article (Agents → Workspaces, run states, Problems rows, Settings cards, the packet screen). It opens the article in a side panel without leaving the screen, with *Open in Help* in the panel.
- **"Problems and what to do"** (decision 37): every Problems row, the "Agents are handling" line, proposal and shared-changes cards, and the item's problem banner open this one article: each kind, who acts, and what each button does.
- **The palette** lists matching articles under "Help".

### 6.7a Desktop notifications
Spec clarification, 2026-11-14 (FR-068).
- **Opt-in:**
  - the first time the owner opens Needs you after unlocking, a one-line callout above the Agents strip says "Get a desktop notification when something needs you." with *Turn on* (requests browser permission) and *Not now* (hides it; Settings keeps the switch);
  - the callout never shows again once either is chosen.
- **What notifies:** only new *for-you* events, arriving over the live stream:
  - **packet ready:** title "Handoff ready: RCP-12 Weekly planner drag-and-drop", body "2 things to verify · about 10 min";
  - **question asked:** title "codex asks on DOC-4", body the question, truncated to 120 characters;
  - **onboarding ready for review** (decision 31; B30): title "Onboarding ready: Gameflow", body "claude set it up · 12 created, 30 enriched · review it on Needs you"; a click opens Needs you.

  Nothing else notifies: no problems, decisions or agent activity.
- **Click:** focuses the Docket tab, or opens one, and goes to the packet or the item's question.
- **No duplicates:**
  - each event notifies once per browser: event IDs are recorded in `localStorage`, and one tab per browser claims the job;
  - events that were already for-you when the page loaded never notify;
  - a burst notifies per item, not per event; with several questions on (DKT-659), per entry: questions on an epic and its tickets within 30 seconds notify once, for the first.
- **Tab title:** always `(N) Docket`, where N is the for-you count, or `Docket` when it's zero. This works even with notifications off.
- **Privacy:** notifications are generated in the browser from the live stream. Nothing is sent to any outside service.

### 6.8 Unlock (`/unlock`, protected mode only; decision 32)
A centred card on the page background:
- logo, h1 "Unlock Docket";
- the line "Paste the owner key. Get it with: `docker compose exec docket docket owner-key`";
- a password input, then *Unlock* (primary);
- error: "That key didn't match." inline under the input.

On success, go to the page that was requested.

### 6.9 Dialogs
- **Quick capture (+ New item):**
  - fields: Title (required, focused), Type (Implementation default; Release is not offered: an epic releases on itself, DKT-151), Project (the current scope, else the first project), Epic (optional; prefilled and fixed when opened from *+ New item in this epic*), Notes;
  - *Create* puts the item in Inbox and opens it. From an epic, you stay on the epic and get a toast "RCP-31 added to Pantry";
  - empty title: toast "Give it a title" and focus the title.
- **Command palette:** an input "Search items, IDs, labels or views…", then grouped results. The "Go to" views are Needs you, Work, Timeline (Work), Agents, and Settings: projects and connections.
  - Item results show exact IDs first, including archived exact IDs. A bare number finds that number in every project, and a project key plus number accepts lower case or no hyphen. With a project selected, its matches precede other projects; with All projects, exact IDs sort by project key. After exact IDs, live matches precede archived ones; title matches carry more weight than description or outcome matches. The list shows at most three other matches per project. When more exist, a final **Show all N results** row expands the full ranked list in this palette. Arrow keys, Enter and Esc continue to work before and after expansion; expanding keeps focus in the search input. Changing the query collapses the list again.
  - **Sub-task keys** (B35): a key held in a work step's source (a Jira sub-task imported as a step) finds the parent item, with the step named: "STR-203 · step: Prove SVG admission… · <item title>", the key in the row's meta. Choosing it opens the item's Checklist with that step's dialog (`/items/STR-203?tab=checklist&step=<id>`). An item whose own ID or Jira key matches exactly still ranks first; among non-exact matches, live comes before archived, then step hits before text matches.
- **Document viewer:** title + version + "by · when", the preview (BUILD_SPEC §5.10), and *Download*. Its dialog is roughly 75vw on desktop, bounded to 640–1280px and the viewport's 16px side gutters. On narrow screens and at 200% zoom it shrinks to the available width; header, footer and previews stay within the viewport without adding page-level horizontal scrolling.
- **Checklist history:** each plan version, with its reason, author and time, and the steps added, removed or changed.

### 6.10 Chats (DKT-307)

**Readability (DKT-544, DKT-693).** Agent replies display safe Markdown for emphasis, lists, code and links, preserving a single line break; remote images and raw HTML do not load. Owner messages keep their exact text and line breaks in boxes. Agent replies are plain text without a box. A finished turn has one keyboard-expandable quiet line for its role, duration and time; it opens to show every trigger, known tool-use line in stored order, agent, model, tokens and cost. Only known tool-use lines are folded; unknown lines stay visible. Switches, waits, failures, interrupted replies, role changes and open forms stay outside. Settled records are quiet linked lines, with Undone, Replaced, Answered or Withdrawn read from the current record. Open questions and planning forms stand out with their existing actions. The agent picker shows the project's working default when the chat has no explicit selection, while keeping other working agents selectable.

The approved visual reference is DKT-693 `chat-prototype.html` with `chat-look-rules.md`; the rules document wins where they differ. The chat is a Docket view of stored messages, turns and linked records (BUILD_SPEC §5.74). Use `@assistant-ui/react` unstyled thread, message and composer primitives with Docket kit components and tokens only. A project has one Advisor chat; an epic has one Chat tab; ticket pages have no chat. Chat UI works at 1440 × 900 and passes axe in both themes. Streaming uses the existing live stream to update only the affected chat query. No chat question, reply or unread state itself adds a red owner badge; an actual open owner question still appears in Needs you.

**Epic Chat tab.** The epic page tabs include Map, Chat, Details, Release and Activity. During Planning, Start planning opens Chat and shows the planner's first turn (“Start planning”); the planner reads the epic and may write documents and put the existing outcomes and approval forms into chat cards. During Build the same chat addresses the producer and shows wake triggers such as finished tickets and answered child questions. Its roll-up has one “Chat · n new replies” line linking to the tab, and the tab has a small unread dot with screen-reader text. Both count agent replies since this owner last opened the chat and clear when it opens; the dot uses the kit's information colour, not an attention colour. When the epic becomes Done or Canceled, the chat stays readable and its composer is disabled until the epic is reopened. A phase/lead change is a Docket line in the conversation.

The epic chat header names the role (“Chat with the planner” or “Chat with the producer”) and says “Plans and runs this epic.” It has a kit segmented Narrow / Full width switch. Narrow is the default centred reading column of at most 820 px; Full width follows the window without a text cap. The composer matches the conversation width. This browser's choice applies to every epic chat. The header has “Runs on” with the same working-agent choices and, only when known, quiet “About $<estimate> so far” beside it. Idle has no status line. A running turn shows “<role> is working”, elapsed time from its saved start, and its latest stored tool line when there is one; the growing reply is above that line. A finished turn's folded line holds the role saved for that turn (older turns use the chat role), duration, local time, all trigger words for batched events, stored tool lines in order, agent, model, tokens and reported cost. Unknown or malformed triggers read “Started by Docket.” Docket lines for switches, waits, failures, interrupted replies and lead changes always remain visible. Decision, question, owner step, document, item and link records are quiet linked lines, except open questions and planning forms, which stand out with Answer, Confirm outcomes, Approve planning set or Request changes. Decisions retain Undo and Confirm. The epic's own item and internal `brief-run_…` documents add no line. A message link into a folded line opens it and locates the message. Load the latest 50 messages first and offer “Show earlier messages”; earlier and more records remain available as quiet lines. The message log is labelled, focusable and politely live, and has “Go to latest” only while scrolled up; new content does not move focus or pull the reader down.

The composer has a screen-reader label “Message the planner/producer”, visible placeholder “Write a message to the planner/producer” and Send action; Enter sends, while Shift+Enter makes a new line. The epic Chat tab keeps the composer in the 1440 × 900 viewport, including when a long header and full ticket roll-up push the tabs down; the header scrolls away on opening Chat when needed, and the keyboard-focusable message list scrolls inside the chat. A running turn shows its growing reply and a Stop action. The message box keeps its text until the server has the message. Messages sent from two tabs appear in stored order, with one active turn per chat. An owner message offers Undo only while its turn is queued; a successful Undo removes it from the list and puts its exact text above any current draft, while a too-late refusal leaves the draft intact and explains why. A reply that resumes after a browser or Docket restart displays its stored text, not a second copy.

DKT-760 adds Attach, paste and drop to that composer on both chat surfaces. It accepts at most ten files of 10 MB each: png, jpg, jpeg, gif, webp, pdf, md, txt, log, json, yaml, yml, csv, ts, tsx, js, mjs, cjs, css, html, sql, sh, ps1, py, toml and xml. A queued reply accepts at most 100 MB across its messages, including the original files on Retry; when full, the owner can send more files after that reply starts. The composer keeps text and files after this refusal and shows the server's wait message. Each chosen file is a removable chip; one or more files allow a files-only Send. The composer says “This file goes only to <agent>.” or “These files go only to <agent>.” A refused file uses the exact prototype wording and names the file. Sent pictures show thumbnails opening a keyboard-closeable Picture dialog; PDFs and text show file chips. Undo of a waiting message restores both text and files. The approved visual reference is the DKT-307 owner-review-1 prototype's Adding files, Sent files and Files refused states.

**Mentions (DKT-761, DKT-784).** Typing `@` or choosing Mention opens one listbox above the composer, with Files, Tickets and Documents together, as in the approved DKT-307 “Typing @” prototype. A query filters the project-scoped choices; show up to 5 tracked files, 3 tickets and 3 documents, with the prototype's headings, labels and “Nothing matches” message. Before a new chat prepares its own code folder, Files uses the newest completed file list from another chat in the project. With no completed project file list, the Files group is absent and a plain line explains why. Arrow keys move the active option, Enter, Tab or click inserts `@path`, `@ticket ID` or `@document name`, and Escape closes. The input exposes the listbox and active option to assistive technology. Sending transfers only the selected paths and IDs alongside the message, never file contents.

An unsent message stays in this browser tab for its own chat when the owner switches projects or epics, picks All projects, closes the Advisor, opens Memory, moves to another page or reloads. It never appears in another chat or sends merely because the owner leaves. The draft clears when the message is saved by Docket or the box is emptied, including when a send finishes after the owner has left the chat; a failed send keeps it. This also applies to an empty chat or one whose runner is unavailable. If browser storage is refused, typing and sending still work.

**Advisor panel.** The Advisor button is always in the header. When the page address or project selector names a project, it opens “Advisor · <project key>” beside the current page as before. With All projects selected on a page whose address names no project, including review and label pages, it opens a short project menu; choosing a project selects it and opens its Advisor. With just one project, it opens directly. With no projects, the button says that Advisor needs a project first. The button shows a small unread dot with accessible “new reply” text when any relevant project's Advisor has a new reply; the All projects menu marks each project with a new reply in words for screen readers. The menu follows the header's + New item menu, works with arrow keys, and closes with Escape returning focus to the Advisor button. The panel remains open when moving among pages of that project and has Chat and Memory tabs plus Close. Chat uses the same transcript, agent picker, states and composer without a width switch. It says “Knows the whole <project key> project. Use it any time, also while an epic's chat is working.” Examples such as “What needs me today?” or “File a bug for …” appear only in an empty chat. A filed item or other recorded act is a quiet linked line. Memory lists the project's versioned entries with source and date, and offers Edit and Add an entry; it explains that the advisor checks an entry against live Docket before relying on it. The owner may correct or remove an entry. The precise import interaction for an existing notes folder is left to DKT-431.

**Settings > Chats.** With a project selected, show that project's runner status and last-seen time, configured ACP agents with “Starts” and “Signed in” states and a bounded one-line plain reason on an unavailable agent's row, the selected default agent/model, ordered fallback controls, and Add an agent by its ACP start command. A signed-out row names the agent and shows its preset sign-in step, or a general line when none exists. The step is copyable display text; Docket never runs it. When the runner is absent, say the one copyable command from the checkout installs and starts it: `powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\docket-chats\manage.ps1 -Action Install`. Also show “On a usage limit” (next agent or wait), wakes per epic chat per hour (default 6), and agent access (“Full access in their own worktree” by default or “Read and Docket only”). The cost table shows week, advisor, epic chats, turns and estimated total. Explain at the table that list-price estimates on subscription use are usage estimates, not bills. No memory check or global turn limit control is shown. A missing runner or agent is named in words, not only by colour.

**States on both chat surfaces.** Idle shows no status words. During a turn, show “<role> is working,” elapsed time from the saved start when present, the partial text and Stop. When every configured fallback is at its usage limit, show “Waiting: <agents> are at their usage limits until <reset time>”; a Docket line records each switch and return. When the runner is stopped or absent, show “This chat can't run right now” and “Chats need the Docket runner on this PC. Your messages are kept and run when it starts,” with “How to start it”; sending remains possible. A new chat shows an empty prompt and “Runs on” picker of working agents, including agents whose sign-in state is unknown, with the project default preselected when one works. If no configured agent works, say which ACP agents are supported and how to add one in Settings > Chats; keep messages and run them once an agent works. A missing or signed-out tool gives a plain reason and the other working agents. A signed-out agent stays visible but disabled in the picker, with its copyable preset step or a general line. A failed sign-in turn names the agent and its step; the owner can choose a working agent and retry that turn once. The latest interrupted turn, including one stopped by the owner, shows Interrupted with one Retry; a newer waiting message or a retry removes that action. Retrying carries the first try's owner messages plus messages queued onto the retry before claim, and links new records to their source message. Done and Canceled epic chats offer neither Retry nor Undo. The precise messages for an unknown reset time and the final picker ordering are build-time copy choices.

---

## 7. States and interactions

| Element | State | Behaviour |
|---|---|---|
| Any owner mutation | pending | Optimistic update. On `conflict`: roll back, refetch, toast "Changed by codex just now. Showing the latest." |
| Any owner mutation | success | Toast: past-tense summary + *Undo* (6 s) where undo is supported (BUILD_SPEC §5.11) |
| Data from agents | arrives | SSE invalidates the affected queries. Lists update in place without moving focus. New For-you rows get a 1 s `--warn-soft` highlight (skipped under reduced motion). The agent bar updates in place too, and announces only a change of run state, politely. |
| Stream | disconnected > 10 s | A thin banner at the top of the view: "Reconnecting to the service…". After 60 s: "Service unreachable. Changes you make won't be saved." All write actions are disabled. |
| Buttons | hover / active / disabled | Hover `--panel-2` (primary: 8% darker); active 1px down; disabled 55% opacity with `cursor:not-allowed` |
| Section header | click / Enter / Space | Toggle collapse; the chevron rotates −90° when collapsed |
| Board card | click | Open the item (or the packet, for Review with a packet ready) |
| Map node | hover / focus | Highlight links, dim the others |
| Map canvas | drag on background | Pan. Clicks on nodes still open them; ignore drags under 4px |
| Answer box | Enter | New line. Ctrl+Enter sends |
| Add rows | Enter | Add (same as the button) |
| Palette | ↑↓ / Enter / Esc | Move / open / close |
| Global | `Ctrl K`, `/` | Open the palette (unless typing in a field) |

**Focus is kept across re-renders.** After any update, the same control (by stable key) keeps focus and its caret position.

---

## 8. Motion

| Element | Trigger | Animation | Duration | Easing |
|---|---|---|---|---|
| Toast | show/hide | fade + 8px rise | 200 ms | ease-out |
| Section chevron | toggle | rotate | 120 ms | ease |
| Live run dot | always | soft pulse (scale 1 → 1.35, opacity) | 1.6 s loop | ease-in-out |
| New For-you row | arrives | background highlight fade | 1 s | ease-out |
| Map zoom | − / + / Fit width | scale transform | 150 ms | ease-out |
| Roadmap end slot | a drag hovers it | border colour | 120 ms | ease |

All of these are off under `prefers-reduced-motion: reduce`.

---

## 9. Screens not prototyped

### 9.1 Burn-down and forecast (Work → Timeline)
- **Burn-down card**, above the timeline grid, scoped by the same Epic and Label filters, otherwise the project scope. A `Section` that **starts collapsed** to its one-line summary and opens on click; its state is remembered (§2):
  - h3 "Remaining effort", with the summary "n pts open · n not estimated · last 4 weeks · Forecast P50 Nov 24 – P85 Dec 3" (or "· no forecast yet");
  - **Chart:** 180px tall, full width.
    - X is days (last 28, plus forecast space to the P85 date); Y is points, starting at 0.
    - A `--violet` 2px step line shows remaining effort.
    - Scope additions are small `--warn` up-ticks with `title` "+3 pts: RCP-31 added".
    - A dashed `--ink-3` "Today" line.
    - When a forecast exists: a shaded `--info-soft` band from today to the P50 and P85 dates, with labels "P50 Nov 24" and "P85 Dec 3".
  - **Under the chart, one line:** "Forecast: P50 Nov 24 – P85 Dec 3 · 6.2 pts/wk over the last 4 weeks · n=11 · excludes 2 unestimated items". With no forecast: "No forecast yet: needs 8 completed items with effort (have 2)."
  - **Accessibility:** an sr-only summary sentence, and a *Show as table* toggle (date, remaining, change).
  - **Empty** (nothing estimated in scope): "No estimated work in this view. Agents set effort with update_item."
- **Days and time zone:** the chart's "Today" and the Timeline's red Now line both use the server's time zone (config `TZ`), which the Timeline response sends as `time_zone`, never the browser's, so they always agree on the day.
- **Forecast lane** at the bottom of the Timeline, per project in scope:
  - with a forecast: a hatched bar from P50 to P85 labelled "P50 Nov 24 – P85 Dec 3";
  - without one: the "No forecast yet…" line.

### 9.2 Jira import (Settings → Projects → *Import from Jira…*)
A dialog with three steps. A step indicator "1 Connect · 2 Review · 3 Import" sits at the top, and *Back* is available on step 2. Since B32 it also opens from the Welcome page (§6.0) and from New project's "What next" (§6.7d).

1. **Connect:**
   - fields: Jira site (`https://yoursite.atlassian.net`), Email, API token (password field, with "Used for this import only. Not saved."), Jira project key, and Import into (New project: key + name | Existing empty project);
   - **under the site (B32):** "Just the site: https://<yoursite>.atlassian.net, with no /jira and no path." Leaving the field normalises it: `https://` added if missing; paths (`/jira/…`, `/browse/…`), queries and trailing slashes dropped. The server normalises it again;
   - **under the token (B32):** a **"Which token?"** disclosure: *Use a personal API token* (link to id.atlassian.com → Security → API tokens, *Create API token*; it must belong to the email above); *Tokens with scopes work too* (give them `read:jira-work` and `read:jira-user`; Docket reaches Jira through `api.atlassian.com` for them); *Organization API keys don't work* (the keys from admin.atlassian.com are for Atlassian's admin APIs only and can't read Jira projects or work items). The link is underlined and opens in a new tab;
   - *Run dry run* (primary);
   - **errors inline (B32),** one `role="alert"` callout, the token field cleared:
     - "Site not found: check the URL (https://yoursite.atlassian.net).";
     - "That looks like an organization API key from admin.atlassian.com. Those can't read Jira. Create a personal API token at id.atlassian.com instead.";
     - "Wrong email or API token. The token must belong to <email>'s Atlassian account.";
     - "Signed in, but this account can't browse that project (or the token's scopes don't include reading Jira work items)." For a scoped token it adds "A scoped token needs the read:jira-work and read:jira-user scopes.";
     - "Project ABC not found or not visible to this account.";
     - (BUILD_SPEC §9 "Signing in" has the probe order that picks one);
   - while it runs: a progress line, "Reading 140 of 512 issues…", plus *Cancel*.
2. **Review report (B32 wording):**
   - **a legend** at the top: **Imported as is** (comes across unchanged), **Imported with changes** (what changes, and what isn't kept, is listed by reason below), **Skipped** (not imported, with the reason). The word "lossy" is never shown;
   - **summary tiles:** n issues, n as is, n with changes, n skipped, attachments size;
   - **the summary line:** "Imports 328 items and 57 checklist steps. Sub-tasks become checklist steps on their parent." (no steps part when there are none);
   - **Imported with changes,** grouped by reason, one row each: the count and what happens in bold ("42 sub-tasks → checklist steps on their parent"), opening to the issues (key, title, that issue's details), and under it what is kept and not ("Kept: title, done or not done, description and dates (in the step’s details), comments (in a note on the parent). Not kept: attachments, labels and links on sub-tasks (each one lists what it had)."; B34). The reasons and their lines come from BUILD_SPEC §9's mapping table. Then one line: fields Docket doesn't have (assignee, reporter, sprint, fix versions, components, other custom fields) aren't imported as fields, a sub-task's assignee is kept in its step's details, and *By field* counts them;
   - **Skipped,** grouped the same way (for example "1 sub-task whose parent isn't in this import");
   - **mapping table** (Jira → Docket, count, with-changes count; sub-task rows read "Checklist step on the parent"), and *By field* (mapped, skipped, with changes);
   - **Cycles found** (if any): "Imported as is. They'll show under Problems.";
   - **Fields used:** "Story points → customfield_10016", "Start date → not found";
   - *Download report (JSON)*;
   - *Import n items and m checklist steps* (primary; "Import n items" when there are no steps) and *Cancel*.
3. **Import:** a progress line ("Importing… / Downloading attachments 12 of 40"), then a result: "Imported 498 items into ABC. 3 attachments failed (listed). The report is saved in the project's documents." *Open project* switches the scope and goes to Work.

Owner-only. The token never appears again after step 1.

---

## 10. Content and edge cases

- **Long titles:** two lines on cards and map nodes, then an ellipsis; one line in tabs (200px), rows and breadcrumbs. The full title goes in `title`.
- **Long IDs and SHAs:** monospace, no wrapping.
- **Counts:** show "0" in a header (e.g. "Problems · 0") but hide zero-count filters (Archived, in Work's Filters menu) and zero tab counts.
- **Large boards** (70+ items): columns scroll vertically inside the view; no virtualization needed below 500 items. *Archive all* keeps Done short.
- **Many open tabs:** at most 8, with the oldest inactive one closed automatically.
- **Times:**
  - relative under 24 h ("40s", "47m", "16h");
  - "Nov 5" beyond that;
  - "Nov 6 10:42" in packet and audit contexts;
  - always local time;
  - the full ISO time goes in `title`.
- **Missing data:** no lead → nothing (not "Unclaimed"), except the agent bar's quiet "No agent on this" on an In progress item; no dates → "not set"; no outcome → "No outcome written yet."; no documents → "No documents yet. Planning docs (PRD, UX, TDD) and handoff packets appear here."
- **Imported items:** an "Imported from Jira" chip and the Jira key in search results.
- **Service errors:** API errors appear as the inline callout from §6. A validation error from a form shows next to the field.

---

## 11. Accessibility

Target: WCAG 2.1 AA, in both themes.

- **Contrast:** text ≥ 4.5:1, control borders and focus ≥ 3:1 (the tokens are pre-checked). Type squares: glyph ≥ 5.3:1, square against the page ≥ 4.8:1.
- **Semantics:**
  - cards and IDs are links (`<a>`), and actions are `<button>`;
  - map nodes are buttons;
  - section headers are buttons with `aria-expanded`;
  - view tabs follow the ARIA tabs pattern (`role=tablist/tab/tabpanel`, arrow keys, Home/End);
  - the item's agent bar is a region labelled "Lead agent"; the Needs you Agents strip is a `nav` labelled "Agents" whose counts are links;
  - verdicts are radio groups (`role=radiogroup`) labelled "Decision for item n";
  - the project menu uses `menuitemradio`;
  - Roadmap (§6.1f): the ordered list is an `ol` labelled "Committed epics in global order"; drag handles are named images; each row's moves are one menu button named "Move <ID>" (Alt+Up and Alt+Down on the focused row); moves announce the global position in a polite live region; no action is drag-only.
- **Dialogs:** `role=dialog`, `aria-modal`, labelled by the title. Focus is trapped, Esc closes, and focus returns to the trigger. Destructive dialogs focus Cancel first.
- **Live regions:** toasts use `role=status` (polite); the reconnecting banner uses `role=alert`.
- **Never colour alone:**
  - run states, review states, provenance and status always carry text;
  - attention dots have sr-only text ("packet ready", "stale run", "in a dependency cycle");
  - the priority bars have a title and sr text.
- **Labels:** every icon button has an `aria-label`. Inputs have visible or sr-only labels (for example "Note for the agent", "Your answer to codex").
- **Keyboard:** every action is reachable by keyboard. The map canvas is focusable and pans with the arrow keys. Skip-to-content is the first focusable element.
- **Reduced motion:** see §8.
- **Testing:** axe (via Playwright) finds no serious or critical violations on every screen in both themes; screen reader spot checks with NVDA on the packet decision flow.

---

## 12. Copy rules

- **Sentence case** everywhere; buttons are verbs that name the result ("Approve and close ticket", not "Submit").
- **Address the owner as "you"** and agents by their name ("codex reads it on its next query").
- **Don't explain the system in page chrome.** If a rule needs saying, say it at the point of action, in one sentence.
- **Use the terms:**

  | Use | Not |
  |---|---|
  | ticket or item | issue |
  | decision (a decision record) | ADR, memory |
  | your review (verdicts on a packet) | decision, in review contexts |
  | human review | owner gate |
  | handoff packet | review doc |
  | lead claim | assignment |
  | archive | acknowledge, hide |
