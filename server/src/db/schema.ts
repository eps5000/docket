/**
 * The database schema: every table in BUILD_SPEC §4. This is a shared
 * contract file (tasks.md, Slice rules): change it only in a "contract:" PR,
 * together with a new migration.
 *
 * Conventions (BUILD_SPEC §4, data-model.md):
 * - every row has `id`, `created_at` and `updated_at` (UTC ISO-8601 text).
 *   Exceptions: `events` is keyed by `seq` (the change cursor) and stamped
 *   with `at`, being append-only; `settings` is keyed by `key`.
 * - mutable entities carry an integer `version`, starting at 1 and
 *   incremented on every change (A07). The write path bumps it.
 * - JSON columns hold canonical JSON text.
 * - limits and enums are CHECK constraints, so no adapter can bypass them.
 *
 * `search_fts` (FTS5) and its sync triggers are not expressible in Drizzle;
 * they live in the hand-written migration 0001_search_fts.sql.
 */
import {
  BRANCH_RULES,
  AGENT_FILE_LAYERS,
  AGENT_SETUP_LIMITS,
  AGENTS_BLOCK_KEY,
  WAIT_SCRIPT_KEYS,
  ONBOARDING_GUIDE_KEY,
  INSTALL_CLIENTS,
  INSTALL_METHODS,
  INSTALL_TARGET_KINDS,
  INSTRUCTION_REPORT_SOURCES,
  PROPOSAL_STATES,
  DRIFT_CHANGES,
  DRIFT_STATES,
  ONBOARDING_STATES,
  WORKFLOW_KEY,
  ARTIFACT_KINDS,
  CHECK_STATES,
  CLOSED_BY,
  DECISION_AUTHORITIES,
  DECISION_SCOPE_KINDS,
  DOC_KINDS,
  END_REASONS,
  HR_ITEM_KINDS,
  HUMAN_REVIEW_STATES,
  ITEM_TYPES,
  LINK_TYPES,
  PACKET_STATES,
  PROVENANCES,
  REVIEW_FOLLOW,
  REVIEW_INTO,
  RESOURCE_KINDS,
  REGISTER_KINDS,
  REGISTER_STATES,
  REGISTER_CUSTODY,
  REVIEW_KINDS,
  SATISFIED_WHEN,
  SIGNAL_KINDS,
  STATUSES,
  STORED_RUN_STATES,
  SUBAGENT_PROVENANCES,
  WORK_STEP_STATES,
  ACTOR_KINDS,
  LEASE_END_REASONS,
  LIMITS,
  DESIGN_REVIEW_STATES,
  OVERLAP_STATES,
  SHARED_CHANGES,
  SHARED_PART_KINDS,
  UNDECLARED_HOLD_STATES,
  UNDECLARED_HOLD_VIA,
  RESOLUTION_KINDS,
  RESOLUTION_STATES,
  REVIEW_MOVE_STATES,
  USAGE_CLIENTS,
  USAGE_LINKS,
  QUESTION_REACHES,
} from '@docket/shared';
import { sql, type SQL } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// ---- Limits (data-model.md "Validation"; MCP_SPEC §3 Types) ----

/** Item title: ≤ 200 characters. */
export const TITLE_MAX = 200;
/** Markdown fields (`description_md`, `outcome_md`): ≤ 20,000 characters. */
export const MARKDOWN_MAX = 20_000;
/** Label brief (`brief_md`): ≤ 10,000 characters (MCP_SPEC §3). */
export const BRIEF_MAX = 10_000;
/** Work step, agent check, human review item and acceptance criterion text: ≤ 500. */
export const STEP_TEXT_MAX = 500;
/** Notes and summary lines: ≤ 4,000 (MCP_SPEC §3). */
export const NOTE_MAX = 4_000;
/** Question text: ≤ 2,000 (FR-022). */
export const QUESTION_MAX = 2_000;
/** Subagent log: name ≤ 60, outcome ≤ 500 (FR-018). */
export const SUBAGENT_NAME_MAX = 60;
export const SUBAGENT_OUTCOME_MAX = 500;
/** Priority 1–3 (1 is high). */
export const PRIORITY_MIN = 1;
export const PRIORITY_MAX = 3;
/** Project key: 2–5 uppercase letters. */
export const PROJECT_KEY_MIN = 2;
export const PROJECT_KEY_MAX = 5;
/** Label name: `a-z0-9-`, ≤ 40. */
export const LABEL_NAME_MAX = 40;
/** Decision record: title ≤ 120, decision ≤ 4,000 (BUILD_SPEC §5.14). */
export const DECISION_TITLE_MAX = 120;
export const DECISION_MD_MAX = 4_000;
/** DKT-60 FR-112: an epic's recorded producer, an agent label (MCP_SPEC §3 `agent_label`). */
export const PRODUCER_MAX = LIMITS.agent_label;
/** Recovery (BUILD_SPEC §5.16): `runs.external` ≤ 2 KB of JSON; resource label ≤ 120. */
export const EXTERNAL_MAX_BYTES = 2_048;
export const RESOURCE_LABEL_MAX = 120;

// ---- DKT-60 slices 2-4 (migration 0038) ----
// The value lists the database checks. The tool contracts (DKT-73) hold the
// same lists in `@docket/shared`; a test pins them equal once both exist.

/** FR-207: how a project came onto Docket's default workflow, recorded at kit approval. */
export const WORKFLOW_MODES = ['fresh', 'existing'] as const;
/** FR-201: the bundled templates, editable as the default, never installed, drifted or proposed. */
export const TEMPLATE_KEYS = [
  'template:workflow',
  'template:constitution',
  'template:agents-paragraph',
  'template:reconciliation',
] as const;
/** FR-305: a readiness check's result. */
export const READINESS_RESULTS = ['pass', 'gaps'] as const;
/** FR-401: why a ticket joined its epic after the epic started (feedback-loop §1). */
export const MIDFLIGHT_REASONS = [
  'known_gap',
  'new_scope',
  'external',
  'planning_miss',
  'defect',
] as const;
/** FR-403: where a lesson's problem started (feedback-loop §2). */
export const LESSON_CAUSE_STEPS = [
  'spec',
  'clarify',
  'plan',
  'breakdown',
  'readiness_check',
  'implementation',
  'review',
  'release',
  'coordination',
  'other',
] as const;
/** FR-403: `note` is kept on the postmortem; `project` became a proposal for the project. */
export const LESSON_ROUTES = ['note', 'project'] as const;
/** FR-406: how a decision record came about; `relayed` is an agent relaying the owner. */
export const DECISION_PROVENANCES = ['agent', 'relayed'] as const;
/**
 * FR-205, FR-209: a notes version's default, stored as its label, "Docket
 * default X" (X up to 20 characters), as `notesDefaultVersion` in
 * `@docket/shared` reads it from a "Workflow (Docket default X)" title line.
 */
export const DEFAULT_VERSION_MAX = 35;
/** FR-207: a constitution path in the repo (as an install path). */
export const CONSTITUTION_PATH_MAX = AGENT_SETUP_LIMITS.install_path;
/** FR-401: the one-sentence mid-flight note. */
export const MIDFLIGHT_NOTE_MAX = STEP_TEXT_MAX;
/** FR-406: who said it, when and where. */
export const RELAYED_FROM_MAX = 200;
/** FR-403: a lesson is 1-2 sentences; an epic keeps at most 5. */
export const LESSON_TEXT_MAX = 400;
export const LESSONS_MAX = 5;

// ---- CHECK helpers (literals only: CHECK constraints cannot take parameters) ----

const quote = (v: string | number) => (typeof v === 'number' ? String(v) : `'${v}'`);
const oneOf = (column: string, values: readonly (string | number)[]): SQL =>
  sql.raw(`"${column}" IN (${values.map(quote).join(', ')})`);
/** A nullable enum column: NULL, or one of `values`. */
const nullOrOneOf = (column: string, values: readonly (string | number)[]): SQL =>
  sql.raw(`"${column}" IS NULL OR "${column}" IN (${values.map(quote).join(', ')})`);
const maxLen = (column: string, max: number): SQL => sql.raw(`length("${column}") <= ${max}`);
const lenBetween = (column: string, min: number, max: number): SQL =>
  sql.raw(`length("${column}") BETWEEN ${min} AND ${max}`);

// ---- Shared columns ----

const id = () => text('id').primaryKey();
const timestamps = {
  created_at: text('created_at').notNull(),
  updated_at: text('updated_at').notNull(),
};
const version = () => integer('version').notNull().default(1);
const itemRef = (name: string) =>
  text(name)
    .notNull()
    .references((): AnySQLiteColumn => items.id, { onDelete: 'cascade' });

// ---- Tables ----

export const projects = sqliteTable(
  'projects',
  {
    id: id(),
    key: text('key').notNull().unique(),
    name: text('name').notNull(),
    short_name: text('short_name').notNull(),
    color: text('color').notNull(),
    next_seq: integer('next_seq').notNull().default(1),
    default_satisfied_when: text('default_satisfied_when', { enum: SATISFIED_WHEN })
      .notNull()
      .default('done'),
    deleted_at: text('deleted_at'),
    /**
     * The agent that created it through onboard_project (`claude · orca-w3`);
     * null when the owner, the seed or a Jira import did (decision 31; B29).
     */
    created_by: text('created_by'),
    /** Decision 42: coordinators the owner registered for `update_run_status`, as a JSON array. */
    coordinators: text('coordinators'),
    /**
     * The conflict radar (decision 36; BUILD_SPEC §5.21): the repository
     * folder inside `DOCKET_PUSH_ROOT` (null: radar off), its main branch,
     * and the last run. No CHECKs, so the migration needs no rebuild; the
     * route schemas hold the limits.
     */
    repo_path: text('repo_path'),
    main_branch: text('main_branch').notNull().default('main'),
    radar_last_run_at: text('radar_last_run_at'),
    /** Why the last run couldn't trial-merge ("no repository"); null when it worked. */
    radar_off_reason: text('radar_off_reason'),
    /** B52: how long the last radar run took (bookkeeping). */
    radar_last_duration_ms: integer('radar_last_duration_ms'),
    /**
     * Owner decision 39 (B46): this project's Overlap handling override; null
     * follows the global default (`settings.overlap_handling`). Checked in
     * code (OVERLAP_HANDLING), so the column needs no table rebuild.
     */
    overlap_handling: text('overlap_handling'),
    /**
     * DKT-60 FR-207: recorded when the owner approves the onboarding kit: the
     * mode (`fresh` or `existing`), when, and the constitution's path in the
     * repo. All null for a project whose kit was never approved.
     */
    workflow_mode: text('workflow_mode', { enum: WORKFLOW_MODES }),
    kit_approved_at: text('kit_approved_at'),
    constitution_path: text('constitution_path'),
    version: version(),
    ...timestamps,
  },
  () => [
    check(
      'projects_key_format',
      sql.raw(
        `length("key") BETWEEN ${PROJECT_KEY_MIN} AND ${PROJECT_KEY_MAX} AND "key" NOT GLOB '*[^A-Z]*'`,
      ),
    ),
    check('projects_default_satisfied_when', oneOf('default_satisfied_when', SATISFIED_WHEN)),
    check('projects_next_seq', sql.raw(`"next_seq" >= 1`)),
    check('projects_workflow_mode', nullOrOneOf('workflow_mode', WORKFLOW_MODES)),
    check(
      'projects_constitution_path',
      sql.raw(
        `"constitution_path" IS NULL OR length("constitution_path") BETWEEN 1 AND ${CONSTITUTION_PATH_MAX}`,
      ),
    ),
  ],
);

export const items = sqliteTable(
  'items',
  {
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    type: text('type', { enum: ITEM_TYPES }).notNull(),
    title: text('title').notNull(),
    description_md: text('description_md').notNull().default(''),
    outcome_md: text('outcome_md').notNull().default(''),
    /** DKT-206: explicit future owner steps; derived steps stay in their source records. */
    owner_steps: text('owner_steps', { mode: 'json' }),
    status: text('status', { enum: STATUSES }).notNull(),
    /** DKT-328: pre-Ready Bugs and new Bugs require regression evidence; older in-flight Bugs are grandfathered. */
    regression_gate: integer('regression_gate', { mode: 'boolean' }).notNull().default(false),
    /** DKT-365: build, review and land hours, as JSON; who set them and when. */
    estimate: text('estimate', { mode: 'json' }),
    estimate_set_by: text('estimate_set_by'),
    estimate_set_at: text('estimate_set_at'),
    /** DKT-365: the estimate in force at the first Ready, written once. */
    estimate_baseline: text('estimate_baseline', { mode: 'json' }),
    /** DKT-365: new and pre-Ready Implementation and Bug tickets need an estimate for Ready; older in-flight ones are exempt. */
    estimate_gate: integer('estimate_gate', { mode: 'boolean' }).notNull().default(false),
    status_pin: text('status_pin', { enum: STATUSES }),
    status_pin_at: text('status_pin_at'),
    status_pin_by: text('status_pin_by'),
    priority: integer('priority').notNull().default(2),
    epic_id: text('epic_id').references((): AnySQLiteColumn => items.id, {
      onDelete: 'set null',
    }),
    planned_start: text('planned_start'),
    planned_end: text('planned_end'),
    dates_set_by: text('dates_set_by'),
    dates_set_at: text('dates_set_at'),
    effort: real('effort'),
    effort_unit: text('effort_unit').notNull().default('pts'),
    closed_by: text('closed_by', { enum: CLOSED_BY }),
    closed_at: text('closed_at'),
    archived_at: text('archived_at'),
    jira_key: text('jira_key'),
    imported: integer('imported', { mode: 'boolean' }).notNull().default(false),
    /** `{item_id, round, hr_item_id}` when created from a review decision. */
    from_review: text('from_review', { mode: 'json' }),
    /** Decision 36: set when the item declared that it changes no shared part. */
    shared_none_at: text('shared_none_at'),
    /**
     * Decision 36, B40: the branch reported for the conflict radar
     * (`declare_shared_changes`' `branch`, or the owner's Shared changes
     * section); null when none, or cleared. `branch_at` is when it was last
     * reported or cleared (null: never), so the radar takes the latest of
     * this, a packet's, a lead run's and a claim's branch.
     */
    branch: text('branch'),
    branch_by: text('branch_by'),
    branch_at: text('branch_at'),
    /**
     * B40: what the radar's last run found for an item without a reported
     * branch: the one local branch that names the item (`radar_branch`), or
     * the several that do (`radar_branch_matches`, a JSON array; the radar
     * then uses none).
     */
    radar_branch: text('radar_branch'),
    radar_branch_matches: text('radar_branch_matches', { mode: 'json' }),
    /**
     * B41: the item's reported branches for the conflict radar, a JSON array
     * of `{name, by, at}` (oldest first, up to 10; null or empty: none, so the
     * radar looks for one by name). `declare_shared_changes` replaces it; the
     * owner adds or removes one; `claim_lead`, `submit_packet` and
     * `set_status` add theirs. Migration 0012 moved B40's single reported
     * branch here; `branch`, `branch_by` and `branch_at` are no longer written.
     * B45: an entry with `removed: true` is a branch the owner marked *Not an
     * active branch*; it isn't reported, and discovery won't adopt it until it
     * is reported again.
     */
    branches: text('branches', { mode: 'json' }),
    /** Decision 48 (B61): the ticket this one was split from. "Split into" is the reverse. */
    split_from: text('split_from').references((): AnySQLiteColumn => items.id, {
      onDelete: 'set null',
    }),
    /**
     * Decision 58 (B74): what implementation will settle, as JSON
     * `{gaps: [{gap, settled, settled_by, settled_at}], approved: {decision_id, at} | null}`;
     * null when the ticket names none. `approved` is the owner's approval of the
     * current gaps; changing a gap or moving it back to Planning clears it.
     */
    known_gaps: text('known_gaps', { mode: 'json' }),
    /**
     * Decision 64 (B81), on an epic: the ticket the producer or the owner
     * marked as its finish line. Retired by decision 67 (B84): the Release
     * migration reads it once to convert that ticket, then clears it.
     */
    finish_line: text('finish_line'),
    /**
     * Decision 67 (B84): where the type came from, as JSON
     * `{inferred?: true, original?: string, generated?: true}`; null when the
     * type was chosen. `inferred`: migrated from Story or Task, or a Jira import,
     * until someone sets the type. `original`: the old or Jira type, kept as a
     * reference. `generated`: a Release Docket created for its epic.
     */
    type_info: text('type_info', { mode: 'json' }),
    /** Decision 67: an Implementation ticket that changes a shared environment others depend on. */
    rollout: integer('rollout', { mode: 'boolean' }).notNull().default(false),
    /** Decision 67: an Exploration's findings write-up, recorded when it finishes. */
    findings_md: text('findings_md'),
    /**
     * Decision 65 (B82): who asked for this ticket to be shaped, as JSON
     * `{asked_by: 'agent' | 'owner', by, at, note}`: an agent created it without
     * an outcome, acceptance or shared changes declaration, or the owner asked
     * a planner from a refused Move to Ready. Null otherwise; cleared at Ready.
     */
    shaping: text('shaping', { mode: 'json' }),
    /**
     * DKT-60 FR-109: the acceptance lines as they were at the latest move from
     * Planning to Ready, as JSON `{lines: string[], by, at}`; null until the
     * ticket is first readied. An agent may add or reorder lines but not drop
     * or reword these; the owner's edits replace it. Going back to Planning
     * keeps it unless the owner moved the ticket.
     */
    ready_acceptance: text('ready_acceptance', { mode: 'json' }),
    /**
     * DKT-60 FR-112, on an Epic: its recorded producer's name (an agent label),
     * when it was recorded, and a fingerprint of the MCP session that recorded
     * it (null for the owner). Null: none recorded, so the fallbacks apply.
     */
    producer: text('producer'),
    producer_at: text('producer_at'),
    producer_session: text('producer_session'),
    /**
     * DKT-60 FR-401: why a ticket added after its epic started joined it, and
     * the one-sentence note citing the evidence; both set together, or both
     * null. Owner corrections are events, not columns.
     */
    midflight_reason: text('midflight_reason', { enum: MIDFLIGHT_REASONS }),
    midflight_note: text('midflight_note'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('items_project_status').on(t.project_key, t.status),
    index('items_roadmap_candidates').on(t.type, t.status, t.archived_at, t.project_key),
    index('items_split_from').on(t.split_from),
    index('items_epic').on(t.epic_id),
    check('items_type', oneOf('type', ITEM_TYPES)),
    check('items_status', oneOf('status', STATUSES)),
    check('items_priority', sql.raw(`"priority" BETWEEN ${PRIORITY_MIN} AND ${PRIORITY_MAX}`)),
    check('items_title', lenBetween('title', 1, TITLE_MAX)),
    check('items_description_md', maxLen('description_md', MARKDOWN_MAX)),
    check('items_outcome_md', maxLen('outcome_md', MARKDOWN_MAX)),
    check('items_effort', sql.raw(`"effort" >= 0`)),
    check('items_closed_by', oneOf('closed_by', CLOSED_BY)),
    check('items_epic_not_self', sql.raw(`"epic_id" <> "id"`)),
    check('items_findings_md', maxLen('findings_md', MARKDOWN_MAX)),
    check(
      'items_producer',
      sql.raw(`"producer" IS NULL OR length("producer") BETWEEN 1 AND ${PRODUCER_MAX}`),
    ),
    check('items_midflight_reason', nullOrOneOf('midflight_reason', MIDFLIGHT_REASONS)),
    check(
      'items_midflight_note',
      sql.raw(
        `("midflight_note" IS NULL) = ("midflight_reason" IS NULL) AND ("midflight_note" IS NULL OR length("midflight_note") BETWEEN 1 AND ${MIDFLIGHT_NOTE_MAX})`,
      ),
    ),
  ],
);

/** One service-wide committed order. Inbox rows only occur after explicit owner promotion. */
export const roadmap_entries = sqliteTable(
  'roadmap_entries',
  {
    epic_id: text('epic_id')
      .primaryKey()
      .references(() => items.id, { onDelete: 'cascade' }),
    rank: integer('rank').notNull(),
    promoted_inbox: integer('promoted_inbox', { mode: 'boolean' }).notNull().default(false),
    committed_at: text('committed_at').notNull(),
    updated_at: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('roadmap_entries_rank').on(t.rank),
    check('roadmap_entries_positive_rank', sql`rank > 0`),
    check('roadmap_entries_promoted_inbox', sql`promoted_inbox IN (0, 1)`),
  ],
);

/** Optimistic concurrency token for all global rank and membership mutations. */
export const roadmap_revision = sqliteTable(
  'roadmap_revision',
  { id: integer('id').primaryKey(), revision: integer('revision').notNull() },
  () => [check('roadmap_revision_singleton', sql`id = 1 AND revision >= 1`)],
);

export const acceptance_criteria = sqliteTable(
  'acceptance_criteria',
  {
    id: id(),
    item_id: itemRef('item_id'),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    ...timestamps,
  },
  (t) => [
    index('acceptance_criteria_item').on(t.item_id, t.position),
    check('acceptance_criteria_text', lenBetween('text', 1, STEP_TEXT_MAX)),
  ],
);

export const labels = sqliteTable(
  'labels',
  {
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    brief_md: text('brief_md').notNull().default(''),
    brief_by: text('brief_by'),
    brief_at: text('brief_at'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('labels_project_name').on(t.project_key, t.name),
    check(
      'labels_name_format',
      sql.raw(`length("name") BETWEEN 1 AND ${LABEL_NAME_MAX} AND "name" NOT GLOB '*[^a-z0-9-]*'`),
    ),
    check('labels_brief_md', maxLen('brief_md', BRIEF_MAX)),
  ],
);

export const item_labels = sqliteTable(
  'item_labels',
  {
    id: id(),
    item_id: itemRef('item_id'),
    label_id: text('label_id')
      .notNull()
      .references(() => labels.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('item_labels_item_label').on(t.item_id, t.label_id),
    index('item_labels_label').on(t.label_id),
  ],
);

export const links = sqliteTable(
  'links',
  {
    id: id(),
    /** For `blocks`, `from` blocks `to`. */
    from_id: itemRef('from_id'),
    to_id: itemRef('to_id'),
    type: text('type', { enum: LINK_TYPES }).notNull(),
    /** null = the blocked item's project default (BUILD_SPEC §5.2). */
    satisfied_when: text('satisfied_when', { enum: SATISFIED_WHEN }),
    reason: text('reason'),
    created_by: text('created_by').notNull(),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('links_from_to_type').on(t.from_id, t.to_id, t.type),
    index('links_to').on(t.to_id),
    check('links_type', oneOf('type', LINK_TYPES)),
    check('links_satisfied_when', oneOf('satisfied_when', SATISFIED_WHEN)),
    check('links_not_self', sql.raw(`"from_id" <> "to_id"`)),
  ],
);

export const plan_versions = sqliteTable(
  'plan_versions',
  {
    id: id(),
    item_id: itemRef('item_id'),
    version_no: integer('version_no').notNull(),
    reason: text('reason'),
    created_by: text('created_by').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('plan_versions_item_version').on(t.item_id, t.version_no)],
);

export const work_steps = sqliteTable(
  'work_steps',
  {
    id: id(),
    item_id: itemRef('item_id'),
    plan_version_no: integer('plan_version_no').notNull(),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    state: text('state', { enum: WORK_STEP_STATES }).notNull().default('todo'),
    was_text: text('was_text'),
    change_reason: text('change_reason'),
    /** `{item_id, round, hr_item_id}` when the step came from a review decision. */
    from_review: text('from_review', { mode: 'json' }),
    /** `owner`, or the agent actor that added it. */
    added_by: text('added_by').notNull(),
    state_by: text('state_by'),
    state_at: text('state_at'),
    // ---- Step details (owner decision 33; BUILD_SPEC §4, §5.5) ----
    /** Markdown, ≤ 10,000 (checked by the tool and route schemas); null when the step has none. */
    details_md: text('details_md'),
    /** Where the step came from, ≤ 100, for example a Jira key. */
    source: text('source'),
    /** Goes up by one on every change to `details_md`; the owner's edits check it. */
    details_version: integer('details_version').notNull().default(0),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('work_steps_item').on(t.item_id, t.plan_version_no, t.position),
    check('work_steps_text', lenBetween('text', 1, STEP_TEXT_MAX)),
    check('work_steps_state', oneOf('state', WORK_STEP_STATES)),
  ],
);

export const runs = sqliteTable(
  'runs',
  {
    id: id(),
    item_id: itemRef('item_id'),
    parent_run_id: text('parent_run_id').references((): AnySQLiteColumn => runs.id, {
      onDelete: 'set null',
    }),
    client: text('client').notNull(),
    label: text('label'),
    session_id: text('session_id'),
    /** SHA-256 of the run-scoped resume credential; cleared on every terminal transition. */
    resume_token_digest: text('resume_token_digest'),
    is_lead: integer('is_lead', { mode: 'boolean' }).notNull().default(false),
    state: text('state', { enum: STORED_RUN_STATES }).notNull().default('open'),
    last_signal_at: text('last_signal_at').notNull(),
    last_signal_kind: text('last_signal_kind', { enum: SIGNAL_KINDS }).notNull(),
    /** Fresh host observation of this run's working Orca chat; independent of MCP reports. */
    orca_presence_at: text('orca_presence_at'),
    lease_expires_at: text('lease_expires_at'),
    /**
     * Decision 41: a child run's deadline to signal after a restart. Children have
     * no lease; this is set only at boot, cleared by any signal, and null otherwise.
     */
    restart_deadline_at: text('restart_deadline_at'),
    summary: text('summary'),
    error: text('error'),
    current_step_id: text('current_step_id').references(() => work_steps.id, {
      onDelete: 'set null',
    }),
    // ---- Recovery (owner decision 26; BUILD_SPEC §5.16) ----
    /** Set on every terminal transition. */
    end_reason: text('end_reason', { enum: END_REASONS }),
    parked_reason: text('parked_reason'),
    /** `{items?, orchestrator?, person?, until?}` (MCP_SPEC §4 WaitingOn). */
    waiting_on: text('waiting_on', { mode: 'json' }),
    parked_at: text('parked_at'),
    /** `{host, repo, path, branch, base_ref, base_sha, head_sha, pushed_sha, dirty, updated_at}`. */
    workspace: text('workspace', { mode: 'json' }),
    /** `{name, dispatch_id, task_id, run_id}`. */
    orchestrator: text('orchestrator', { mode: 'json' }),
    /** The run's brief: an immutable `brief` document version. */
    brief_document_version_id: text('brief_document_version_id').references(
      (): AnySQLiteColumn => document_versions.id,
      { onDelete: 'set null' },
    ),
    /** A namespaced map, stored as it is and never interpreted (≤ 2 KB). */
    external: text('external', { mode: 'json' }),
    /** The owner's *Handled* on "Unpushed work may be lost". */
    unpushed_handled_at: text('unpushed_handled_at'),
    /** Decision 41: `keep` (stays at risk) or `discard` (may count as safe to prune). */
    unpushed_outcome: text('unpushed_outcome', { enum: ['keep', 'discard'] }),
    /** Decision 41: the last read-only git check of the worktree, as JSON; never an event. */
    worktree_check: text('worktree_check'),
    /** Decision 42: the stable owner of the story across worker handoffs. */
    producer: text('producer'),
    /** Decision 42: on an ended lead, the story is held for this producer's next worker. */
    producer_hold_until: text('producer_hold_until'),
    /** Decision 42: `{by, client, at}`, the coordinator who last set this run's status. */
    status_update: text('status_update', { mode: 'json' }),
    /** DKT-134: the latest declared phase and check-in; each one is also a `run.activity_declared` event. */
    activity_assertion: text('activity_assertion', { mode: 'json' }),
    /** Decision 42: `{since, flag}`, activity newer than the run's last word. */
    park_activity: text('park_activity', { mode: 'json' }),
    /** Decision 44: `{by, client, at, until, ended_at?}`, a coordinator's time-limited park. */
    coordinator_park: text('coordinator_park', { mode: 'json' }),
    /** Decision 45: `{flags, resume_key?}`, the wait flags raised and the last resume told. */
    wait_flags: text('wait_flags', { mode: 'json' }),
    /** Last bounded Orca observation from an authorized coordinator; external evidence. */
    dispatch_observation: text('dispatch_observation', { mode: 'json' }),
    /** Last host-side Orca resource audit, matched to this run's exact dispatch. */
    resource_observation: text('resource_observation', { mode: 'json' }),
    /**
     * Decision 61: `{outcome, left: [{text, why, needs, item}], via, at}`, how the run
     * finished, from park_run, release_lead, finish_run or closing as Done.
     */
    exit_report: text('exit_report', { mode: 'json' }),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('runs_item').on(t.item_id),
    index('runs_item_state').on(t.item_id, t.state),
    index('runs_state').on(t.state),
    // At most one active lead run per item (A15, FR-013). A parked run keeps its claim (§5.16).
    uniqueIndex('runs_one_active_lead')
      .on(t.item_id)
      .where(sql.raw(`"is_lead" = 1 AND "state" IN ('open', 'needs_input', 'parked')`)),
    check('runs_state', oneOf('state', STORED_RUN_STATES)),
    check('runs_last_signal_kind', oneOf('last_signal_kind', SIGNAL_KINDS)),
    check('runs_end_reason', nullOrOneOf('end_reason', END_REASONS)),
    check(
      'runs_external',
      sql.raw(`"external" IS NULL OR length(CAST("external" AS BLOB)) <= ${EXTERNAL_MAX_BYTES}`),
    ),
  ],
);

export const run_resources = sqliteTable(
  'run_resources',
  {
    /** `rsc_…` */
    id: id(),
    run_id: text('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: RESOURCE_KINDS }).notNull(),
    label: text('label').notNull(),
    /** `{pid?, port?, session_id?, container?, path?, host?}` (MCP_SPEC §4 Resource). */
    locator: text('locator', { mode: 'json' }).notNull(),
    started_at: text('started_at').notNull(),
    released_at: text('released_at'),
    /** `owner`, or the agent actor (run) that released it. */
    released_by: text('released_by'),
    release_note: text('release_note'),
    ...timestamps,
  },
  (t) => [
    index('run_resources_run').on(t.run_id),
    index('run_resources_unreleased').on(t.released_at),
    check('run_resources_kind', oneOf('kind', RESOURCE_KINDS)),
    check('run_resources_label', lenBetween('label', 1, RESOURCE_LABEL_MAX)),
  ],
);

/** DKT-174: one intent and eventual receipt per host request key. Raw host output is never stored. */
export const resource_register = sqliteTable(
  'resource_register',
  {
    id: id(),
    request_key: text('request_key').notNull(),
    request_hash: text('request_hash').notNull(),
    kind: text('kind', { enum: REGISTER_KINDS }).notNull(),
    state: text('state', { enum: REGISTER_STATES }).notNull(),
    custody: text('custody', { enum: REGISTER_CUSTODY }).notNull(),
    item_id: itemRef('item_id'),
    // DKT-753: only a box or a remote worktree may wait for its dispatch's run.
    run_id: text('run_id').references(() => runs.id, { onDelete: 'restrict' }),
    pending_transfer_key: text('pending_transfer_key'),
    dispatch_id: text('dispatch_id'),
    host_id: text('host_id').notNull(),
    identity_key: text('identity_key'),
    identity: text('identity', { mode: 'json' }),
    receipt_boundary: text('receipt_boundary', { enum: ['before_use', 'after_start'] }).notNull(),
    lease_holder: text('lease_holder').notNull(),
    lease_expires_at: text('lease_expires_at').notNull(),
    observed_at: text('observed_at'),
    observation_source: text('observation_source'),
    measure_bytes: integer('measure_bytes'),
    measure_at: text('measure_at'),
    hold_reason: text('hold_reason'),
    released_at: text('released_at'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('resource_register_request').on(t.request_key),
    uniqueIndex('resource_register_identity').on(t.identity_key),
    index('resource_register_item').on(t.item_id),
    index('resource_register_run').on(t.run_id),
    index('resource_register_dispatch').on(t.dispatch_id),
    check('resource_register_kind', oneOf('kind', REGISTER_KINDS)),
    check(
      'resource_register_run_kind',
      sql`run_id IS NOT NULL OR kind IN ('box', 'remote_worktree')`,
    ),
    check('resource_register_state', oneOf('state', REGISTER_STATES)),
    check('resource_register_custody', oneOf('custody', REGISTER_CUSTODY)),
    check('resource_register_request_len', lenBetween('request_key', 8, 100)),
    check('resource_register_host_len', lenBetween('host_id', 1, 80)),
  ],
);

/** A request ledger for handoffs; the resource ID and exact host incarnation stay stable. */
export const resource_transfer_requests = sqliteTable(
  'resource_transfer_requests',
  {
    id: id(),
    resource_id: text('resource_id')
      .notNull()
      .references(() => resource_register.id, { onDelete: 'cascade' }),
    request_key: text('request_key').notNull(),
    request_hash: text('request_hash').notNull(),
    from_run_id: text('from_run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'restrict' }),
    target_run_id: text('target_run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'restrict' }),
    lease_seconds: integer('lease_seconds').notNull(),
    state: text('state', { enum: ['pending', 'unknown', 'failed', 'completed'] }).notNull(),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('resource_transfer_request_key').on(t.request_key),
    index('resource_transfer_resource').on(t.resource_id),
    check('resource_transfer_state', oneOf('state', ['pending', 'unknown', 'failed', 'completed'])),
  ],
);

/** Durable per-renewal keys make a delayed retry unable to extend a lease twice. */
export const resource_renewal_requests = sqliteTable(
  'resource_renewal_requests',
  {
    id: id(),
    resource_id: text('resource_id')
      .notNull()
      .references(() => resource_register.id, { onDelete: 'cascade' }),
    request_key: text('request_key').notNull(),
    request_hash: text('request_hash').notNull(),
    lease_expires_at: text('lease_expires_at').notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('resource_renewal_request_key').on(t.request_key),
    index('resource_renewal_resource').on(t.resource_id),
  ],
);

export const subagent_logs = sqliteTable(
  'subagent_logs',
  {
    id: id(),
    item_id: itemRef('item_id'),
    work_step_id: text('work_step_id').references(() => work_steps.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    outcome: text('outcome').notNull(),
    evidence: text('evidence'),
    provenance: text('provenance', { enum: SUBAGENT_PROVENANCES }).notNull(),
    child_run_id: text('child_run_id').references(() => runs.id, { onDelete: 'set null' }),
    reported_by_run_id: text('reported_by_run_id').references(() => runs.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('subagent_logs_item').on(t.item_id),
    check('subagent_logs_name', lenBetween('name', 1, SUBAGENT_NAME_MAX)),
    check('subagent_logs_outcome', lenBetween('outcome', 1, SUBAGENT_OUTCOME_MAX)),
    check('subagent_logs_provenance', oneOf('provenance', SUBAGENT_PROVENANCES)),
  ],
);

export const agent_checks = sqliteTable(
  'agent_checks',
  {
    id: id(),
    item_id: itemRef('item_id'),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    state: text('state', { enum: CHECK_STATES }).notNull().default('todo'),
    evidence: text('evidence'),
    /** Exact time a pass or its evidence was asserted; unrelated edits never move it. */
    pass_evidence_at: text('pass_evidence_at'),
    provenance: text('provenance', { enum: PROVENANCES }).notNull().default('agent'),
    after_review: integer('after_review', { mode: 'boolean' }).notNull().default(false),
    /** `owner`, or the agent actor that added it. */
    added_by: text('added_by').notNull(),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('agent_checks_item').on(t.item_id, t.position),
    check('agent_checks_text', lenBetween('text', 1, STEP_TEXT_MAX)),
    check('agent_checks_state', oneOf('state', CHECK_STATES)),
    check('agent_checks_provenance', oneOf('provenance', PROVENANCES)),
  ],
);

export const hr_items = sqliteTable(
  'hr_items',
  {
    id: id(),
    item_id: itemRef('item_id'),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    state: text('state', { enum: HUMAN_REVIEW_STATES }).notNull().default('declared'),
    /** `owner`, or the agent actor that added it. */
    added_by: text('added_by').notNull(),
    /** `{kind, note, round, at, result_ref}` (MCP_SPEC §4 HumanReviewItem). */
    last_decision: text('last_decision', { mode: 'json' }),
    follow_up_item_id: text('follow_up_item_id').references((): AnySQLiteColumn => items.id, {
      onDelete: 'set null',
    }),
    /** Producer's suggested placement for an earlier bare deferral; owner decides. */
    move_proposal: text('move_proposal', { mode: 'json' }),
    /** DKT-60 FR-108: `release_accept` for a Release's accept item; null for every other item. */
    kind: text('kind', { enum: HR_ITEM_KINDS }),
    /** DKT-549: a plan-level owner review that cannot move to later work or an agent check. */
    must_pass_before_release: integer('must_pass_before_release', { mode: 'boolean' })
      .notNull()
      .default(false),
    must_pass_reason: text('must_pass_reason'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('hr_items_item').on(t.item_id, t.position),
    check('hr_items_text', lenBetween('text', 1, STEP_TEXT_MAX)),
    check('hr_items_state', oneOf('state', HUMAN_REVIEW_STATES)),
    check('hr_items_kind', nullOrOneOf('kind', HR_ITEM_KINDS)),
    check(
      'hr_items_must_pass_reason',
      sql.raw(`("must_pass_before_release" = 0 AND "must_pass_reason" IS NULL) OR
        ("must_pass_before_release" = 1 AND length(trim("must_pass_reason")) BETWEEN 1 AND 500)`),
    ),
    // One accept item per Release.
    uniqueIndex('hr_items_one_release_accept')
      .on(t.item_id)
      .where(sql.raw(`"kind" = 'release_accept'`)),
  ],
);

/** A review moved to named later work; the source remains unverified. */
export const review_item_transfers = sqliteTable(
  'review_item_transfers',
  {
    id: id(),
    source_hr_item_id: text('source_hr_item_id')
      .notNull()
      .references(() => hr_items.id, { onDelete: 'cascade' }),
    source_item_id: itemRef('source_item_id'),
    source_decision_id: text('source_decision_id').references(
      (): AnySQLiteColumn => review_decisions.id,
      { onDelete: 'set null' },
    ),
    destination_item_id: itemRef('destination_item_id'),
    destination_hr_item_id: text('destination_hr_item_id')
      .notNull()
      .references(() => hr_items.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    moved_by: text('moved_by').notNull(),
    moved_at: text('moved_at').notNull(),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('review_item_transfers_source').on(t.source_hr_item_id),
    index('review_item_transfers_destination').on(t.destination_item_id),
    index('review_item_transfers_destination_hr').on(t.destination_hr_item_id),
    check('review_item_transfers_reason', lenBetween('reason', 1, STEP_TEXT_MAX)),
  ],
);

/**
 * DKT-60 FR-107: an agent's proposal to move a human review item to an agent
 * check (`update_human_review` `move_to_check`), decided by the owner on Needs
 * you. Approve removes the item as the owner and adds `check_text` as a
 * pending agent check (`check_id`) in one write; Keep leaves it. At most one
 * pending move per item. The review item's text is copied, so the card still
 * reads after Approve removes it.
 */
export const review_moves = sqliteTable(
  'review_moves',
  {
    /** `rvm_…` */
    id: id(),
    item_id: itemRef('item_id'),
    /** Null once Approve removed the review item. */
    hr_item_id: text('hr_item_id').references(() => hr_items.id, { onDelete: 'set null' }),
    step_text: text('step_text').notNull(),
    check_text: text('check_text').notNull(),
    reason: text('reason').notNull(),
    state: text('state', { enum: REVIEW_MOVE_STATES }).notNull().default('pending'),
    /** The agent actor that filed it. */
    requested_by: text('requested_by').notNull(),
    decided_at: text('decided_at'),
    /** The agent check Approve added. */
    check_id: text('check_id').references(() => agent_checks.id, { onDelete: 'set null' }),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('review_moves_item').on(t.item_id),
    index('review_moves_state').on(t.state),
    uniqueIndex('review_moves_one_pending').on(t.hr_item_id).where(sql.raw(`"state" = 'pending'`)),
    check('review_moves_state', oneOf('state', REVIEW_MOVE_STATES)),
    check('review_moves_step_text', lenBetween('step_text', 1, STEP_TEXT_MAX)),
    check('review_moves_check_text', lenBetween('check_text', 1, STEP_TEXT_MAX)),
    check('review_moves_reason', lenBetween('reason', 1, STEP_TEXT_MAX)),
  ],
);

/**
 * DKT-60 FR-305: one readiness result per ticket checked, from an `add_note`
 * with a readiness result. A note on an epic that names the tickets it covers
 * stores one row per ticket (`note_item_id` is the epic); the note stays the
 * readable summary. `item_version` is the ticket's version when it was
 * checked. The Ready gate (FR-304) reads the newest row. Append-only.
 */
export const readiness_results = sqliteTable(
  'readiness_results',
  {
    /** `rdy_…` */
    id: id(),
    item_id: itemRef('item_id'),
    result: text('result', { enum: READINESS_RESULTS }).notNull(),
    /** The checker's agent label (required: an unlabelled note is refused). */
    label: text('label').notNull(),
    client: text('client').notNull(),
    run_id: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    item_version: integer('item_version').notNull(),
    /** The item the note was written on: the ticket itself, or its epic. */
    note_item_id: itemRef('note_item_id'),
    /** The note's `note.added` event. */
    note_event_seq: integer('note_event_seq'),
    ...timestamps,
  },
  (t) => [
    index('readiness_results_item').on(t.item_id, t.created_at),
    index('readiness_results_note_item').on(t.note_item_id),
    check('readiness_results_result', oneOf('result', READINESS_RESULTS)),
    check('readiness_results_label', lenBetween('label', 1, LIMITS.agent_label)),
    check('readiness_results_item_version', sql.raw(`"item_version" >= 1`)),
  ],
);

/** Independent, version-pinned T6 scope results; notes carry the readable reasoning. */
export const scope_results = sqliteTable(
  'scope_results',
  {
    id: id(),
    item_id: itemRef('item_id'),
    result: text('result', { enum: ['pass', 'fail'] }).notNull(),
    reasons_json: text('reasons_json', { mode: 'json' }).notNull(),
    label: text('label').notNull(),
    checker_session: text('checker_session'),
    item_version: integer('item_version').notNull(),
    note_event_seq: integer('note_event_seq'),
    owner_choice: text('owner_choice', { enum: ['add', 'defer', 'drop'] }),
    owner_decision_id: text('owner_decision_id'),
    ...timestamps,
  },
  (t) => [
    index('scope_results_item_seq').on(t.item_id, t.note_event_seq),
    check('scope_results_result', oneOf('result', ['pass', 'fail'])),
    check('scope_results_item_version', sql.raw('"item_version" >= 1')),
  ],
);

/**
 * DKT-60 FR-403: an epic's postmortem, one row per epic, written during its
 * Release run (`update_item { postmortem }`). The mid-flight summary is
 * filled in from the mid-flight record; `signals` holds counts Docket already
 * records; `planning_miss_answers` answers each `planning_miss` ticket with a
 * lesson position or a reason. Its lessons are rows in `epic_lessons`.
 */
export const epic_postmortems = sqliteTable(
  'epic_postmortems',
  {
    /** The Epic's item ID. */
    epic_id: text('epic_id')
      .primaryKey()
      .references((): AnySQLiteColumn => items.id, { onDelete: 'cascade' }),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    /** Mid-flight tickets by reason, from the record: `{<reason>: n}`. */
    midflight_summary: text('midflight_summary', { mode: 'json' }).notNull(),
    coverage_gap_count: integer('coverage_gap_count').notNull().default(0),
    /** `{refusals: {<code>: n}, partial_exits, readiness_reruns, parked_hours: {...}, send_backs}`. */
    signals: text('signals', { mode: 'json' }).notNull(),
    /** `[{item, lesson: <position> | null, reason: <text> | null}]`. */
    planning_miss_answers: text('planning_miss_answers', { mode: 'json' }).notNull(),
    /** The actor that last set it. */
    set_by: text('set_by').notNull(),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('epic_postmortems_project').on(t.project_key, t.updated_at),
    check('epic_postmortems_coverage_gap_count', sql.raw(`"coverage_gap_count" >= 0`)),
  ],
);

/**
 * DKT-60 FR-403: up to 5 lessons per epic postmortem, at positions 1-5.
 * Stable lists (`cause_step`, `route`) keep them queryable across epics; tags
 * and evidence are JSON arrays checked in code. A `project` lesson names the
 * proposal it became (`propose_agent_file_change`, or a constitution amendment
 * ticket), checked in code.
 */
export const epic_lessons = sqliteTable(
  'epic_lessons',
  {
    /** `lsn_…` */
    id: id(),
    epic_id: text('epic_id')
      .notNull()
      .references((): AnySQLiteColumn => epic_postmortems.epic_id, { onDelete: 'cascade' }),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    cause_step: text('cause_step', { enum: LESSON_CAUSE_STEPS }).notNull(),
    /** Up to 3 tags from the fixed list. */
    tags: text('tags', { mode: 'json' }).notNull(),
    /** Ticket keys (and earlier epics' lessons) it rests on. */
    evidence: text('evidence', { mode: 'json' }).notNull(),
    route: text('route', { enum: LESSON_ROUTES }).notNull(),
    proposal_id: text('proposal_id'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('epic_lessons_epic_position').on(t.epic_id, t.position),
    index('epic_lessons_project').on(t.project_key, t.created_at),
    check('epic_lessons_position', sql.raw(`"position" BETWEEN 1 AND ${LESSONS_MAX}`)),
    check('epic_lessons_text', lenBetween('text', 1, LESSON_TEXT_MAX)),
    check('epic_lessons_cause_step', oneOf('cause_step', LESSON_CAUSE_STEPS)),
    check('epic_lessons_route', oneOf('route', LESSON_ROUTES)),
    check('epic_lessons_proposal', sql.raw(`("route" = 'project') = ("proposal_id" IS NOT NULL)`)),
  ],
);

export const packets = sqliteTable(
  'packets',
  {
    id: id(),
    item_id: itemRef('item_id'),
    round: integer('round').notNull(),
    /** sha256 of the canonical packet JSON; displayed as `pkt-` + its first 4 characters. */
    content_hash: text('content_hash').notNull(),
    built_from_commit: text('built_from_commit'),
    estimate: text('estimate'),
    how: text('how', { mode: 'json' }),
    checked: text('checked', { mode: 'json' }),
    gaps: text('gaps', { mode: 'json' }),
    created_by: text('created_by').notNull(),
    state: text('state', { enum: PACKET_STATES }).notNull().default('open'),
    /**
     * Decision 36 (BUILD_SPEC §5.21 Hand-off): the files the agent reported
     * (a JSON array; null when not reported: "Changed files not reported"),
     * its branch, and the undeclared parts that hold the packet (a JSON
     * array; null when not held).
     */
    changed_files: text('changed_files', { mode: 'json' }),
    branch: text('branch'),
    held_undeclared: text('held_undeclared', { mode: 'json' }),
    /** Decision 48 (B61): a split moved acceptance criteria after this packet was built. */
    criteria_changed_at: text('criteria_changed_at'),
    /**
     * DKT-60 FR-115: a commitless packet's document versions, as a JSON array
     * of `{name, version, document_version_id}` (Design, Exploration, or a
     * Release whose epic changed no code); null for a commit packet.
     */
    built_from_documents: text('built_from_documents', { mode: 'json' }),
    /** DKT-306: *Let's discuss* on this review: when, and what the owner wrote. */
    discussion_at: text('discussion_at'),
    discussion_text: text('discussion_text'),
    /** DKT-657: when its agent was told of the discussion (once); cleared when the talk ends. */
    discussion_told_at: text('discussion_told_at'),
    /** DKT-306: what was agreed in the talk about the packet before: a JSON array of sentences. */
    agreed: text('agreed'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('packets_item_round').on(t.item_id, t.round),
    // One open packet per item (FR-020).
    uniqueIndex('packets_one_open').on(t.item_id).where(sql.raw(`"state" = 'open'`)),
    check('packets_state', oneOf('state', PACKET_STATES)),
  ],
);

export const packet_items = sqliteTable(
  'packet_items',
  {
    id: id(),
    packet_id: text('packet_id')
      .notNull()
      .references(() => packets.id, { onDelete: 'cascade' }),
    hr_item_id: text('hr_item_id')
      .notNull()
      .references(() => hr_items.id, { onDelete: 'cascade' }),
    /** The item text as it was in this round. */
    text_snapshot: text('text_snapshot').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('packet_items_packet_hr').on(t.packet_id, t.hr_item_id)],
);

/** Immutable failed-check proposal. Owner consent is append-only in events. */
export const packet_check_waivers = sqliteTable(
  'packet_check_waivers',
  {
    id: id(),
    packet_id: text('packet_id')
      .notNull()
      .references(() => packets.id, { onDelete: 'cascade' }),
    check_id: text('check_id')
      .notNull()
      .references(() => agent_checks.id, { onDelete: 'cascade' }),
    packet_content_hash: text('packet_content_hash').notNull(),
    proposal_hash: text('proposal_hash').notNull(),
    check_text: text('check_text').notNull(),
    check_version: integer('check_version').notNull(),
    fail_evidence: text('fail_evidence').notNull(),
    gap_index: integer('gap_index').notNull(),
    gap_text: text('gap_text').notNull(),
    source: text('source', { enum: ['submitted', 'owner_addendum'] }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('packet_check_waivers_packet_check').on(t.packet_id, t.check_id),
    check('packet_check_waivers_evidence', sql.raw('length(trim("fail_evidence")) > 0')),
    check('packet_check_waivers_source', oneOf('source', ['submitted', 'owner_addendum'])),
  ],
);

export const documents = sqliteTable(
  'documents',
  {
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    item_id: text('item_id').references(() => items.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: DOC_KINDS }).notNull().default('other'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('documents_item_name').on(t.item_id, t.name),
    index('documents_project').on(t.project_key),
    check('documents_kind', oneOf('kind', DOC_KINDS)),
  ],
);

export const document_versions = sqliteTable(
  'document_versions',
  {
    id: id(),
    document_id: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    version_no: integer('version_no').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    /** Relative to /data/docs: `<KEY>/<document_id>/v<n>/<filename>`. Immutable. */
    path: text('path').notNull(),
    created_by: text('created_by').notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('document_versions_doc_version').on(t.document_id, t.version_no),
    check('document_versions_size', sql.raw(`"size" >= 0`)),
  ],
);

export const packet_attachments = sqliteTable('packet_attachments', {
  id: id(),
  packet_id: text('packet_id')
    .notNull()
    .references(() => packets.id, { onDelete: 'cascade' }),
  document_version_id: text('document_version_id')
    .notNull()
    .references(() => document_versions.id, { onDelete: 'cascade' }),
  caption: text('caption'),
  ...timestamps,
});

export const review_decisions = sqliteTable(
  'review_decisions',
  {
    id: id(),
    packet_id: text('packet_id')
      .notNull()
      .references(() => packets.id, { onDelete: 'cascade' }),
    hr_item_id: text('hr_item_id')
      .notNull()
      .references(() => hr_items.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: REVIEW_KINDS }).notNull(),
    note: text('note'),
    into: text('into', { enum: REVIEW_INTO }),
    follow: text('follow', { enum: REVIEW_FOLLOW }),
    /** The work step or item a decision produced (e.g. the Bug for `into=bug`). */
    result_ref: text('result_ref'),
    decided_at: text('decided_at').notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('review_decisions_packet_hr').on(t.packet_id, t.hr_item_id),
    check('review_decisions_kind', oneOf('kind', REVIEW_KINDS)),
    check('review_decisions_into', oneOf('into', REVIEW_INTO)),
    check('review_decisions_follow', oneOf('follow', REVIEW_FOLLOW)),
    // A note is required for "changes" (FR-050).
    check(
      'review_decisions_changes_note',
      sql.raw(`"kind" <> 'changes' OR length(trim("note")) > 0`),
    ),
    check('review_decisions_note', maxLen('note', NOTE_MAX)),
  ],
);

/** One promotion attempt per owner accept decision; the decision FK makes undo remove it. */
export const release_promotions = sqliteTable(
  'release_promotions',
  {
    id: id(),
    epic_id: text('epic_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    accept_decision_id: text('accept_decision_id')
      .notNull()
      .references(() => review_decisions.id, { onDelete: 'cascade' }),
    state: text('state', { enum: ['running', 'promoted', 'failed', 'passed'] }).notNull(),
    step: text('step', { enum: ['promote', 'smoke'] }),
    log_tail: text('log_tail'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('release_promotions_accept').on(t.epic_id, t.accept_decision_id),
    index('release_promotions_state_project').on(t.state, t.project_key, t.epic_id),
    check('release_promotions_state', oneOf('state', ['running', 'promoted', 'failed', 'passed'])),
  ],
);

export const questions = sqliteTable(
  'questions',
  {
    id: id(),
    item_id: itemRef('item_id'),
    run_id: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    /** No-claim questions bind to the server-issued MCP session that asked. */
    asking_session_id: text('asking_session_id'),
    asking_client: text('asking_client'),
    /** A lost no-claim session may be replaced only by an explicit owner review. */
    successor_session_id: text('successor_session_id'),
    successor_client: text('successor_client'),
    successor_reviewed_at: text('successor_reviewed_at'),
    text: text('text').notNull(),
    asked_by: text('asked_by').notNull(),
    answer: text('answer'),
    answered_at: text('answered_at'),
    read_by_agent_at: text('read_by_agent_at'),
    /** Decision 47: the question contract as JSON. Null on questions asked before it. */
    form: text('form'),
    /**
     * Decision 47: the option the owner picked, as JSON. Null for a free-text
     * answer. `{"none":true}` is the owner's built-in "None of these" (DKT-651).
     */
    answer_choice: text('answer_choice'),
    /** T6: cause of an owner question raised during Build. */
    mid_epic_cause: text('mid_epic_cause', { enum: ['planning_gap', 'execution_miss'] }),
    /** Decision 48 (B61): set when the asker or a coordinator retracted it, unanswered. */
    withdrawn_at: text('withdrawn_at'),
    withdrawn_by: text('withdrawn_by'),
    withdrawn_reason: text('withdrawn_reason'),
    // DKT-306: several questions at once. Null on every question asked before it.
    /** How far the answer applies; null: not recorded. `project` and `all` set a rule. */
    reach: text('reach', { enum: QUESTION_REACHES }),
    /** The rule in one sentence. */
    rule: text('rule'),
    /** What the rule replaces: a decision (`dec_…`) or a rule question that is still open (`q_…`). */
    rule_replaces: text('rule_replaces'),
    /** The ticket it waits for, or `later` while no ticket exists yet; null: needed now. */
    waits_for: text('waits_for'),
    /** The question this one replaced. */
    replaces_id: text('replaces_id').references((): AnySQLiteColumn => questions.id, {
      onDelete: 'set null',
    }),
    /** What was agreed in a talk before it was asked again: a JSON array of sentences. */
    agreed: text('agreed'),
    /** *Let's discuss*: when, and what the owner wrote. */
    discussion_at: text('discussion_at'),
    discussion_text: text('discussion_text'),
    /** DKT-608: when its agent was told of the discussion (once); cleared when the talk ends. */
    discussion_told_at: text('discussion_told_at'),
    /** Set by *Send*; null: two minutes after the owner's last answer on the epic. */
    answer_ready_at: text('answer_ready_at'),
    /** Only when the owner chose a smaller reach than the question asked; null: `reach` holds. */
    answer_reach: text('answer_reach', { enum: QUESTION_REACHES }),
    /** The decision its answer wrote. */
    decision_id: text('decision_id').references((): AnySQLiteColumn => decision_records.id, {
      onDelete: 'set null',
    }),
    /** The relay its answer went with to the coordinator. */
    relay_id: text('relay_id').references((): AnySQLiteColumn => question_relays.id, {
      onDelete: 'set null',
    }),
    /**
     * The version the owner's window reads and sends back. Not called `version`, because the
     * write path raises that on every update. Only `saved` (questions/answers.ts) raises this,
     * and only for a changed answer or question; being sent, read or relayed doesn't.
     */
    revision: integer('revision').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    index('questions_item').on(t.item_id),
    // An item's open questions; several since DKT-306 (the rule for one is in the service while
    // the switch is off). Two reads ask for this index by name.
    index('questions_one_open')
      .on(t.item_id)
      .where(sql.raw(`"answered_at" IS NULL AND "withdrawn_at" IS NULL`)),
    check('questions_text', lenBetween('text', 1, QUESTION_MAX)),
    check('questions_answer', maxLen('answer', NOTE_MAX)),
    check('questions_reach', nullOrOneOf('reach', QUESTION_REACHES)),
    check('questions_answer_reach', nullOrOneOf('answer_reach', QUESTION_REACHES)),
  ],
);

export const owner_notes = sqliteTable(
  'owner_notes',
  {
    id: id(),
    item_id: itemRef('item_id'),
    text: text('text').notNull(),
    read_by_agent_at: text('read_by_agent_at'),
    ...timestamps,
  },
  (t) => [
    index('owner_notes_item').on(t.item_id),
    check('owner_notes_text', lenBetween('text', 1, NOTE_MAX)),
  ],
);

export const commits = sqliteTable(
  'commits',
  {
    id: id(),
    item_id: itemRef('item_id'),
    /** The run that reported it, when the call carried `run_id` (BUILD_SPEC §5.16). */
    run_id: text('run_id').references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
    sha: text('sha').notNull(),
    branch: text('branch'),
    message: text('message'),
    pr_url: text('pr_url'),
    /** On the remote; with `run_id`, it sets the run's `workspace.pushed_sha`. */
    pushed: integer('pushed', { mode: 'boolean' }).notNull().default(false),
    reported_by: text('reported_by').notNull(),
    reported_at: text('reported_at').notNull(),
    ...timestamps,
  },
  (t) => [
    index('commits_item').on(t.item_id, t.reported_at),
    check(
      'commits_sha',
      sql.raw(`length("sha") BETWEEN 7 AND 40 AND lower("sha") NOT GLOB '*[^0-9a-f]*'`),
    ),
  ],
);

// ---- Agent setup (owner decision 29; BUILD_SPEC §5.17) ----

/**
 * One agent file (a skill, or the AGENTS.md block) in one layer: bundled,
 * the service-wide edit, or a project override. One row per key, layer and
 * project; its versions are immutable rows in `agent_file_versions`.
 */
export const agent_files = sqliteTable(
  'agent_files',
  {
    /** `af_…` */
    id: id(),
    /** `skill:<name>`, `agents_block`, `guide:onboarding` (B30) or a `template:` key (DKT-60). */
    key: text('key').notNull(),
    layer: text('layer', { enum: AGENT_FILE_LAYERS }).notNull(),
    /** Project layer only. */
    project_key: text('project_key').references(() => projects.key, { onDelete: 'cascade' }),
    /** The layer's current version; null only while the first version is being written. */
    current_version_id: text('current_version_id').references(
      (): AnySQLiteColumn => agent_file_versions.id,
      { onDelete: 'set null' },
    ),
    /** Edited layers: the bundled sha256 the edit was based on ("bundled version updated"). */
    bundled_hash_at_edit: text('bundled_hash_at_edit'),
    ...timestamps,
  },
  (t) => [
    // Unique (key, layer, project_key): SQLite treats NULLs as distinct, so one
    // partial index per case.
    uniqueIndex('agent_files_key_layer').on(t.key, t.layer).where(sql.raw(`"project_key" IS NULL`)),
    uniqueIndex('agent_files_key_project')
      .on(t.key, t.project_key)
      .where(sql.raw(`"project_key" IS NOT NULL`)),
    index('agent_files_project').on(t.project_key),
    check('agent_files_layer', oneOf('layer', AGENT_FILE_LAYERS)),
    check(
      'agent_files_project_layer',
      sql.raw(`("layer" = 'project') = ("project_key" IS NOT NULL)`),
    ),
    // B30 (decision 31; contract change): also exactly `guide:onboarding`, the onboarding
    // guide. It is served by onboard_project, never installed, and can't be proposed
    // (agent_file_proposals keeps the narrower check).
    // DKT-60 FR-201 (migration 0038): also the four `template:` keys, editable as
    // the default and never installed, drift-checked or proposed.
    check(
      'agent_files_key',
      sql.raw(
        `"key" = '${AGENTS_BLOCK_KEY}' OR "key" = '${ONBOARDING_GUIDE_KEY}' OR "key" IN (${TEMPLATE_KEYS.map(quote).join(', ')}) OR ("key" GLOB 'skill:?*' AND length("key") <= ${6 + AGENT_SETUP_LIMITS.skill_name} AND substr("key", 7) NOT GLOB '*[^a-z0-9-]*')`,
      ),
    ),
  ],
);

export const agent_file_versions = sqliteTable(
  'agent_file_versions',
  {
    /** `afv_…` */
    id: id(),
    file_id: text('file_id')
      .notNull()
      .references((): AnySQLiteColumn => agent_files.id, { onDelete: 'cascade' }),
    version_no: integer('version_no').notNull(),
    content: text('content').notNull(),
    sha256: text('sha256').notNull(),
    /** `owner`, or `system` for bundled versions loaded at startup. */
    author: text('author').notNull(),
    note: text('note'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('agent_file_versions_file_version').on(t.file_id, t.version_no),
    check('agent_file_versions_version_no', sql.raw(`"version_no" >= 1`)),
    check(
      'agent_file_versions_content',
      lenBetween('content', 1, AGENT_SETUP_LIMITS.agent_file_content),
    ),
    check('agent_file_versions_sha256', sql.raw(`length("sha256") = 64`)),
    check(
      'agent_file_versions_note',
      sql.raw(`"note" IS NULL OR length("note") <= ${AGENT_SETUP_LIMITS.note}`),
    ),
  ],
);

/** A project's Workflow notes, versioned; the newest is current (delivered in `get_context`). */
export const project_workflows = sqliteTable(
  'project_workflows',
  {
    /** `wf_…` */
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    version_no: integer('version_no').notNull(),
    /** May be empty: an empty version clears the notes. */
    content_md: text('content_md').notNull(),
    author: text('author').notNull(),
    note: text('note'),
    /**
     * DKT-60 FR-205, FR-209: the Docket default this version was based on, as
     * its label ("Docket default 1.0"); null when it isn't based on a default.
     * Migration 0038 backfilled it from each version's title line.
     */
    default_version: text('default_version'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('project_workflows_project_version').on(t.project_key, t.version_no),
    check('project_workflows_version_no', sql.raw(`"version_no" >= 1`)),
    check('project_workflows_content_md', maxLen('content_md', AGENT_SETUP_LIMITS.workflow_md)),
    check(
      'project_workflows_note',
      sql.raw(`"note" IS NULL OR length("note") <= ${AGENT_SETUP_LIMITS.note}`),
    ),
    check(
      'project_workflows_default_version',
      sql.raw(
        `"default_version" IS NULL OR ("default_version" GLOB 'Docket default [0-9]*' AND length("default_version") <= ${DEFAULT_VERSION_MAX})`,
      ),
    ),
  ],
);

/**
 * An install of agent files (FR-124–FR-127). A command install keeps only
 * the sha256 of its single-use download token and when it expires (B21
 * resolution: the raw token is never stored, and single use survives a
 * restart); `token_used_at` is set when the bundle is downloaded.
 */
export const installs = sqliteTable(
  'installs',
  {
    /** `ins_…` */
    id: id(),
    at: text('at').notNull(),
    client: text('client', { enum: INSTALL_CLIENTS }).notNull(),
    target_kind: text('target_kind', { enum: INSTALL_TARGET_KINDS }).notNull(),
    project_key: text('project_key').references(() => projects.key, { onDelete: 'cascade' }),
    /** The host path; null for a command install the owner ran without one. */
    path: text('path'),
    method: text('method', { enum: INSTALL_METHODS }).notNull(),
    /** key → `{version_id, sha256}`. */
    manifest: text('manifest', { mode: 'json' }).notNull(),
    token_sha256: text('token_sha256'),
    token_expires_at: text('token_expires_at'),
    token_used_at: text('token_used_at'),
    /** Decision 50: when the install was removed; null while it's in place. */
    removed_at: text('removed_at'),
    /** Decision 50: `{how, removed, kept, gone}`. */
    removal: text('removal'),
    /** Decision 50: the uninstall command's single-use token, as its sha256. */
    removal_token_sha256: text('removal_token_sha256'),
    removal_token_expires_at: text('removal_token_expires_at'),
    /** When the uninstall step was downloaded; its report is accepted once after that. */
    removal_token_used_at: text('removal_token_used_at'),
    ...timestamps,
  },
  (t) => [
    index('installs_at').on(t.at),
    index('installs_project').on(t.project_key),
    uniqueIndex('installs_token').on(t.token_sha256).where(sql.raw(`"token_sha256" IS NOT NULL`)),
    uniqueIndex('installs_removal_token')
      .on(t.removal_token_sha256)
      .where(sql.raw(`"removal_token_sha256" IS NOT NULL`)),
    check('installs_client', oneOf('client', INSTALL_CLIENTS)),
    check('installs_target_kind', oneOf('target_kind', INSTALL_TARGET_KINDS)),
    check('installs_method', oneOf('method', INSTALL_METHODS)),
    check(
      'installs_path',
      sql.raw(`"path" IS NULL OR length("path") BETWEEN 1 AND ${AGENT_SETUP_LIMITS.install_path}`),
    ),
    check(
      'installs_token',
      sql.raw(
        `("token_sha256" IS NULL) = ("token_expires_at" IS NULL) AND ("method" = 'command' OR "token_sha256" IS NULL)`,
      ),
    ),
    check('installs_push_path', sql.raw(`"method" = 'command' OR "path" IS NOT NULL`)),
  ],
);

// ---- Agent proposals and drift (owner decision 30; BUILD_SPEC §4, §5.19) ----

/** `agents_block`, or `skill:<name>` with a name of `a-z0-9-` (as in agent_files). */
const installedKeyCheck = (column: string) =>
  `"${column}" = '${AGENTS_BLOCK_KEY}' OR ("${column}" GLOB 'skill:?*' AND length("${column}") <= ${6 + AGENT_SETUP_LIMITS.skill_name} AND substr("${column}", 7) NOT GLOB '*[^a-z0-9-]*')`;

export const agent_file_proposals = sqliteTable(
  'agent_file_proposals',
  {
    /** `afp_…` */
    id: id(),
    /** Null: a proposal to the default. */
    project_key: text('project_key').references(() => projects.key, { onDelete: 'cascade' }),
    /** `agents_block`, `workflow` or `skill:<name>`. */
    file_key: text('file_key').notNull(),
    /** The whole proposed text, as written. */
    content: text('content').notNull(),
    reason: text('reason').notNull(),
    project_override: text('project_override'),
    /** The version the agent read (`afv_…` or `wf_…`, so not a foreign key); null for Workflow notes that didn't exist yet. */
    based_on_version_id: text('based_on_version_id'),
    run_id: text('run_id').references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
    /** The proposing agent, e.g. `codex · orca-w3`. */
    proposed_by: text('proposed_by').notNull(),
    /** Session identity for standalone proposals, which have no run to prove authorship. */
    proposed_session_id: text('proposed_session_id'),
    state: text('state', { enum: PROPOSAL_STATES }).notNull().default('pending'),
    decided_at: text('decided_at'),
    decided_note: text('decided_note'),
    /** The version the approval saved (`afv_…` or `wf_…`). */
    result_version_id: text('result_version_id'),
    ...timestamps,
  },
  (t) => [
    index('agent_file_proposals_target').on(t.project_key, t.file_key, t.state),
    index('agent_file_proposals_run').on(t.run_id),
    check('agent_file_proposals_state', oneOf('state', PROPOSAL_STATES)),
    check(
      'agent_file_proposals_file_key',
      sql.raw(`"file_key" = '${WORKFLOW_KEY}' OR (${installedKeyCheck('file_key')})`),
    ),
    check(
      'agent_file_proposals_workflow_project',
      sql.raw(`"file_key" <> '${WORKFLOW_KEY}' OR "project_key" IS NOT NULL`),
    ),
    check(
      'agent_file_proposals_content',
      sql.raw(
        `CASE WHEN "file_key" = '${WORKFLOW_KEY}' THEN length("content") <= ${AGENT_SETUP_LIMITS.workflow_md} ELSE length("content") BETWEEN 1 AND ${AGENT_SETUP_LIMITS.agent_file_content} END`,
      ),
    ),
    check('agent_file_proposals_reason', sql.raw(`length("reason") BETWEEN 1 AND 500`)),
    check(
      'agent_file_proposals_override',
      sql.raw(`"project_override" IS NULL OR length("project_override") BETWEEN 1 AND 500`),
    ),
    check(
      'agent_file_proposals_decided_note',
      sql.raw(`"decided_note" IS NULL OR length("decided_note") <= 500`),
    ),
    check(
      'agent_file_proposals_decided',
      sql.raw(`("state" = 'pending') = ("decided_at" IS NULL)`),
    ),
  ],
);

export const instruction_reports = sqliteTable(
  'instruction_reports',
  {
    /** `irp_…` */
    id: id(),
    source: text('source', { enum: INSTRUCTION_REPORT_SOURCES }).notNull(),
    /** The claiming run (source agent). */
    run_id: text('run_id').references((): AnySQLiteColumn => runs.id, { onDelete: 'cascade' }),
    /** The install the report was compared with, when known. */
    install_id: text('install_id').references(() => installs.id, { onDelete: 'set null' }),
    /** Null for a user-wide install. */
    project_key: text('project_key').references(() => projects.key, { onDelete: 'cascade' }),
    /** Where: the workspace or install path, when known. */
    location: text('location'),
    /** key → `{sha256, content?}`. */
    files: text('files', { mode: 'json' }).notNull(),
    at: text('at').notNull(),
    ...timestamps,
  },
  (t) => [
    index('instruction_reports_run').on(t.run_id),
    index('instruction_reports_install').on(t.install_id, t.at),
    check('instruction_reports_source', oneOf('source', INSTRUCTION_REPORT_SOURCES)),
    check('instruction_reports_agent_run', sql.raw(`"source" <> 'agent' OR "run_id" IS NOT NULL`)),
    check(
      'instruction_reports_location',
      sql.raw(
        `"location" IS NULL OR length("location") BETWEEN 1 AND ${AGENT_SETUP_LIMITS.install_path}`,
      ),
    ),
  ],
);

export const drift = sqliteTable(
  'drift',
  {
    /** `dft_…` */
    id: id(),
    /** Drift is always against an install's manifest (B26 resolution 7). */
    install_id: text('install_id')
      .notNull()
      .references(() => installs.id, { onDelete: 'cascade' }),
    /** Null for a user-wide install: *Adopt* saves to the default. */
    project_key: text('project_key').references(() => projects.key, { onDelete: 'cascade' }),
    file_key: text('file_key').notNull(),
    /** edited, missing or extra (B26 resolution 7). */
    change: text('change', { enum: DRIFT_CHANGES }).notNull(),
    state: text('state', { enum: DRIFT_STATES }).notNull().default('open'),
    /** The installed file's hash; null when missing. *Keep local* keeps it as the accepted hash. */
    local_sha256: text('local_sha256'),
    /** The report that found it ("how it was found"; B26 resolution 7). */
    report_id: text('report_id').references((): AnySQLiteColumn => instruction_reports.id, {
      onDelete: 'set null',
    }),
    detected_at: text('detected_at').notNull(),
    resolved_at: text('resolved_at'),
    ...timestamps,
  },
  (t) => [
    // One open row per install and file.
    uniqueIndex('drift_open_install_file')
      .on(t.install_id, t.file_key)
      .where(sql.raw(`"state" = 'open'`)),
    index('drift_project_state').on(t.project_key, t.state),
    check('drift_state', oneOf('state', DRIFT_STATES)),
    check('drift_change', oneOf('change', DRIFT_CHANGES)),
    // Decision 32 (B31): drift also covers the project connection file, key `connection`.
    // Decision 40 (B48): and the installed docket-wait scripts.
    check(
      'drift_file_key',
      sql.raw(
        `"file_key" IN ('connection', ${WAIT_SCRIPT_KEYS.map((k) => `'${k}'`).join(', ')}) OR (${installedKeyCheck('file_key')})`,
      ),
    ),
    check(
      'drift_local_sha256',
      sql.raw(
        `CASE WHEN "change" = 'missing' THEN "local_sha256" IS NULL ELSE "local_sha256" IS NOT NULL AND length("local_sha256") = 64 END`,
      ),
    ),
    check('drift_resolved', sql.raw(`("state" = 'open') = ("resolved_at" IS NULL)`)),
  ],
);

/**
 * Onboarding sessions (owner decision 31; BUILD_SPEC §4, §5.20). An agent
 * starts one with onboard_project and finishes it with finish_onboarding;
 * the owner marks it reviewed. Events written during a session carry
 * `data.onboarding_session`, so the review card can count them.
 */
export const onboarding_sessions = sqliteTable(
  'onboarding_sessions',
  {
    /** `onb_…` */
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    /** The agent that started it, e.g. `claude · orca-w3`. */
    started_by: text('started_by').notNull(),
    /** The client that started it: only it may resume or finish the session (B29). */
    client: text('client').notNull(),
    /** The run it was started under, if any. */
    run_id: text('run_id').references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
    started_at: text('started_at').notNull(),
    state: text('state', { enum: ONBOARDING_STATES }).notNull().default('in_progress'),
    summary: text('summary'),
    /** The agent's open questions: a JSON array of strings. */
    questions: text('questions', { mode: 'json' })
      .notNull()
      .default(sql`'[]'`),
    finished_at: text('finished_at'),
    reviewed_at: text('reviewed_at'),
    ...timestamps,
  },
  (t) => [
    // One session in progress per project (MCP_SPEC §5.11: another's is `forbidden`).
    uniqueIndex('onboarding_sessions_one_in_progress')
      .on(t.project_key)
      .where(sql.raw(`"state" = 'in_progress'`)),
    index('onboarding_sessions_project_state').on(t.project_key, t.state),
    check('onboarding_sessions_state', oneOf('state', ONBOARDING_STATES)),
    check(
      'onboarding_sessions_summary',
      sql.raw(
        `CASE WHEN "state" = 'in_progress' THEN "summary" IS NULL ELSE "summary" IS NOT NULL AND length("summary") BETWEEN 1 AND 4000 END`,
      ),
    ),
    check(
      'onboarding_sessions_questions',
      sql.raw(
        `json_valid("questions") AND json_type("questions") = 'array' AND json_array_length("questions") <= 20`,
      ),
    ),
    check(
      'onboarding_sessions_finished',
      sql.raw(`("state" = 'in_progress') = ("finished_at" IS NULL)`),
    ),
    check(
      'onboarding_sessions_reviewed',
      sql.raw(`("state" = 'reviewed') = ("reviewed_at" IS NOT NULL)`),
    ),
  ],
);

// ---- Shared changes (decision 36; BUILD_SPEC §5.21; B38) ----

/** A JSON array column of at most `max` entries. */
const jsonArray = (column: string, max: number): SQL =>
  sql.raw(
    `json_valid("${column}") AND json_type("${column}") = 'array' AND json_array_length("${column}") <= ${max}`,
  );

/**
 * The project's registry of shared parts (FR-158). `key` is kind-prefixed
 * and normalised (`normaliseSharedPartKey`), including DKT-305's five typed
 * kinds; `paths` are repo-relative globs. The kind CHECK follows the enum.
 * Agents register parts through declare_shared_changes, never single-writer;
 * the owner edits, marks single-writer and archives (the remove).
 */
export const shared_parts = sqliteTable(
  'shared_parts',
  {
    /** `spt_…` */
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    kind: text('kind', { enum: SHARED_PART_KINDS }).notNull(),
    /** A retired exact-file alias points to the active registry key. */
    canonical_key: text('canonical_key'),
    paths: text('paths', { mode: 'json' })
      .notNull()
      .default(sql`'[]'`),
    single_writer: integer('single_writer', { mode: 'boolean' }).notNull().default(false),
    /** Append-only ledgers require a member in every declaration. */
    append_only: integer('append_only', { mode: 'boolean' }).notNull().default(false),
    note: text('note'),
    /** `owner`, or the agent (`claude · orca-w3`). */
    created_by: text('created_by').notNull(),
    archived_at: text('archived_at'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('shared_parts_project_key').on(t.project_key, t.key),
    check('shared_parts_kind', oneOf('kind', SHARED_PART_KINDS)),
    check(
      'shared_parts_key',
      sql.raw(
        `length("key") BETWEEN 3 AND ${LIMITS.shared_part_key} AND substr("key", 1, length("kind") + 1) = "kind" || ':' AND length("key") > length("kind") + 1`,
      ),
    ),
    check('shared_parts_paths', jsonArray('paths', LIMITS.shared_part_paths_max)),
    check('shared_parts_note', maxLen('note', LIMITS.shared_part_note)),
  ],
);

/**
 * An item's declaration (FR-159): one row per part it will change. Parts are
 * named by key within the item's project; `items.shared_none_at` marks an
 * item that declared none.
 */
export const item_shared_changes = sqliteTable(
  'item_shared_changes',
  {
    /** `isc_…` */
    id: id(),
    item_id: itemRef('item_id'),
    /** The key as declared; with a member, `model:Token.expiresAt`. */
    part_key: text('part_key').notNull(),
    change: text('change', { enum: SHARED_CHANGES }).notNull(),
    note: text('note'),
    declared_by: text('declared_by').notNull(),
    declared_at: text('declared_at').notNull(),
    /**
     * Owner decision 39 (B46): the member `part_key` names (`expiresAt`); null
     * is a bare part. The registered part is `part_key` without `.member`.
     */
    member: text('member'),
    /** `none`, or `changes_approved_design` with `design_note`. Checked in code. */
    design_impact: text('design_impact').notNull().default('none'),
    design_note: text('design_note'),
    /** An agent reports that ownership of this part is disputed. */
    disputed: integer('disputed', { mode: 'boolean' }).notNull().default(false),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('item_shared_changes_item_part').on(t.item_id, t.part_key),
    index('item_shared_changes_part').on(t.part_key),
    check('item_shared_changes_change', oneOf('change', SHARED_CHANGES)),
    check('item_shared_changes_note', maxLen('note', LIMITS.shared_change_note)),
  ],
);

/**
 * Two in-flight items that declare the same parts (FR-160). The pair is
 * stored in ID order (`item_a < item_b`) with `claimed_first`, so a pair has
 * one live row; the row is the owner question (Needs you kind `overlap`,
 * B38 resolution: not a `questions` row, so it never takes the item's one
 * open question). *Run one after the other* sets `sequenced` and `link_id`;
 * *They're compatible* sets `compatible` and `note`.
 */
export const part_overlaps = sqliteTable(
  'part_overlaps',
  {
    /** `pov_…` */
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    item_a: itemRef('item_a'),
    item_b: itemRef('item_b'),
    /** The item that was in flight first: the blocker *Run one after the other* adds runs from it. */
    claimed_first: text('claimed_first').notNull(),
    /** The shared keys, a JSON array. */
    parts: text('parts', { mode: 'json' }).notNull(),
    state: text('state', { enum: OVERLAP_STATES }).notNull().default('open'),
    note: text('note'),
    link_id: text('link_id').references((): AnySQLiteColumn => links.id, { onDelete: 'set null' }),
    raised_at: text('raised_at').notNull(),
    /** `owner`, or `docket` for an automatic outcome (decision 39). */
    decided_by: text('decided_by'),
    decided_at: text('decided_at'),
    /**
     * Owner decision 39 (B46): the classification (`parallel`, `sequence` or
     * `owner`), why, and what it rests on. Null on a row from before it.
     * Checked in code, so the columns need no table rebuild.
     */
    outcome: text('outcome'),
    reason: text('reason'),
    evidence: text('evidence', { mode: 'json' }),
    version: version(),
    ...timestamps,
  },
  (t) => [
    // One live row per pair: re-claiming the same pair doesn't open a second question.
    uniqueIndex('part_overlaps_live_pair')
      .on(t.item_a, t.item_b)
      .where(sql.raw(`"state" <> 'resolved'`)),
    index('part_overlaps_project_state').on(t.project_key, t.state),
    index('part_overlaps_item_b').on(t.item_b),
    check('part_overlaps_order', sql.raw(`"item_a" < "item_b"`)),
    check('part_overlaps_first', sql.raw(`"claimed_first" IN ("item_a", "item_b")`)),
    check('part_overlaps_state', oneOf('state', OVERLAP_STATES)),
    check('part_overlaps_parts', sql.raw(`json_valid("parts") AND json_type("parts") = 'array'`)),
    check('part_overlaps_note', maxLen('note', LIMITS.shared_decision_note)),
    check(
      'part_overlaps_decided',
      sql.raw(`("state" IN ('sequenced', 'compatible')) <= ("decided_at" IS NOT NULL)`),
    ),
  ],
);

/**
 * The owner's review of a declared change to an approved design (owner
 * decision 39; BUILD_SPEC §5.21 B46): one open per item, with or without an
 * overlap. `entries` is what the owner reads and approves: each part, its
 * change and its design note. It pauses this item only.
 */
export const design_reviews = sqliteTable(
  'design_reviews',
  {
    /** `drv_…` */
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    item_id: itemRef('item_id'),
    entries: text('entries', { mode: 'json' }).notNull(),
    state: text('state', { enum: DESIGN_REVIEW_STATES }).notNull().default('open'),
    /** The owner's note: required to send back. */
    note: text('note'),
    requested_by: text('requested_by').notNull(),
    decided_by: text('decided_by'),
    decided_at: text('decided_at'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('design_reviews_open_item').on(t.item_id).where(sql.raw(`"state" = 'open'`)),
    index('design_reviews_project_state').on(t.project_key, t.state),
    check('design_reviews_state', oneOf('state', DESIGN_REVIEW_STATES)),
    check(
      'design_reviews_entries',
      sql.raw(`json_valid("entries") AND json_type("entries") = 'array'`),
    ),
    check('design_reviews_note', maxLen('note', LIMITS.shared_decision_note)),
  ],
);

/** A lease on a single-writer part (FR-161): one live lease per part. */
export const part_leases = sqliteTable(
  'part_leases',
  {
    /** `pls_…` */
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    part_key: text('part_key').notNull(),
    item_id: itemRef('item_id'),
    run_id: text('run_id').references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
    taken_at: text('taken_at').notNull(),
    expires_at: text('expires_at').notNull(),
    ended_at: text('ended_at'),
    end_reason: text('end_reason', { enum: LEASE_END_REASONS }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('part_leases_one_live')
      .on(t.project_key, t.part_key)
      .where(sql.raw(`"ended_at" IS NULL`)),
    index('part_leases_item').on(t.item_id),
    check('part_leases_end_reason', nullOrOneOf('end_reason', LEASE_END_REASONS)),
    check('part_leases_ended', sql.raw(`("ended_at" IS NULL) = ("end_reason" IS NULL)`)),
  ],
);

/**
 * A hand-off held for changes to parts the item didn't declare (FR-162; B38
 * resolution: its own table, since a `set_status done` hold has no packet).
 * The row is the owner question (Needs you kind `undeclared_parts`).
 */
export const undeclared_holds = sqliteTable(
  'undeclared_holds',
  {
    /** `udh_…` */
    id: id(),
    item_id: itemRef('item_id'),
    packet_id: text('packet_id').references((): AnySQLiteColumn => packets.id, {
      onDelete: 'set null',
    }),
    via: text('via', { enum: UNDECLARED_HOLD_VIA }).notNull(),
    /** The undeclared keys, a JSON array. */
    parts: text('parts', { mode: 'json' }).notNull(),
    /** The changed files that mapped to them, a JSON array. */
    files: text('files', { mode: 'json' }).notNull(),
    state: text('state', { enum: UNDECLARED_HOLD_STATES }).notNull().default('open'),
    note: text('note'),
    decided_by: text('decided_by'),
    decided_at: text('decided_at'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('undeclared_holds_one_open').on(t.item_id).where(sql.raw(`"state" = 'open'`)),
    check('undeclared_holds_via', oneOf('via', UNDECLARED_HOLD_VIA)),
    check('undeclared_holds_state', oneOf('state', UNDECLARED_HOLD_STATES)),
    check(
      'undeclared_holds_parts',
      sql.raw(`json_valid("parts") AND json_type("parts") = 'array'`),
    ),
    check('undeclared_holds_files', jsonArray('files', LIMITS.changed_files_max)),
    check('undeclared_holds_note', maxLen('note', LIMITS.shared_decision_note)),
    check('undeclared_holds_decided', sql.raw(`("state" = 'open') = ("decided_at" IS NULL)`)),
  ],
);

/**
 * A conflict the radar found (FR-163): a trial merge of `branch_a` with
 * `branch_b` (another in-flight branch, or the main branch) that doesn't
 * merge cleanly. One open finding per branch pair; it clears when the trial
 * merge is clean.
 */
export const radar_findings = sqliteTable(
  'radar_findings',
  {
    /** `rdf_…` */
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    branch_a: text('branch_a').notNull(),
    branch_b: text('branch_b').notNull(),
    item_a: text('item_a').references((): AnySQLiteColumn => items.id, { onDelete: 'cascade' }),
    /** Null when `branch_b` is the main branch. */
    item_b: text('item_b').references((): AnySQLiteColumn => items.id, { onDelete: 'cascade' }),
    /**
     * B40: how the radar knew each item's branch, `reported` (an agent or the
     * owner named it) or `discovered` (the radar matched the item's key to a
     * local branch); `source_b` is null for the main branch. Checked in code
     * (BRANCH_SOURCES), so the column needs no table rebuild.
     */
    source_a: text('source_a'),
    source_b: text('source_b'),
    /** The conflicting files, a JSON array. */
    files: text('files', { mode: 'json' }).notNull(),
    seen_at: text('seen_at').notNull(),
    cleared_at: text('cleared_at'),
    /**
     * Owner decision 39 (B46): for a conflict between two items' branches,
     * the item that merges first (already merged, else claimed first). The
     * other rebases on it; neither stops. Null for the main branch.
     */
    merge_first: text('merge_first'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('radar_findings_open_pair')
      .on(t.project_key, t.branch_a, t.branch_b)
      .where(sql.raw(`"cleared_at" IS NULL`)),
    index('radar_findings_item_a').on(t.item_a),
    index('radar_findings_item_b').on(t.item_b),
    check('radar_findings_files', sql.raw(`json_valid("files") AND json_type("files") = 'array'`)),
    check('radar_findings_branches', sql.raw(`"branch_a" <> "branch_b"`)),
  ],
);

/**
 * The owner's acknowledgement of a problem (owner decision 37; BUILD_SPEC
 * §5.22 Problems): the problem leaves Needs you until it needs a human step
 * again. `kind`, `branches` and `facts` are what was acknowledged: the
 * problem comes back when its kind differs, it names a branch not in
 * `branches`, or a fact (a conflicting file, for a radar finding; the items
 * or resources involved, otherwise) not in `facts`, or when a proposed
 * resolution arrives after `created_at`. The newest row for a problem counts.
 */
export const problem_acks = sqliteTable(
  'problem_acks',
  {
    /** `pak_…` */
    id: id(),
    /** The problem's ID (`rdf_…`, or `<kind>:<item, run or link>`; Problems' `id`). */
    problem_id: text('problem_id').notNull(),
    project_key: text('project_key').references((): AnySQLiteColumn => projects.key, {
      onDelete: 'cascade',
    }),
    item_id: text('item_id').references((): AnySQLiteColumn => items.id, { onDelete: 'cascade' }),
    /** Problems' `kind`; checked in code, so a new kind needs no table rebuild. */
    kind: text('kind').notNull(),
    /** The branches the problem named, a JSON array (empty for kinds without branches). */
    branches: text('branches', { mode: 'json' }).notNull(),
    /** The facts it was acknowledged with, a JSON array. */
    facts: text('facts', { mode: 'json' }).notNull(),
    /** `owner`, or a decision's maker: who acknowledged it. */
    acked_by: text('acked_by').notNull(),
    ...timestamps,
  },
  (t) => [
    index('problem_acks_problem').on(t.problem_id),
    check('problem_acks_problem_id', lenBetween('problem_id', 1, LIMITS.problem_id)),
    check(
      'problem_acks_branches',
      sql.raw(`json_valid("branches") AND json_type("branches") = 'array'`),
    ),
    check('problem_acks_facts', sql.raw(`json_valid("facts") AND json_type("facts") = 'array'`)),
  ],
);

/**
 * An agent's proposed resolution of a problem, or of a problem with the item
 * in general (owner decision 37; MCP_SPEC §5.16 `propose_resolution`). Open
 * until the owner approves it, asks for a different way (with a note) or
 * acknowledges it; a newer proposal for the same problem supersedes an open
 * one.
 */
export const resolutions = sqliteTable(
  'resolutions',
  {
    /** `prs_…` */
    id: id(),
    item_id: itemRef('item_id'),
    /** The problem it resolves; null for one about the item in general. */
    problem_id: text('problem_id'),
    /** The problem's `kind` when proposed; checked in code. */
    problem_kind: text('problem_kind'),
    kind: text('kind', { enum: RESOLUTION_KINDS }).notNull(),
    plan_md: text('plan_md').notNull(),
    reason: text('reason').notNull(),
    /** `claude · orca-w3`: who proposed it. */
    proposed_by: text('proposed_by').notNull(),
    run_id: text('run_id').references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
    state: text('state', { enum: RESOLUTION_STATES }).notNull().default('open'),
    note: text('note'),
    decided_by: text('decided_by'),
    decided_at: text('decided_at'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('resolutions_item').on(t.item_id),
    index('resolutions_open').on(t.state),
    check('resolutions_kind', oneOf('kind', RESOLUTION_KINDS)),
    check('resolutions_state', oneOf('state', RESOLUTION_STATES)),
    check('resolutions_plan', lenBetween('plan_md', 1, LIMITS.resolution_plan)),
    check('resolutions_reason', lenBetween('reason', 1, LIMITS.resolution_reason)),
    check('resolutions_note', maxLen('note', LIMITS.resolution_note)),
    check(
      'resolutions_decided',
      sql.raw(`("state" IN ('open', 'superseded')) = ("decided_at" IS NULL)`),
    ),
  ],
);

export const artifacts = sqliteTable(
  'artifacts',
  {
    id: id(),
    item_id: itemRef('item_id'),
    kind: text('kind', { enum: ARTIFACT_KINDS }).notNull(),
    label: text('label').notNull(),
    url: text('url'),
    state: text('state'),
    provenance: text('provenance', { enum: PROVENANCES }).notNull().default('agent'),
    run_id: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('artifacts_item').on(t.item_id),
    index('artifacts_reported_pr')
      .on(t.item_id, t.kind, t.created_at, t.id)
      .where(sql.raw(`"run_id" IS NOT NULL`)),
    check('artifacts_kind', oneOf('kind', ARTIFACT_KINDS)),
    check('artifacts_provenance', oneOf('provenance', PROVENANCES)),
  ],
);

export const events = sqliteTable(
  'events',
  {
    /** The change cursor read by `get_changes` and `/api/stream`. */
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    actor_kind: text('actor_kind', { enum: ACTOR_KINDS }).notNull(),
    client: text('client'),
    label: text('label'),
    run_id: text('run_id'),
    project_key: text('project_key'),
    item_id: text('item_id'),
    /** One of EVENT_TYPES (validated in code; no CHECK, so a new type needs no table rebuild). */
    type: text('type').notNull(),
    /** The one line shown in Activity. */
    summary: text('summary').notNull(),
    /** Old and new values, plus `objects: [{kind, id}]`. Never sent to agents. */
    data: text('data', { mode: 'json' }),
    /** Row operations that reverse this event, for owner undo; null when not undoable. */
    inverse: text('inverse', { mode: 'json' }),
    mutation_id: text('mutation_id').notNull(),
    idempotency_key: text('idempotency_key'),
  },
  (t) => [
    index('events_mutation').on(t.mutation_id),
    index('events_item').on(t.item_id, t.seq),
    index('events_item_at').on(t.item_id, sql`${t.at} DESC`),
    index('events_item_type_seq').on(t.item_id, t.type, t.seq),
    index('events_done_at')
      .on(t.at, t.seq)
      .where(sql`type = 'item.status_changed' AND json_extract(data, '$.status.new') = 'done'`),
    index('events_settle_accept')
      .on(t.item_id, t.seq)
      .where(sql`type = 'item.updated' AND json_extract(data, '$.changed.acceptance') IS NOT NULL`),
    index('events_settle_link_from')
      .on(sql`json_extract(data, '$.from')`, t.seq)
      .where(sql`type = 'link.added'`),
    index('events_settle_review')
      .on(t.item_id, sql`json_extract(data, '$.settles_partial_exit')`, t.seq)
      .where(sql`type = 'review.decided'`),
    index('events_settle_closed')
      .on(t.item_id, t.seq)
      .where(
        sql`type = 'item.status_changed' AND json_extract(data, '$.status.new') IN ('done', 'canceled')`,
      ),
    index('events_ready_item_seq')
      .on(t.item_id, t.seq)
      .where(sql`type = 'item.status_changed' AND json_extract(data, '$.status.new') = 'ready'`),
    index('events_project').on(t.project_key, t.seq),
    index('events_producer_last_seen')
      .on(
        t.project_key,
        sql`replace(replace(lower(trim(label)), '-', ''), '_', '')`,
        sql`${t.at} DESC`,
      )
      .where(sql`actor_kind = 'agent' AND label IS NOT NULL`),
    check('events_actor_kind', oneOf('actor_kind', ACTOR_KINDS)),
  ],
);

/** T3 migration snapshot: only these epics were already in Build at go-live. */
export const workflow_meta = sqliteTable('workflow_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const workflow_grandfathered = sqliteTable('workflow_grandfathered', {
  epic_id: text('epic_id')
    .primaryKey()
    .references(() => items.id, { onDelete: 'cascade' }),
});

/** One-time cut-over snapshot. Historical disagreements stay visible but cannot
 * be silently reconciled by an unrelated later event. */
export const workflow_cutover_disagreements = sqliteTable('workflow_cutover_disagreements', {
  item_id: text('item_id')
    .primaryKey()
    .references(() => items.id, { onDelete: 'cascade' }),
  stored_status: text('stored_status').notNull(),
  computed_status: text('computed_status').notNull(),
});

/** Epics already in Planning or later at the DKT-258 cutover retain DKT-188 steps. */
export const planning_approval_legacy_epics = sqliteTable('planning_approval_legacy_epics', {
  epic_id: text('epic_id')
    .primaryKey()
    .references(() => items.id, { onDelete: 'cascade' }),
});

export const workflow_shadow_mismatches = sqliteTable(
  'workflow_shadow_mismatches',
  {
    item_id: text('item_id')
      .primaryKey()
      .references(() => items.id, { onDelete: 'cascade' }),
    project_key: text('project_key').notNull(),
    field: text('field').notNull(),
    legacy: text('legacy').notNull(),
    engine: text('engine').notNull(),
    observed_at: text('observed_at').notNull(),
  },
  (t) => [index('workflow_shadow_project').on(t.project_key, t.item_id)],
);

/** Event-derived cursors maintained at append time; workflow reads never walk history. */
export const workflow_event_summary = sqliteTable('workflow_event_summary', {
  item_id: text('item_id')
    .primaryKey()
    .references(() => items.id, { onDelete: 'cascade' }),
  first_progress_at: text('first_progress_at'),
  last_join_at: text('last_join_at'),
  last_join_epic_id: text('last_join_epic_id'),
  last_planning_change_seq: integer('last_planning_change_seq').notNull().default(0),
  last_shape_change_seq: integer('last_shape_change_seq').notNull().default(0),
});

/** Owner-confirmed outcomes and exact-version planning-set approvals (DKT-258). */
export const planning_approvals = sqliteTable(
  'planning_approvals',
  {
    id: id(),
    epic_id: text('epic_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['outcomes', 'set'] }).notNull(),
    /** The question that submitted the record; null only on imported history. */
    question_id: text('question_id').references(() => questions.id, { onDelete: 'set null' }),
    /** `[{name, document_version_id}]`; empty for outcome confirmation. */
    documents_json: text('documents_json', { mode: 'json' }).notNull(),
    decision_id: text('decision_id').references(() => decision_records.id, {
      onDelete: 'set null',
    }),
    approved_at: text('approved_at'),
    invalidated_at: text('invalidated_at'),
    invalidated_reason: text('invalidated_reason'),
    ...timestamps,
  },
  (t) => [
    index('planning_approvals_epic_kind_current').on(t.epic_id, t.kind, t.invalidated_at),
    index('planning_approvals_latest_kind').on(t.epic_id, t.kind, t.created_at, t.id),
    index('planning_approvals_latest_approved_set')
      .on(t.epic_id, t.created_at, t.id)
      .where(sql`kind = 'set' AND approved_at IS NOT NULL`),
    uniqueIndex('planning_approvals_question').on(t.question_id),
    check('planning_approvals_kind', oneOf('kind', ['outcomes', 'set'])),
    check(
      'planning_approvals_documents',
      sql.raw(`json_valid("documents_json") AND json_type("documents_json") = 'array'`),
    ),
  ],
);

export const idempotency = sqliteTable(
  'idempotency',
  {
    id: id(),
    key: text('key').notNull(),
    /** The calling client (`owner` for the owner), so keys never collide across clients. */
    client: text('client').notNull(),
    request_hash: text('request_hash').notNull(),
    response: text('response', { mode: 'json' }).notNull(),
    expires_at: text('expires_at').notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('idempotency_client_key').on(t.client, t.key),
    index('idempotency_expires').on(t.expires_at),
    check('idempotency_key_length', lenBetween('key', 1, 100)),
  ],
);

export const decision_records = sqliteTable(
  'decision_records',
  {
    /** `dec_…` */
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    scope_kind: text('scope_kind', { enum: DECISION_SCOPE_KINDS }).notNull(),
    /** Item ID for epic and item scope, label name for label scope, null for project scope. */
    scope_id: text('scope_id'),
    title: text('title').notNull(),
    decision_md: text('decision_md').notNull(),
    rationale_md: text('rationale_md'),
    authority: text('authority', { enum: DECISION_AUTHORITIES }).notNull(),
    author: text('author').notNull(),
    status: text('status', { enum: ['active', 'superseded', 'withdrawn'] })
      .notNull()
      .default('active'),
    supersedes_id: text('supersedes_id').references((): AnySQLiteColumn => decision_records.id, {
      onDelete: 'set null',
    }),
    /** A temporary product decision retires after this ticket's change ships. */
    building_ticket_id: text('building_ticket_id'),
    build_kind: text('build_kind', { enum: ['code', 'agent_file'] }),
    confirmed_at: text('confirmed_at'),
    /**
     * Decision 38 (B44): when the owner acknowledged an agent's project-wide
     * record on Needs you (kept as an agent decision); null until then.
     */
    acknowledged_at: text('acknowledged_at'),
    /**
     * Decision 38 (B44): 1 for agent project records that predate the review
     * card; Needs you shows them as one grouped card, not one card each.
     */
    review_grouped: integer('review_grouped', { mode: 'boolean' }).notNull().default(false),
    /** Decision 53: this owner record pauses its whole project while it is active. */
    pauses_project: integer('pauses_project', { mode: 'boolean' }).notNull().default(false),
    /** Decision 53: when the owner lifted this pause; aging restarts from it. */
    pause_lifted_at: text('pause_lifted_at'),
    /**
     * DKT-60 FR-406: `relayed` when an agent recorded an owner instruction it
     * was told, with `relayed_from` (who said it, when and where); `agent` for
     * an agent's own record. Null for the owner's records and records before
     * migration 0038. A relayed record stays unconfirmed until the owner
     * confirms it (`authority`, `confirmed_at`).
     */
    provenance: text('provenance', { enum: DECISION_PROVENANCES }),
    relayed_from: text('relayed_from'),
    /** DKT-306: the question whose answer wrote this record. */
    question_id: text('question_id').references((): AnySQLiteColumn => questions.id, {
      onDelete: 'set null',
    }),
    /** DKT-306: this project record applies to every project. */
    all_projects: integer('all_projects', { mode: 'boolean' }).notNull().default(false),
    /** DKT-776: version of the decision fields an agent is allowed to see. */
    agent_version: integer('agent_version').notNull().default(1),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('decision_records_scope').on(t.project_key, t.scope_kind, t.scope_id),
    index('decision_records_pause')
      .on(t.project_key, t.status)
      .where(sql`"pauses_project" = 1`),
    check('decision_records_scope_kind', oneOf('scope_kind', DECISION_SCOPE_KINDS)),
    check('decision_records_authority', oneOf('authority', DECISION_AUTHORITIES)),
    check('decision_records_status', oneOf('status', ['active', 'superseded', 'withdrawn'])),
    check('decision_records_build_kind', nullOrOneOf('build_kind', ['code', 'agent_file'])),
    check('decision_records_title', lenBetween('title', 1, DECISION_TITLE_MAX)),
    check('decision_records_decision_md', lenBetween('decision_md', 1, DECISION_MD_MAX)),
    check(
      'decision_records_scope_id',
      sql.raw(`("scope_kind" = 'project') = ("scope_id" IS NULL)`),
    ),
    check('decision_records_provenance', nullOrOneOf('provenance', DECISION_PROVENANCES)),
    check(
      'decision_records_relayed_from',
      sql.raw(
        `("relayed_from" IS NOT NULL) = ("provenance" IS 'relayed') AND ("relayed_from" IS NULL OR length("relayed_from") BETWEEN 1 AND ${RELAYED_FROM_MAX})`,
      ),
    ),
  ],
);

/** Explicit owner-confirmed authority. Historical prose is never promoted here. */
export const owner_grants = sqliteTable(
  'owner_grants',
  {
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key),
    scope_kind: text('scope_kind', { enum: ['project', 'epic', 'item'] }).notNull(),
    scope_id: text('scope_id'),
    descendants: text('descendants').notNull().default('[]'),
    source_event_seq: integer('source_event_seq').notNull(),
    source_version: integer('source_version').notNull(),
    source_ref: text('source_ref').notNull(),
    source_kind: text('source_kind', {
      enum: ['decision', 'answer', 'ready', 'instruction', 'owner_step'],
    }).notNull(),
    operation: text('operation').notNull(),
    target: text('target').notNull(),
    environment: text('environment').notNull(),
    role: text('role').notNull(),
    required_outcome: text('required_outcome').notNull(),
    red_lines: text('red_lines').notNull().default('[]'),
    delegated_choices: text('delegated_choices').notNull().default('[]'),
    owner_only_choices: text('owner_only_choices').notNull().default('[]'),
    max_uses: integer('max_uses').notNull(),
    expires_at: text('expires_at').notNull(),
    status: text('status', { enum: ['active', 'superseded', 'withdrawn'] })
      .notNull()
      .default('active'),
    supersedes_id: text('supersedes_id'),
    confirmed_at: text('confirmed_at').notNull(),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('owner_grants_scope').on(t.project_key, t.scope_kind, t.scope_id, t.status),
    uniqueIndex('owner_grants_source').on(
      t.source_event_seq,
      t.operation,
      t.target,
      t.environment,
      t.role,
    ),
    check('owner_grants_uses', sql`${t.max_uses} > 0`),
  ],
);

/** A reservation counts against the grant until its external outcome is reconciled. */
export const owner_grant_uses = sqliteTable(
  'owner_grant_uses',
  {
    id: id(),
    grant_id: text('grant_id')
      .notNull()
      .references(() => owner_grants.id),
    run_id: text('run_id')
      .notNull()
      .references(() => runs.id),
    idempotency_key: text('idempotency_key').notNull(),
    operation: text('operation').notNull(),
    target: text('target').notNull(),
    environment: text('environment').notNull(),
    role: text('role').notNull(),
    status: text('status', { enum: ['reserved', 'committed', 'uncertain', 'canceled'] })
      .notNull()
      .default('reserved'),
    lease_expires_at: text('lease_expires_at').notNull(),
    receipt: text('receipt'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('owner_grant_uses_run_idempotency').on(t.run_id, t.idempotency_key),
    index('owner_grant_uses_status').on(t.grant_id, t.status),
  ],
);

/** Durable coordinator notification; acknowledging it never consumes the answer. */
export const question_relays = sqliteTable(
  'question_relays',
  {
    id: id(),
    question_id: text('question_id')
      .notNull()
      .references(() => questions.id),
    coordinator: text('coordinator').notNull(),
    state: text('state', { enum: ['pending', 'acknowledged', 'withdrawn', 'discarded'] })
      .notNull()
      .default('pending'),
    attempt_count: integer('attempt_count').notNull().default(0),
    acknowledged_at: text('acknowledged_at'),
    version: version(),
    ...timestamps,
  },
  // DKT-306: a changed answer gets a new relay, so this isn't unique.
  (t) => [index('question_relays_question_coordinator').on(t.question_id, t.coordinator)],
);

/**
 * Token use, one row per model response (owner decision 48; B63; BUILD_SPEC
 * §5.34). Only numbers, model, session ID, time and working folder: never
 * message content. `key` makes a repeated report of a turn the same row.
 * Sits outside the write path and events: it's measured data, like the radar's
 * bookkeeping. Deleting a project deletes its rows.
 */
function usageColumns() {
  return {
    key: text('key').primaryKey(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    /** The ticket it matched; null for overhead and unlinked turns. */
    item_id: text('item_id').references((): AnySQLiteColumn => items.id, { onDelete: 'set null' }),
    link: text('link', { enum: USAGE_LINKS }).notNull(),
    client: text('client', { enum: USAGE_CLIENTS }).notNull(),
    session_id: text('session_id').notNull(),
    at: text('at').notNull(),
    /** The known workspace it ran in, in `normalizeWorkspace` form. */
    workspace: text('workspace').notNull(),
    model: text('model'),
    fresh_input: integer('fresh_input').notNull().default(0),
    cached_input: integer('cached_input').notNull().default(0),
    /** All cache writes, including `cache_write_1h`. */
    cache_write: integer('cache_write').notNull().default(0),
    cache_write_1h: integer('cache_write_1h').notNull().default(0),
    output: integer('output').notNull().default(0),
    received_at: text('received_at').notNull(),
  };
}
export const usage_chat_logs = sqliteTable('usage_chat_logs', usageColumns(), (t) => [
  index('usage_chat_logs_session').on(t.session_id, t.at, t.key),
]);
export const usage_turns = sqliteTable('usage_turns', usageColumns(), (t) => [
  index('usage_turns_at').on(t.at),
  index('usage_turns_chat_page').on(t.session_id, t.at, t.key),
  index('usage_turns_slot_source').on(t.session_id, t.project_key, t.at, t.key),
  index('usage_turns_project_at').on(t.project_key, t.at),
  index('usage_turns_item').on(t.item_id),
  index('usage_turns_link_at').on(t.link, t.at),
  index('usage_turns_workspace').on(t.workspace),
  check('usage_turns_link', oneOf('link', USAGE_LINKS)),
  check('usage_turns_client', oneOf('client', USAGE_CLIENTS)),
]);

/**
 * DKT-539 notices storage (DKT-586). These tables are additive and unused until
 * the reader and rule tickets land. All quarter hours are named by UTC start.
 * The project delete service removes project-linked rows before tombstoning the
 * project; unplaced totals have no project key and survive that operation.
 */
export const usage_slots = sqliteTable(
  'usage_slots',
  {
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    item_id: text('item_id').references((): AnySQLiteColumn => items.id, { onDelete: 'set null' }),
    session_id: text('session_id').notNull(),
    quarter_start: text('quarter_start').notNull(),
    provider: text('provider').notNull(),
    link: text('link', { enum: USAGE_LINKS }).notNull().default('unlinked'),
    role: text('role'),
    ambiguous_responses: integer('ambiguous_responses').notNull().default(0),
    ambiguous_fresh_input: integer('ambiguous_fresh_input').notNull().default(0),
    ambiguous_cached_input: integer('ambiguous_cached_input').notNull().default(0),
    ambiguous_cache_write: integer('ambiguous_cache_write').notNull().default(0),
    ambiguous_output: integer('ambiguous_output').notNull().default(0),
    responses: integer('responses').notNull().default(0),
    fresh_input: integer('fresh_input').notNull().default(0),
    cached_input: integer('cached_input').notNull().default(0),
    cache_write: integer('cache_write').notNull().default(0),
    output: integer('output').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('usage_slots_session_quarter_project').on(
      t.session_id,
      t.quarter_start,
      t.project_key,
    ),
    index('usage_slots_project_quarter').on(t.project_key, t.quarter_start),
    index('usage_slots_item_quarter').on(t.item_id, t.quarter_start),
    check('usage_slots_link', oneOf('link', USAGE_LINKS)),
    check(
      'usage_slots_counts',
      sql`responses >= 0 AND fresh_input >= 0 AND cached_input >= 0 AND cache_write >= 0 AND output >= 0`,
    ),
  ],
);

/** No path, folder or raw session identifier can enter this table (FR-006). */
export const usage_outside = sqliteTable(
  'usage_outside',
  {
    id: id(),
    /** Lowercase SHA-256 of the session's random ID; the writer owns hashing. */
    session_code: text('session_code').notNull(),
    quarter_start: text('quarter_start').notNull(),
    provider: text('provider').notNull(),
    responses: integer('responses').notNull().default(0),
    fresh_input: integer('fresh_input').notNull().default(0),
    cached_input: integer('cached_input').notNull().default(0),
    cache_write: integer('cache_write').notNull().default(0),
    output: integer('output').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('usage_outside_session_quarter').on(t.session_code, t.quarter_start),
    index('usage_outside_quarter').on(t.quarter_start),
    check(
      'usage_outside_code',
      sql`length(session_code) = 64 AND session_code NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      'usage_outside_counts',
      sql`responses >= 0 AND fresh_input >= 0 AND cached_input >= 0 AND cache_write >= 0 AND output >= 0`,
    ),
  ],
);

export const usage_limit_readings = sqliteTable(
  'usage_limit_readings',
  {
    id: id(),
    provider: text('provider').notNull(),
    /** Local ordinal, never a provider email or account name. */
    account_number: integer('account_number').notNull(),
    window_minutes: integer('window_minutes').notNull(),
    reset_at: text('reset_at').notNull(),
    percentage_used: real('percentage_used').notNull(),
    source: text('source').notNull(),
    read_at: text('read_at').notNull(),
    quarter_start: text('quarter_start').notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('usage_limit_readings_window_quarter').on(
      t.provider,
      t.account_number,
      t.window_minutes,
      t.quarter_start,
    ),
    index('usage_limit_readings_latest').on(t.provider, t.account_number, t.read_at),
    check(
      'usage_limit_readings_range',
      sql`account_number > 0 AND window_minutes > 0 AND percentage_used BETWEEN 0 AND 100`,
    ),
  ],
);

export const notices = sqliteTable(
  'notices',
  {
    id: id(),
    /** Null for a notice spanning projects; never a Needs you record. */
    project_key: text('project_key').references(() => projects.key, { onDelete: 'set null' }),
    check_name: text('check_name').notNull(),
    kind: text('kind', { enum: ['expected', 'unexpected'] }).notNull(),
    subject: text('subject').notNull(),
    started_at: text('started_at').notNull(),
    last_seen_at: text('last_seen_at').notNull(),
    ended_at: text('ended_at'),
    last_told_level: integer('last_told_level').notNull().default(0),
    numbers_json: text('numbers_json').notNull().default('{}'),
    findings_json: text('findings_json').notNull().default('[]'),
    reason_code: text('reason_code'),
    bug_item_id: text('bug_item_id').references((): AnySQLiteColumn => items.id, {
      onDelete: 'set null',
    }),
    investigation_state: text('investigation_state').notNull().default('not_needed'),
    acknowledged_by: text('acknowledged_by'),
    acknowledged_at: text('acknowledged_at'),
    useful: integer('useful', { mode: 'boolean' }),
    asks_json: text('asks_json').notNull().default('[]'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('notices_one_open_check')
      .on(t.check_name)
      .where(sql`ended_at IS NULL`),
    index('notices_project_started').on(t.project_key, t.started_at),
    check('notices_kind', oneOf('kind', ['expected', 'unexpected'])),
    check(
      'notices_investigation',
      oneOf('investigation_state', ['not_needed', 'pending', 'running', 'done', 'failed']),
    ),
    check('notices_useful', sql`useful IS NULL OR useful IN (0, 1)`),
    check(
      'notices_json',
      sql`json_valid(numbers_json) AND json_valid(findings_json) AND json_valid(asks_json)`,
    ),
  ],
);

export const notice_sessions = sqliteTable(
  'notice_sessions',
  {
    id: id(),
    notice_id: text('notice_id')
      .notNull()
      .references(() => notices.id, { onDelete: 'cascade' }),
    /** Null for an unplaced session; no raw session ID or path is stored. */
    project_key: text('project_key').references(() => projects.key, { onDelete: 'set null' }),
    session_code: text('session_code').notNull(),
    asked_at: text('asked_at').notNull(),
    done_at: text('done_at'),
    counts_json: text('counts_json').notNull().default('{}'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('notice_sessions_notice_code').on(t.notice_id, t.session_code),
    index('notice_sessions_project').on(t.project_key),
    check(
      'notice_sessions_code',
      sql`length(session_code) = 64 AND session_code NOT GLOB '*[^0-9a-f]*'`,
    ),
    check('notice_sessions_counts_json', sql`json_valid(counts_json)`),
  ],
);

/** One bounded decision slot per task run; released rows retain a reason. */
export const usage_budget_pending = sqliteTable(
  'usage_budget_pending',
  {
    run_id: text('run_id')
      .primaryKey()
      .references(() => runs.id, { onDelete: 'cascade' }),
    state: text('state', { enum: ['pending', 'released'] })
      .notNull()
      .default('pending'),
    reason: text('reason'),
  },
  (t) => [
    index('usage_budget_pending_state').on(t.state, t.run_id),
    check('usage_budget_pending_state_check', oneOf('state', ['pending', 'released'])),
  ],
);

export const owner_sessions = sqliteTable('owner_sessions', {
  /** sha256 of the session ID; the raw ID only ever exists in the cookie. */
  id: id(),
  last_seen_at: text('last_seen_at').notNull(),
  user_agent: text('user_agent'),
  ...timestamps,
});

/**
 * Owner decision 49 (B62): a project's GitHub repository and branch naming rule.
 * No row means the defaults: no repository, rule `warn`, the default exemptions.
 */
export const project_git = sqliteTable(
  'project_git',
  {
    project_key: text('project_key')
      .primaryKey()
      .references(() => projects.key, { onDelete: 'cascade' }),
    /** `owner/name`. */
    github_repo: text('github_repo'),
    branch_rule: text('branch_rule', { enum: BRANCH_RULES }).notNull().default('warn'),
    /** A JSON array of patterns; null is the default list. */
    branch_exempt: text('branch_exempt', { mode: 'json' }),
    ...timestamps,
  },
  () => [check('project_git_branch_rule', oneOf('branch_rule', BRANCH_RULES))],
);

/** Decision 49: a pull request as last synced. Its body is never stored. */
export const github_prs = sqliteTable(
  'github_prs',
  {
    /** `owner/name#12`, the record's idempotency key. */
    id: id(),
    repo: text('repo').notNull(),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    head_branch: text('head_branch').notNull(),
    state: text('state', { enum: ['open', 'closed', 'merged'] }).notNull(),
    draft: integer('draft', { mode: 'boolean' }).notNull().default(false),
    head_sha: text('head_sha'),
    /** Merge commit observed by the GitHub collector; used for deployed-build ordering. */
    merged_sha: text('merged_sha'),
    base_branch: text('base_branch'),
    default_branch: text('default_branch'),
    merged_at: text('merged_at'),
    ci: text('ci', { enum: ['passed', 'failed', 'pending', 'none'] }).notNull(),
    /** DKT-365 storage, DKT-366 writes: changed lines; null when the collector did not report them. */
    additions: integer('additions'),
    deletions: integer('deletions'),
    opened_at: text('opened_at').notNull(),
    remote_updated_at: text('remote_updated_at').notNull(),
    ...timestamps,
  },
  (t) => [
    index('github_prs_repo').on(t.repo),
    index('github_prs_merged').on(t.merged_at),
    index('github_prs_merged_sha_lower').on(sql`lower(${t.merged_sha})`),
  ],
);

/**
 * Decision 49: a PR on a ticket. `primary`: its head branch names only this ticket.
 * `related`: its title or body mentions it, or its branch names several tickets.
 */
export const github_pr_links = sqliteTable(
  'github_pr_links',
  {
    /** `<pr id>|<item id>`. */
    id: id(),
    pr_id: text('pr_id')
      .notNull()
      .references(() => github_prs.id, { onDelete: 'cascade' }),
    item_id: itemRef('item_id'),
    kind: text('kind', { enum: ['primary', 'related'] }).notNull(),
    /** The run active on the ticket when the PR was opened, when one is known. */
    run_id: text('run_id').references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index('github_pr_links_item').on(t.item_id), index('github_pr_links_pr').on(t.pr_id)],
);

/**
 * DKT-365 storage, DKT-366 writes: a PR's merge-queue entries and exits, from
 * the Mergify `queued` label or GitHub's native queue events.
 */
export const github_pr_queue_events = sqliteTable(
  'github_pr_queue_events',
  {
    id: id(),
    pr_id: text('pr_id')
      .notNull()
      .references(() => github_prs.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['entered', 'left'] }).notNull(),
    at: text('at').notNull(),
    source: text('source', { enum: ['mergify_label', 'github_queue'] }).notNull(),
    ...timestamps,
  },
  (t) => [
    index('github_pr_queue_events_pr').on(t.pr_id, t.at),
    check('github_pr_queue_events_kind', oneOf('kind', ['entered', 'left'])),
    check('github_pr_queue_events_source', oneOf('source', ['mergify_label', 'github_queue'])),
  ],
);

/** Decision 49: the host collector's last report per source. Bookkeeping, with no events. */
export const sync_sources = sqliteTable('sync_sources', {
  name: text('name').primaryKey(),
  interval_ms: integer('interval_ms'),
  last_report_at: text('last_report_at'),
  last_success_at: text('last_success_at'),
  last_error: text('last_error'),
  records_total: integer('records_total').notNull().default(0),
  /** Per-source facts, such as each repository's last result. */
  detail: text('detail', { mode: 'json' }),
  ...timestamps,
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }),
  ...timestamps,
});

/** DKT-424: durable owner chats; agent execution remains in the host runner. */
export const chats = sqliteTable(
  'chats',
  {
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    scope: text('scope', { enum: ['advisor', 'epic'] }).notNull(),
    item_id: text('item_id').references(() => items.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    agent: text('agent'),
    model: text('model'),
    agent_session_id: text('agent_session_id'),
    session_agent: text('session_agent'),
    status: text('status').notNull().default('idle'),
    totals_json: text('totals_json').notNull().default('{}'),
    last_read_message_id: text('last_read_message_id'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('chats_advisor_once')
      .on(t.project_key)
      .where(sql`"scope" = 'advisor'`),
    uniqueIndex('chats_epic_once')
      .on(t.item_id)
      .where(sql`"scope" = 'epic'`),
    check('chats_scope', oneOf('scope', ['advisor', 'epic'])),
    check(
      'chats_scope_item',
      sql`("scope" = 'advisor' AND "item_id" IS NULL) OR ("scope" = 'epic' AND "item_id" IS NOT NULL)`,
    ),
  ],
);

export const chat_turns = sqliteTable(
  'chat_turns',
  {
    id: id(),
    chat_id: text('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    trigger_json: text('trigger_json').notNull(),
    agent: text('agent'),
    reply_agent: text('reply_agent'),
    model: text('model'),
    state: text('state', {
      enum: ['queued', 'running', 'done', 'failed', 'interrupted', 'waiting'],
    }).notNull(),
    wait_reason: text('wait_reason'),
    lease_until: text('lease_until'),
    mcp_session_id: text('mcp_session_id'),
    agent_session_id: text('agent_session_id'),
    usage_json: text('usage_json'),
    cost_usd: real('cost_usd'),
    started_at: text('started_at'),
    ended_at: text('ended_at'),
    output_sequence: integer('output_sequence').notNull().default(0),
    output_hash: text('output_hash'),
    lease_token_hash: text('lease_token_hash'),
    output_last_at: text('output_last_at'),
    retry_count: integer('retry_count').notNull().default(0),
    retry_of: text('retry_of'),
    outcome: text('outcome'),
    reset_at: text('reset_at'),
    version: version(),
  },
  (t) => [
    uniqueIndex('chat_turns_one_queued')
      .on(t.chat_id)
      .where(sql`"state" = 'queued'`),
    uniqueIndex('chat_turns_one_running')
      .on(t.chat_id)
      .where(sql`"state" = 'running'`),
    index('chat_turns_chat_state').on(t.chat_id, t.state),
    check(
      'chat_turns_state',
      oneOf('state', ['queued', 'running', 'done', 'failed', 'interrupted', 'waiting']),
    ),
  ],
);

/** DKT-430: one durable wake per eligible source event. Pending rows have no turn. */
export const chat_wakes = sqliteTable(
  'chat_wakes',
  {
    id: id(),
    chat_id: text('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    event_cursor: integer('event_cursor').notNull().unique(),
    source_key: text('source_key').unique(),
    reason: text('reason').notNull(),
    event_type: text('event_type').notNull(),
    at: text('at').notNull(),
    turn_id: text('turn_id').references(() => chat_turns.id, { onDelete: 'set null' }),
    queued_at: text('queued_at'),
    launched: integer('launched', { mode: 'boolean' }).notNull().default(false),
    version: version(),
  },
  (t) => [
    index('chat_wakes_pending').on(t.chat_id, t.turn_id, t.at),
    index('chat_wakes_hour').on(t.chat_id, t.queued_at),
  ],
);

export const chat_settings = sqliteTable('chat_settings', {
  project_key: text('project_key')
    .primaryKey()
    .references(() => projects.key, { onDelete: 'cascade' }),
  agent: text('agent'),
  model: text('model'),
  fallback_json: text('fallback_json').notNull().default('[]'),
  custom_agents_json: text('custom_agents_json').notNull().default('[]'),
  on_usage_limit: text('on_usage_limit', { enum: ['next', 'wait'] })
    .notNull()
    .default('next'),
  access: text('access', { enum: ['full', 'read_docket'] })
    .notNull()
    .default('full'),
  wakes_per_hour: integer('wakes_per_hour').notNull().default(6),
  version: version(),
  ...timestamps,
});

export const chat_runners = sqliteTable('chat_runners', {
  id: id(),
  runner_version: text('runner_version').notNull(),
  agents_json: text('agents_json').notNull(),
  last_seen_at: text('last_seen_at').notNull(),
  ...timestamps,
});

export const chat_messages = sqliteTable(
  'chat_messages',
  {
    id: id(),
    chat_id: text('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    author: text('author', { enum: ['owner', 'agent', 'docket'] }).notNull(),
    turn_id: text('turn_id').references(() => chat_turns.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: ['text', 'card', 'line'] }).notNull(),
    body: text('body').notNull(),
    ref_json: text('ref_json'),
    created_at: text('created_at').notNull(),
  },
  (t) => [
    index('chat_messages_page').on(t.chat_id, t.created_at, t.id),
    index('chat_messages_turn').on(t.turn_id),
    check('chat_messages_author', oneOf('author', ['owner', 'agent', 'docket'])),
    check('chat_messages_kind', oneOf('kind', ['text', 'card', 'line'])),
    check('chat_messages_body_bytes', sql`length(cast("body" AS blob)) <= 32768`),
  ],
);

export const chat_attachments = sqliteTable(
  'chat_attachments',
  {
    id: id(),
    chat_id: text('chat_id').notNull(),
    message_id: text('message_id').references(() => chat_messages.id, { onDelete: 'set null' }),
    recipient_agent: text('recipient_agent'),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    kind: text('kind', { enum: ['image', 'pdf', 'text'] }).notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    path: text('path').notNull(),
    pdf_text: text('pdf_text'),
    pdf_reason: text('pdf_reason'),
    created_at: text('created_at').notNull(),
  },
  (t) => [
    index('chat_attachments_message').on(t.message_id),
    index('chat_attachments_chat').on(t.chat_id, t.created_at),
  ],
);

/** Host-reported tracked paths for each chat's code checkout (DKT-761). */
export const chat_mention_catalogs = sqliteTable('chat_mention_catalogs', {
  chat_id: text('chat_id')
    .primaryKey()
    .references(() => chats.id, { onDelete: 'cascade' }),
  active_json: text('active_json').notNull().default('[]'),
  active_snapshot: text('active_snapshot'),
  pending_json: text('pending_json'),
  pending_snapshot: text('pending_snapshot'),
  pending_index: integer('pending_index').notNull().default(0),
  updated_at: text('updated_at').notNull(),
});

// DKT-441: worker storage. The host runner writes dispatch lifecycle in later tickets.
export const worker_machines = sqliteTable(
  'worker_machines',
  {
    id: id(),
    project_key: text('project_key').references(() => projects.key, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['local', 'ssh', 'box'] }).notNull(),
    config_json: text('config_json').notNull().default('{}'),
    slots: integer('slots'),
    sort: integer('sort').notNull(),
    hourly_price_usd: real('hourly_price_usd'),
    weekly_cap_usd: real('weekly_cap_usd'),
    state: text('state').notNull().default('unknown'),
    facts_json: text('facts_json').notNull().default('{}'),
    last_seen: text('last_seen'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    index('worker_machines_project_sort').on(t.project_key, t.sort),
    check('worker_machines_kind', oneOf('kind', ['local', 'ssh', 'box'])),
    check('worker_machines_slots', sql`"slots" IS NULL OR ("slots" >= 1 AND "slots" <= 100)`),
    check('worker_machines_sort', sql`"sort" >= 0`),
    check(
      'worker_machines_hourly_price',
      sql`"hourly_price_usd" IS NULL OR "hourly_price_usd" >= 0`,
    ),
    check('worker_machines_weekly_cap', sql`"weekly_cap_usd" IS NULL OR "weekly_cap_usd" >= 0`),
  ],
);

export const box_project_settings = sqliteTable(
  'box_project_settings',
  {
    id: id(),
    machine_id: text('machine_id')
      .notNull()
      .references(() => worker_machines.id, { onDelete: 'cascade' }),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    settings_json: text('settings_json').notNull(),
    version: integer('version').notNull(),
  },
  (t) => [
    uniqueIndex('box_project_machine_key').on(t.machine_id, t.project_key),
    check('box_project_json', sql`json_valid(settings_json)`),
  ],
);

export const worker_settings = sqliteTable(
  'worker_settings',
  {
    project_key: text('project_key')
      .primaryKey()
      .references(() => projects.key, { onDelete: 'cascade' }),
    started_by: text('started_by', { enum: ['orca', 'docket'] })
      .notNull()
      .default('orca'),
    total_workers: integer('total_workers'),
    role_agents_json: text('role_agents_json').notNull().default('{}'),
    own_starts: text('own_starts', { enum: ['over_cap_after_confirm', 'within_caps'] })
      .notNull()
      .default('over_cap_after_confirm'),
    remote_sign_in_json: text('remote_sign_in_json').notNull().default('{}'),
    memory_threshold_mb: integer('memory_threshold_mb'),
    held: integer('held', { mode: 'boolean' }).notNull().default(false),
    version: version(),
    ...timestamps,
  },
  () => [
    check('worker_settings_started_by', oneOf('started_by', ['orca', 'docket'])),
    check(
      'worker_settings_total',
      sql`"total_workers" IS NULL OR ("total_workers" >= 1 AND "total_workers" <= 100)`,
    ),
    check(
      'worker_settings_own_starts',
      oneOf('own_starts', ['over_cap_after_confirm', 'within_caps']),
    ),
    check(
      'worker_settings_memory',
      sql`"memory_threshold_mb" IS NULL OR "memory_threshold_mb" >= 1`,
    ),
    check('worker_settings_held', sql`"held" IN (0,1)`),
  ],
);

export const worker_epic_holds = sqliteTable(
  'worker_epic_holds',
  {
    item_id: text('item_id')
      .primaryKey()
      .references(() => items.id, { onDelete: 'cascade' }),
    held: integer('held', { mode: 'boolean' }).notNull().default(true),
    version: version(),
    ...timestamps,
  },
  () => [check('worker_epic_holds_held', sql`"held" IN (0,1)`)],
);

export const dispatches = sqliteTable(
  'dispatches',
  {
    id: id(),
    project_key: text('project_key')
      .notNull()
      .references(() => projects.key, { onDelete: 'cascade' }),
    item_id: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    run_id: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    machine_id: text('machine_id').references(() => worker_machines.id, { onDelete: 'set null' }),
    box_name: text('box_name'),
    agent: text('agent'),
    model: text('model'),
    state: text('state', {
      enum: [
        'queued',
        'starting',
        'working',
        'waiting',
        'parked',
        'stalled',
        'ending',
        'ended',
        'lost',
      ],
    }).notNull(),
    reason: text('reason').notNull(),
    brief_document_version_id: text('brief_document_version_id').references(
      () => document_versions.id,
      { onDelete: 'set null' },
    ),
    requested_by: text('requested_by').notNull(),
    restarts: integer('restarts').notNull().default(0),
    last_output: text('last_output'),
    last_output_at: text('last_output_at'),
    last_write_at: text('last_write_at'),
    box_hours: real('box_hours'),
    cost_usd: real('cost_usd'),
    created_at: text('created_at').notNull(),
    ended_at: text('ended_at'),
    end_reason: text('end_reason'),
    end_outcome: text('end_outcome'),
    runner_id: text('runner_id'),
    claim_request_hash: text('claim_request_hash'),
    lease_token_hash: text('lease_token_hash'),
    lease_until: text('lease_until'),
    output_sequence: integer('output_sequence').notNull().default(0),
    output_hash: text('output_hash'),
    process_state: text('process_state'),
    turn_state: text('turn_state'),
    state_observed_at: text('state_observed_at'),
    box_state: text('box_state'),
    box_observed_at: text('box_observed_at'),
    /** DKT-527: what the sweep found on a box whose record closed, until "deleted" clears it. */
    box_finding: text('box_finding', {
      enum: ['work_not_on_origin', 'work_unreadable', 'delete_failed'],
    }),
    box_finding_at: text('box_finding_at'),
    /** DKT-530: a start that has neither worked nor ended yet. */
    start_open: integer('start_open', { mode: 'boolean' }).notNull().default(false),
    /** DKT-530: failed starts in a row since a box failed this ticket, and the last one's machine. */
    box_failures: integer('box_failures').notNull().default(0),
    failed_machine_id: text('failed_machine_id'),
    /** DKT-687: when the owner stopped this worker; cleared by a later message's wake. */
    stopped_by_owner_at: text('stopped_by_owner_at'),
    /** DKT-730: when Docket released the open lead after its runner's own end; read as a loss. */
    lead_released_at: text('lead_released_at'),
    version: version(),
    updated_at: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('dispatches_one_open_role')
      .on(t.item_id, t.role)
      .where(sql`"state" NOT IN ('ended','lost')`),
    index('dispatches_project_state').on(t.project_key, t.state),
    index('dispatches_machine_state').on(t.machine_id, t.state),
    check(
      'dispatches_state',
      oneOf('state', [
        'queued',
        'starting',
        'working',
        'waiting',
        'parked',
        'stalled',
        'ending',
        'ended',
        'lost',
      ]),
    ),
  ],
);

/** Failed box starts in a row per provider name (DKT-530). A runner heartbeat never writes it. */
export const worker_provider_health = sqliteTable(
  'worker_provider_health',
  {
    provider: text('provider').primaryKey(),
    failures: integer('failures').notNull(),
    message: text('message').notNull(),
    last_failure_at: text('last_failure_at').notNull(),
    version: version(),
    ...timestamps,
  },
  () => [check('worker_provider_health_failures', sql`"failures" >= 0`)],
);

/** One price-stable generation per reserved cloud box (DKT-450). */
export const worker_boxes = sqliteTable(
  'worker_boxes',
  {
    id: id(),
    dispatch_id: text('dispatch_id')
      .notNull()
      .references(() => dispatches.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    resolved_settings_json: text('resolved_settings_json'),
    provider: text('provider').notNull(),
    machine_id: text('machine_id').references(() => worker_machines.id, { onDelete: 'set null' }),
    hourly_price_usd: real('hourly_price_usd'),
    reserved_at: text('reserved_at').notNull(),
    started_at: text('started_at'),
    ended_at: text('ended_at'),
    hours: real('hours'),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('worker_boxes_dispatch_generation').on(t.dispatch_id, t.generation),
    uniqueIndex('worker_boxes_one_open')
      .on(t.dispatch_id)
      .where(sql`"ended_at" IS NULL`),
    index('worker_boxes_open_provider')
      .on(t.provider, t.ended_at)
      .where(sql`"ended_at" IS NULL`),
    index('worker_boxes_ended_at')
      .on(t.ended_at, t.provider)
      .where(sql`"ended_at" IS NOT NULL`),
    check('worker_boxes_generation', sql`"generation" >= 1`),
    check('worker_boxes_hourly_price', sql`"hourly_price_usd" IS NULL OR "hourly_price_usd" >= 0`),
    check('worker_boxes_hours', sql`"hours" IS NULL OR "hours" >= 0`),
  ],
);

export const worker_sessions = sqliteTable('worker_sessions', {
  id: id(),
  dispatch_id: text('dispatch_id')
    .notNull()
    .references(() => dispatches.id, { onDelete: 'cascade' }),
  agent: text('agent').notNull(),
  model: text('model'),
  acp_session_id: text('acp_session_id'),
  mcp_session_id: text('mcp_session_id'),
  started_at: text('started_at').notNull(),
  ended_at: text('ended_at'),
  end_reason: text('end_reason'),
  usage_json: text('usage_json'),
  version: version(),
  ...timestamps,
});

export const worker_messages = sqliteTable(
  'worker_messages',
  {
    id: id(),
    dispatch_id: text('dispatch_id')
      .notNull()
      .references(() => dispatches.id, { onDelete: 'cascade' }),
    from: text('from', { enum: ['owner', 'producer', 'docket'] }).notNull(),
    body: text('body').notNull(),
    state: text('state', { enum: ['queued', 'delivered'] }).notNull(),
    version: version(),
    ...timestamps,
  },
  () => [
    check('worker_messages_from', oneOf('from', ['owner', 'producer', 'docket'])),
    check('worker_messages_state', oneOf('state', ['queued', 'delivered'])),
    check('worker_messages_body_bytes', sql`length(cast("body" AS blob)) <= 32768`),
  ],
);

export const capacity_facts = sqliteTable(
  'capacity_facts',
  {
    id: id(),
    kind: text('kind', { enum: ['github', 'agent_limit'] }).notNull(),
    key: text('key').notNull(),
    value_json: text('value_json').notNull(),
    reset_at: text('reset_at'),
    observed_at: text('observed_at').notNull(),
    version: version(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('capacity_facts_kind_key').on(t.kind, t.key),
    check('capacity_facts_kind', oneOf('kind', ['github', 'agent_limit'])),
  ],
);
