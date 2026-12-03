/**
 * Product copy for agents (constitution Principle IV; MCP_SPEC §2 and §5).
 *
 * The server instructions and every tool description are MCP_SPEC.md
 * verbatim, character for character. They change only together with
 * MCP_SPEC.md; the contract snapshot test reads the spec at test time and
 * fails on any drift. Shared contract file (tasks.md, Slice rules).
 */
import type { ToolName } from './mcp/tools.js';

/** MCP_SPEC §2: returned as `instructions` in the `initialize` result. */
export const SERVER_INSTRUCTIONS = [
  "Docket coordinates the owner's agent work. Use it to find work you may start, get its context, record your plan and progress, follow and record decisions, and hand finished work to the owner for review. It enforces claims, dependencies and review gates for you. The owner supervises in a web UI; keep entries short and factual.",
  '',
  'Workflow: Inbox → Planning → Ready → In progress → Review → Done.',
  '- Claim a Planning item only when it has no parent epic; this hosts its planning work. Other work starts when Ready (search_items filter "ready_to_start") or sent back ("resumable"). Claim it first; if held, pick another.',
  '- Then call get_context: one call that gathers the item, the decisions you must follow, the epic and label briefs, blockers and planning docs. Start with budget "small" and widen only if needed.',
  '- Follow active decision records. Owner decisions are authoritative; to challenge one, use ask_owner. Record decisions other agents must follow with publish_decision.',
  "- Planning belongs to the owner. You may draft planning documents (put_document) and move an item to Ready only when the Workflow notes' Ready authority lets you, after someone else's readiness check passes.",
  "- To change your instructions for a project, propose it with propose_agent_file_change; don't edit installed files directly.",
  '- To set up a new project or onboard a repo, call onboard_project and follow the guide it returns.',
  "- Your plan is the item's checklist, not new tickets: set_plan with one-line steps, update_step as you go. Split work into a new ticket only when a step needs its own blocker, owner or review.",
  '- Record what you verify yourself with set_checks. Record subagent work with log_subagent; say whether you observed it or are relaying it.',
  '- If the owner must verify something by hand, declare it with declare_human_review, ideally during Planning. The item cannot close while any human review item is undecided.',
  '- Report each commit for the item it belongs to (report_commit). When the work is built and your checks pass, hand off with submit_packet. If there is no human review, close it with set_status "done".',
  "- Decide technical, reversible choices yourself. If only the owner can decide, ask_owner in plain words for someone who hasn't seen this work, then stop; the answer arrives in get_item.",
  '- Pass run_id on every call while you are working; it keeps your claim alive and shows you as live. Call finish_run when you stop.',
  '- Say where your work lives: pass workspace (worktree path, branch, base) to claim_lead, push work in progress at every checklist step, and report_commit with pushed true.',
  '- If you must wait (on another item, the coordinator or a person), call park_run with what you are waiting on. Never just go quiet: a silent run looks stale and loses its claim; a parked run keeps it.',
  '- Coordinators: get_digest replaces a round of reads. To wait, run the installed docket-wait script, which costs no tokens until something changes; never poll in a sleep loop.',
  '- Declare long-lived things you start (dev servers, sessions, containers) with heartbeat resources_started, and release them before finish_run. Coordinators: after a crash or restart, start with recovery_report, and never prune a workspace it lists as in use or at risk.',
  "- After any pause, call get_item: it delivers the owner's notes, answers and review decisions, each once.",
  '- Send only what changes. update_item, set_plan and set_checks patch: whatever you leave out stays as it is. Use get_item view "summary" when you only need status.',
  '',
  'Errors are structured (code: validation | conflict | not_found | forbidden | unavailable | internal | seam_conflict | not_declared | lease_held | design_review | project_paused | epic_not_ready | release_gates | producer_cannot_lead | review_item_protected | acceptance_protected | ready_owner_only | readiness_unchecked | takeover_risky | takeover_needs_triage). On conflict, read the current state in the error and retry only if your change still makes sense.',
].join('\n');

/** MCP_SPEC §5: the exact `description` registered for each tool. */
export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  whoami:
    'Check your connection: how the server identifies you, limits and server time. Call once at session start.',
  list_projects: 'List projects with item counts and keys.',
  search_items:
    'Find items. Filters: ready_to_start (what you may start), resumable (resume it), blocked, waiting_for_review, mine, deferred_review. Combine with project, status, type, label, epic or text.',
  get_item:
    "Get an item; deliver notes and answers once. Read planning text with document_name and document_offset; view 'summary' for status only.",
  get_context:
    "Everything needed to work on an item: outcome, acceptance, decisions to follow, briefs, blockers, workflow notes, planning documents, the last review's notes. Sized to a budget. Read-only.",
  dependency_subgraph:
    'Show what blocks an item and what it blocks, with status and planned dates. delay_days shows what a slip would push.',
  deferred_reviews:
    'List human review checks the owner deferred, with any follow-up ticket. For cleanup.',
  get_changes:
    'Read changes since a cursor; without one, returns the latest cursor. To wait, run the installed docket-wait script (no tokens), or pass wait_s (≤ 45). Never poll in a sleep loop.',
  get_digest:
    'One compact snapshot for coordinators: what to start next, bottlenecks, runs, blockers, producer notes, what waits on the owner, problems, leases and the change cursor. Pass cursor for changes only. Read-only.',
  create_item:
    "Create an item in Inbox or Planning. Pass outcome_md, acceptance and shared (part keys or 'none'), or it Needs shaping. To split: split_from with 1-based acceptance positions. An agent's ticket in a started epic lands in Inbox.",
  update_item:
    "Edit an item's fields; pass expected_version. Status: set_status; plan: set_plan. known_gaps: what implementation will settle. producer: record yourself on an Epic. move_acceptance: move lines set at Ready. midflight_reason, midflight_note: why it joined a started epic. postmortem: an Epic's, at its Release.",
  set_status:
    'Move an item. Docket enforces allowed moves and gates (not_declared, design_review, release_gates, ready_owner_only, readiness_unchecked). Closing as done: pass changed_files and branch. Hand off for review with submit_packet. Details: docket-worker reference status-moves.',
  link_items:
    "Link items: 'blocks' or 'relates'. Give a reason for relates; optional for blocks. satisfied_when: done, merged or verified. Calling again updates; cycles fail.",
  unlink_items: 'Remove a link between two items.',
  upsert_label:
    'Create a label or update its brief: an initiative across epics, with its shared decisions.',
  claim_lead:
    "Claim an item as its lead before working. Pass workspace, branch, brief and docket-check's output as instructions. Returns run_id: pass it on every call. Errors: conflict, seam_conflict, design_review, producer_cannot_lead: take other work.",
  release_lead:
    'Give up the lead without finishing; pass exit. The item returns to Ready with your plan; under a producer it waits for the next worker unless you pass release_story. Producers: take_over frees your epic ticket from a stale holder; follow any refusal.',
  start_run:
    'Start a child run under your lead run for a subagent with its own Docket connection; it passes the child run_id. Without a connection, use log_subagent.',
  recover_run_session:
    "Rebind a run's MCP session with its prior private ID and a new live stream; never resumes it.",
  heartbeat:
    "Say what you're doing: step, workspace, resources, phase. Waiting on CI, review or a handoff: pass phase and check_in_minutes, which name the wait but never keep you live. Any call with run_id does that.",
  finish_run:
    "End your run: 'finished', or 'failed' with an error; exit: complete, or partial with what's left. Hand off or close the item first. Details: docket-worker reference exit-reports.",
  park_run:
    'Park when the work itself stops (another item, the coordinator, a person), not while CI runs. Keeps your claim; say what you wait on. Any write with your run_id resumes it. Details: docket-worker reference waiting.',
  update_run_status:
    "Coordinators: set a lead run's status, phase or wait, or report a verified Orca dispatch (dispatch_observation). No run_id; coordinator is your name. Never signals, resumes or releases the run. Details: docket-coordinator reference parked-workers.",
  set_plan:
    "Publish or revise your plan as one-line steps, with optional details and source. Patches: steps with an id update, others are added, remove lists what goes; mode 'replace' restates it.",
  update_step:
    "Update a step's state: current, done, or blocked or skipped with a note. details replaces its details (expected_details_version from get_step); on a Jira step, only add.",
  log_subagent:
    "Record what a subagent contributed, as a line under its step: provenance 'observed' or 'relayed'. Never creates a ticket.",
  set_checks:
    'Publish checks; after_review marks release work for after owner review. Patches like set_plan; owner checks stay.',
  update_check: "Update one check's state and evidence.",
  declare_human_review:
    'Declare what the owner must verify by hand before the item can close, one plain instruction each, early. For one PR across an epic, declare on the epic. Details: docket-review-packet.',
  update_human_review:
    "Edit or remove a human review item you declared. Items in an open packet are locked; owner-added and set-at-Ready items are the owner's: use move_to_check.",
  add_note:
    "Add a sentence or two to the item's activity: decisions, surprises, anything the owner should know. to: producer delivers it to the producer's digest. readiness: your readiness check's result (on an epic, tickets: those it covered).",
  put_document:
    'Store a document on an item or project; the same name makes a new version. content_text, or content_base64 up to 25 MB (larger: POST to /agent-upload, then pass document_version_id).',
  link_artifact:
    'Link external evidence: a PR, CI run, deployment, test report or URL. A link is evidence, never approval.',
  report_commit:
    'Report every commit for its item, and set pushed true once it is on the remote. A packet built from an older commit is marked out of date. clean: triage verified the lead worktree.',
  submit_packet:
    'Hand finished work to the owner for review once built, checked and every commit reported, with changed_files and branch. The owner must verify without asking you. No code: built_from_documents. Details: docket-review-packet.',
  get_review:
    "Read the owner's review decisions, round by round. 'changes' notes became steps or Bugs (result_ref); approved items stay approved; deferred items aren't verified.",
  ask_owner:
    'Ask a typed owner question. Return settled sources or covered grants. Bind answers to its run, coordinator, or exact no-claim session.',
  ack_question_relay: 'Acknowledge a recorded coordinator relay without reading its answer.',
  record_question_relay_attempt:
    'Relay client: record an idempotent attempt before sending an answer pointer.',
  list_grants: 'List current typed owner grants and provenance; prose is not authority.',
  reserve_grant_action:
    'Reserve one exact protected action before execution; uncertain outcomes hold the slot.',
  reconcile_grant_action:
    "Record the reserving run's receipt or uncertain outcome; expiry never permits retry.",
  record_delegated_choice:
    'Record a delegated choice by index and bounded reason under a current reservation.',
  publish_decision:
    'Record a decision other agents must follow, with a short rationale, scoped as narrowly as it applies. You may supersede agent decisions, never owner ones. Passing on an owner instruction: provenance relayed, with relayed_from.',
  set_decision_build:
    'Name the ticket that builds a decision; only the owner may change an owner decision.',
  list_decisions:
    "List a project's decision records, optionally for one scope; active only unless include_inactive.",
  withdraw_decision:
    'Withdraw an agent decision that no longer applies, or pass question_id to retract an outdated, unanswered question.',
  recovery_report:
    'After a crash or restart, or before pruning: interrupted, stale and parked runs, each workspace (in use, at risk or safe to prune) and resources left running; never prune one in use or at risk. Details: docket-coordinator reference crash-recovery.',
  get_agent_files:
    'Read the agent files (skills, references, AGENTS.md block) and Workflow notes a project uses, with version_id. Pass file for its text; propose changes from it, not your installed copy.',
  propose_agent_file_change:
    "Propose new content for an agent file or a project's Workflow notes, with a reason: the whole text and based_on_version_id from get_agent_files. Omit project for the default. The owner approves it.",
  onboard_project:
    'Set up a project or onboard a repo: creates it (pass name) or adopts it, and returns session_id, what it holds, the kit and the guide to follow. Pass idempotency_key.',
  finish_onboarding:
    'Finish an onboarding session (session_id from onboard_project) and hand it to the owner with a short summary, open questions and the kit. Then stop.',
  get_step:
    'Read one checklist step in full: text, state, source, details, history and subagent notes. Read-only.',
  apply_batch:
    'Run up to 100 writes in order, each a tool and its arguments; a failure doesn\'t undo the others. "$1" is the ID operation 1 wrote. Pass idempotency_key. Details: docket-planner reference batch-writes.',
  declare_shared_changes:
    'Declare the shared parts this item will change (add, change or remove, with a note), or none: true. Required before Ready; each call replaces it. design_impact pauses the item for the owner. Details: docket-worker reference shared-parts.',
  list_shared_parts:
    "List a project's shared parts and in-flight declarations (Ready, In progress or Review). Planning declarations are on their tickets. Includes paths, single-writer status and leases. Read-only.",
  take_lease:
    'Take the lease on a single-writer part before changing it; call again to renew. It lasts 2 hours. On lease_held, work on something else; never wait in a loop.',
  release_lease: 'Release your lease on a single-writer part as soon as your change is pushed.',
  propose_resolution:
    'Propose how to resolve a problem that needs the owner: split, rescope, reorder or other, with plan_md and reason. Pass problem (from get_context) or id. Details: docket-worker reference shared-parts.',
};

/**
 * One result-summary template per tool: the first line of its compact text
 * (MCP_SPEC §3.1). `{name}` placeholders are filled by `fillSummary`. For a
 * mutation this is the whole result: what changed and the new version.
 */
export const TOOL_SUMMARIES: Record<ToolName, string> = {
  whoami: 'Connected as {client} · session {session_id} · Docket {server_version} · {server_time}',
  list_projects: 'Projects: {count}',
  search_items: 'Items: {count}{more}',
  get_item: '{id} {title}',
  get_context: 'Context for {id} {title} · budget {budget}',
  dependency_subgraph: '{id} dependencies · {nodes} items · {edges} links',
  deferred_reviews: 'Deferred human review checks: {count}{more}',
  get_changes: 'Events: {count} · next_cursor {next_cursor}',
  get_digest: 'Digest {project} · cursor {cursor}{since}',
  create_item: 'Created {id} {title} · {status} · v{version}',
  update_item: 'Updated {id} · {changed} · v{version}',
  set_status: 'Moved {id} to {status} · v{version}',
  link_items: '{verb} {link_id} · {from} {type} {to}{rule} · {why}',
  unlink_items: 'Removed link {link}',
  upsert_label: 'Saved label {name} in {project}',
  claim_lead: 'Claimed {id} · run {run_id} · lease until {lease} · v{version}',
  release_lead: 'Released {id} · {status} · v{version}',
  start_run: 'Started child run {run_id} on {id}',
  recover_run_session: 'Recovered {role} session for {target_run_id}',
  heartbeat: 'Run {run_id} {run_state} · lease until {lease}{resources}',
  finish_run: 'Run {run_id} {run_state}',
  park_run: 'Parked run {run_id}{waiting} · {ready}',
  update_run_status: "Updated {id}'s run · {run_state} · by {by}{until}{ready}",
  set_plan: 'Plan v{plan_version} on {id} · {done}/{total} done',
  update_step: 'Step {step_id} {state} on {id}',
  log_subagent: 'Logged {provenance} {name} on {target}',
  set_checks: 'Checks on {id} · {pass}/{total} pass',
  update_check: 'Check {check_id} {state} on {id}',
  declare_human_review: 'Human review on {id} · {count} total',
  update_human_review: 'Human review on {id} · {count} total',
  add_note: 'Noted on {id} · {at}',
  put_document: 'Stored {name} v{version_no} · {document_version_id} · {size} bytes',
  link_artifact: 'Linked {kind} {label} on {id}',
  report_commit: 'Recorded {sha} on {id}{pushed}{stale}',
  submit_packet: 'Submitted {display_id} round {round} for {id} · {status} · v{version}',
  get_review: '{id} review rounds: {count}',
  ask_owner: 'Asked the owner on {id} · {question_id} · your run needs input',
  ack_question_relay: 'Coordinator acknowledged answer relay {question_id}',
  record_question_relay_attempt: 'Answer relay attempt {attempt_count} recorded',
  list_grants: 'Typed owner grants: {count}',
  reserve_grant_action: 'Reserved grant {grant_id} · {reservation_id} · {status}',
  reconcile_grant_action: 'Grant reservation {reservation_id} · {status}',
  record_delegated_choice: 'Recorded choice {choice_index} under grant {grant_id} v{grant_version}',
  publish_decision: 'Published {decision_id} {title} · {authority}',
  set_decision_build: 'Decision {decision_id} building ticket {building_ticket_id}',
  list_decisions: 'Decisions: {count}{more}',
  withdraw_decision: 'Withdrew {decision_id} {title}',
  recovery_report:
    'Recovery: {interrupted} interrupted · {stale} stale · {parked} parked · {workspaces} workspaces · {orphaned} orphaned resources{more}',
  get_agent_files: 'Agent files for {project}: {count}',
  propose_agent_file_change:
    'Proposed {file} change for {target} · {proposal_id} · pending owner approval',
  onboard_project:
    'Onboarding {key} {name} · {how} · session {session_id} · existing: {items} items, {jira_items} from Jira, {documents} documents',
  finish_onboarding:
    "Onboarding {session_id} ready for the owner's review · {created} created · {enriched} enriched · {documents} documents · {decisions} decisions · {proposals} proposals",
  get_step: '{step_id} {text} · {state} · on {id}{facts}',
  apply_batch: 'Batch: {applied} applied · {failed} failed · of {total}',
  declare_shared_changes: 'Declared {declared} on {id}{branch}{registered}{overlaps}',
  list_shared_parts: 'Shared parts in {project}: {count}',
  take_lease: 'Lease on {part} for {id} · until {until}{renewed}',
  release_lease: 'Released lease on {part} for {id}',
  propose_resolution:
    'Proposed {kind} for {target} · {resolution_id} · waiting for the owner{superseded}',
};

/**
 * MCP_SPEC §5.11: the prompts the server lists (`prompts/list`), with their
 * descriptions and arguments verbatim. The `onboard` prompt returns the
 * same guide as onboard_project, as a user message (decision 31).
 */
export const PROMPTS = [
  {
    name: 'onboard',
    description:
      'Onboard this repo into Docket: set up or adopt the project, then follow the onboarding guide.',
    arguments: [
      {
        name: 'project_key',
        description: 'Project key: 2–5 uppercase letters, like GF.',
        required: true,
      },
      {
        name: 'project_name',
        description: "The project's name, if it is new.",
        required: false,
      },
    ],
  },
] as const;
export type PromptName = (typeof PROMPTS)[number]['name'];

/** What the `onboard` prompt returns while the guide service is a stub (B29; B30 fills it). */
export const ONBOARD_PROMPT_STUB = 'Onboarding guide not available yet';

/** Fill a summary template. A missing (or non-scalar) value renders as `?`, so a gap is visible in tests. */
export function fillSummary(template: string, values: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = values[key];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '?';
  });
}
