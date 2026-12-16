/**
 * Limits and formats from MCP_SPEC §3 (IDs, Types, Pagination, Idempotency)
 * and the per-field limits in §5. Shared contract file (tasks.md, Slice rules).
 *
 * Where §5 names no limit for a field, the B3 resolution applies (listed in
 * the B3 PR): evidence and packet lines ≤ 500, estimate ≤ 40, URLs ≤ 2,000,
 * branch ≤ 200, artifact state ≤ 40.
 */
/**
 * Decision 44: how long a coordinator may park a run for it. Each park or
 * renewal is at most `max_minutes`, and its deadline at most `total_minutes`
 * after the run's last own signal, so a dead run can't hold its ticket.
 */
export const COORDINATOR_PARK = { max_minutes: 240, total_minutes: 1_440 } as const;

/**
 * DKT-134: the longest check-in a run may name. It never extends the lease
 * (default 60 minutes), so a check-in also has to fall before the lease ends.
 */
export const CHECK_IN = { max_minutes: 60 } as const;

/**
 * Decision 45: when a parked run's wait is flagged. `grace_minutes` of no real
 * activity keeps a flag quiet while someone shapes the blocker.
 * `repark_minutes` is how long a flag survives its run being out of its park,
 * so a short resume and re-park doesn't clear and raise it again.
 */
export const WAIT_FLAGS = {
  grace_minutes: 15,
  repark_minutes: 15,
  /** How far an uncleared blocker chain is followed to the item that can move. */
  chain_depth: 6,
  /** Blockers named on one wait card, and waiting runs listed on a blocker's context. */
  card_blockers: 3,
  context_waiters: 5,
} as const;

/**
 * Decision 47: the question contract's limits (MCP_SPEC §5.7). `note` is the
 * owner's optional note on a chosen option.
 */
export const QUESTION_FORM = {
  question: 200,
  context: 700,
  why_it_matters: 400,
  label: 80,
  option_text: 300,
  recommendation_reason: 300,
  details: 2_000,
  options_min: 2,
  options_max: 4,
  note: 1_000,
  /** DKT-647: the rule an answer sets, in one sentence. */
  rule: 300,
  /** DKT-666: each thing agreed in a talk, and how many. */
  agreed: 300,
  agreed_max: 10,
  /** DKT-648: one outcome in a list to confirm, and how many. */
  outcome: 1_000,
  outcomes_max: 20,
} as const;

export const TEXT_LIMITS = {
  title: 200,
  /** Step, check and human review item text. */
  step: 500,
  /** `note`, `outcome` and other summary lines. */
  note: 4_000,
  /** A stored question (older ones are this long) and the owner's free-text answer. */
  question: 2_000,
  /** `description_md`, `outcome_md`. */
  markdown: 20_000,
  brief_md: 10_000,
} as const;

export const LIMITS = {
  page_default: 25,
  page_max: 50,
  changes_default: 100,
  changes_max: 200,
  /**
   * Decision 40: the longest `get_changes` may hold a call. Below the shortest
   * client limit measured (Claude Code 2.1.326 drops an HTTP tool call at 60 s).
   */
  changes_wait_s: 45,
  /** Decision 40: the longest one `GET /agent/changes/wait` holds; docket-wait reconnects. */
  changes_wait_route_s: 300,
  /** Largest document accepted inline over MCP (25 MB). */
  document_mcp_bytes: 26_214_400,
  idempotency_key: 100,
  agent_label: 40,
  label_name: 40,
  decision_title: 120,
  decision_md: 4_000,
  rationale_md: 4_000,
  subagent_name: 60,
  subagent_outcome: 500,
  evidence: 500,
  run_summary: 500,
  run_error: 4_000,
  withdraw_reason: 500,
  commit_message: 200,
  document_name: 120,
  artifact_label: 120,
  artifact_state: 40,
  url: 2_000,
  branch: 200,
  estimate: 40,
  packet_line: 500,
  packet_how_max: 15,
  packet_gaps_max: 15,
  packet_checked_max: 30,
  plan_steps_max: 30,
  checks_max: 30,
  human_review_declare_max: 10,
  subgraph_depth_max: 5,
  // ---- Recovery (MCP_SPEC §3 "Workspaces, briefs and resources", §5.4, §5.9) ----
  /** `brief` text on claim_lead and start_run. */
  brief: 20_000,
  /** `external`: UTF-8 bytes of its JSON. */
  external_bytes: 2_048,
  resources_started_max: 10,
  resource_label: 120,
  park_reason: 500,
  // B5 resolutions (limits MCP_SPEC doesn't name; listed in the B5 PR):
  external_key: 40,
  workspace_host: 200,
  workspace_repo: 2_000,
  workspace_path: 1_000,
  orchestrator_name: 40,
  /** Decision 42: coordinators registered for one project. */
  coordinators_max: 10,
  locator_text: 200,
  release_note: 500,
  resources_released_max: 50,
  waiting_on_items_max: 20,
  // ---- Agent files (decision 30; MCP_SPEC §5.4 claim_lead.instructions, §5.10) ----
  /** A skill or the AGENTS.md block (BUILD_SPEC §4 agent_file_versions; B21). */
  agent_file_content: 50_000,
  /** Workflow notes (BUILD_SPEC §5.17). */
  workflow_md: 10_000,
  proposal_reason: 500,
  /** `claim_lead.instructions.files`: up to 60 reported files (20 until decision 66 made each skill reference a file). */
  instruction_files_max: 60,
  /** DKT-60 FR-305: `add_note.tickets`, the tickets an epic's readiness check covered. */
  readiness_tickets_max: 100,
  // ---- Onboarding (decision 31; MCP_SPEC §5.11; B29 resolutions) ----
  /** A project's name: `onboard_project.name` and `POST /api/projects`. */
  project_name: 100,
  /** `finish_onboarding.summary`. */
  onboarding_summary: 4_000,
  /** `finish_onboarding.questions`: up to 20, each at most 500 characters. */
  onboarding_questions_max: 20,
  onboarding_question: 500,
  /** DKT-60 FR-203: `finish_onboarding.kit` signals and inputs, and a repo path in them. */
  kit_signals_max: 40,
  kit_inputs_max: 60,
  kit_path: 300,
  /** A signal's kind (`constitution`, `spec_kit`, `role_skills`…) and an input's version or commit. */
  kit_kind: 40,
  // ---- Step details (decision 33; MCP_SPEC §5.12) ----
  /** `work_steps.details_md`: Markdown. */
  step_details: 10_000,
  /** `work_steps.source`, for example a Jira key. */
  step_source: 100,
  // ---- Shared changes (decision 36; MCP_SPEC §5.15; B38 resolutions) ----
  /** A shared part's key, kind prefix included (`model:Token`). */
  shared_part_key: 200,
  /** Path globs on a part: at most 20, each repo-relative, ≤ 300 characters. */
  shared_part_paths_max: 20,
  shared_part_path: 300,
  /** A part's note (the registry). */
  shared_part_note: 1_000,
  /** `declare_shared_changes.changes`: up to 50 entries, each note ≤ 500. */
  shared_changes_max: 50,
  shared_change_note: 500,
  /** Decision 39: which design, decision or acceptance criterion a change alters. */
  shared_design_note: 500,
  /** `declare_shared_changes.new_parts`: up to 20 parts registered in the same call. */
  shared_new_parts_max: 20,
  /** B41: an item's reported branches for the conflict radar (`declare_shared_changes.branches`). */
  item_branches_max: 10,
  /** `changed_files` on submit_packet and set_status: up to 2,000 repo-relative paths. */
  changed_files_max: 2_000,
  changed_file: 1_000,
  /** The owner's override reason for the Ready gate, and an overlap or hold decision note. */
  shared_decision_note: 1_000,
  /** get_context.shared: other in-flight declarations listed (BUILD_SPEC §5.21). */
  context_in_flight_max: 30,
  /** Decision 39: get_context.shared.outcomes, what Docket decided for this item's overlaps. */
  context_overlap_outcomes_max: 10,
  /** Decision 37 (`propose_resolution`): the plan (Markdown) and the reason. */
  resolution_plan: 10_000,
  resolution_reason: 1_000,
  /** The owner's note on a proposed resolution (*Go a different way* requires one). */
  resolution_note: 1_000,
  /** A problem's ID as `propose_resolution` and the owner's routes take it. */
  problem_id: 300,
  /** get_context: the newest proposed resolutions listed for the item (decision 37). */
  context_resolutions_max: 5,
  /** Upper bound for opaque identifiers and cursors (not a spec limit; a sanity bound). */
  id: 100,
  /** Lists in compact text truncate long text at this many characters (§3.1). */
  list_text: 200,
} as const;

/** Item IDs: `<PROJECT>-<n>` (§3 IDs). */
export const ITEM_ID_RE = /^[A-Z]{2,5}-[1-9][0-9]*$/;
/** Project keys: 2–5 uppercase letters. */
export const PROJECT_KEY_RE = /^[A-Z]{2,5}$/;
/** Label names: lowercase `a-z0-9-` (§5.3 upsert_label). */
export const LABEL_NAME_RE = /^[a-z0-9-]+$/;
/** Commit SHAs: 7–40 hex (§5.6 report_commit). */
export const SHA_RE = /^[0-9a-fA-F]{7,40}$/;
/** A sha256 in hex, either case (PowerShell's Get-FileHash prints uppercase; compared lowercased). */
export const SHA256_RE = /^[0-9a-fA-F]{64}$/;
/** An installed agent file: `agents_block` or `skill:<name>` (B21). */
export const INSTALLED_FILE_KEY_RE = /^(agents_block|skill:[a-z0-9-]{1,60})$/;
/** An agent file or the Workflow notes, as get_agent_files and propose_agent_file_change name them (B26). */
export const AGENT_FILE_TARGET_RE = /^(agents_block|workflow|skill:[a-z0-9-]{1,60})$/;
/** A project colour: `#rrggbb` (B29). */
export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
/** Dates: `YYYY-MM-DD` (§3 Types). */
export const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** ULID-prefixed object kinds (§3 IDs). */
export const ID_PREFIXES = {
  work_step: 'wst_',
  check: 'chk_',
  human_review: 'hr_',
  run: 'run_',
  question: 'q_',
  link: 'lnk_',
  document: 'doc_',
  document_version: 'dv_',
  packet: 'pkt_',
  decision: 'dec_',
  planning_approval: 'pap_',
  resource: 'rsc_',
  agent_file_proposal: 'afp_',
  onboarding_session: 'onb_',
  /** Decision 36 (MCP_SPEC §5.15): a registered shared part, an overlap, a lease, a hold, a finding. */
  shared_part: 'spt_',
  part_overlap: 'pov_',
  part_lease: 'pls_',
  undeclared_hold: 'udh_',
  radar_finding: 'rdf_',
  /** Decision 37 (MCP_SPEC §5.16): an agent's proposed resolution of a problem. */
  resolution: 'prs_',
  /** Decision 39: the owner's review of a declared change to an approved design. */
  design_review: 'drv_',
} as const;
