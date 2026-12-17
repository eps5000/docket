/**
 * IDs (BUILD_SPEC §4, MCP_SPEC §3 IDs; decision T4).
 * - Items are `<KEY>-<n>`, numbered per project through `projects.next_seq`
 *   inside the creating transaction.
 * - Everything else is a prefix plus a ULID. The agent-visible prefixes are
 *   fixed by MCP_SPEC §3; the rest name internal rows.
 */
import type Database from 'better-sqlite3';
import { ToolError } from '@docket/shared';
import { monotonicFactory } from 'ulid';

export const ID_PREFIXES = {
  // Agent-visible (MCP_SPEC §3).
  work_step: 'wst',
  check: 'chk',
  human_review: 'hr',
  run: 'run',
  question: 'q',
  link: 'lnk',
  document: 'doc',
  document_version: 'dv',
  packet: 'pkt',
  decision: 'dec',
  planning_approval: 'pap',
  owner_grant: 'grt',
  owner_grant_use: 'gru',
  question_relay: 'qrl',
  /** A run's declared resource (MCP_SPEC §4 Resource; BUILD_SPEC §4 `run_resources`). */
  resource: 'rsc',
  chat_message: 'cm',
  chat_attachment: 'ca',
  chat_turn: 'ct',
  worker_machine: 'wm',
  dispatch: 'dp',
  worker_session: 'ws',
  worker_message: 'msg',
  capacity_fact: 'cf',
  /** DKT-174: managed resource register intent/receipt. */
  registered_resource: 'rrg',
  resource_transfer_request: 'rrq',
  resource_renewal_request: 'rrn',
  /** An agent's proposed change to an agent file (decision 30; MCP_SPEC §5.10). */
  agent_file_proposal: 'afp',
  /** An onboarding session (decision 31; MCP_SPEC §5.11). */
  onboarding_session: 'onb',
  /** Decision 36 (MCP_SPEC §5.15; BUILD_SPEC §5.21): the registry, overlaps, leases, holds, findings. */
  shared_part: 'spt',
  part_overlap: 'pov',
  part_lease: 'pls',
  undeclared_hold: 'udh',
  radar_finding: 'rdf',
  /** Decision 37 (MCP_SPEC §5.16): an agent's proposed resolution of a problem. */
  resolution: 'prs',
  /** Decision 39: the owner's review of a declared change to an approved design. */
  design_review: 'drv',
  /** DKT-60 FR-107: an agent's proposal to move a human review item to an agent check. */
  review_move: 'rvm',
  /** DKT-60 FR-403: a lesson on an epic's postmortem (`epic_lessons`). */
  epic_lesson: 'lsn',
  // Internal.
  /** Decision 37: the owner's acknowledgement of a problem. */
  problem_ack: 'pak',
  /** DKT-60 FR-305: one readiness result per ticket checked. */
  readiness_result: 'rdy',
  /** An item's declared change to one shared part (decision 36). */
  item_shared_change: 'isc',
  mutation: 'mut',
  project: 'prj',
  acceptance: 'ac',
  label: 'lbl',
  item_label: 'il',
  plan_version: 'pv',
  subagent_log: 'sub',
  owner_note: 'note',
  commit: 'cmt',
  artifact: 'art',
  review_decision: 'rd',
  review_transfer: 'rtr',
  promotion: 'pro',
  packet_item: 'pki',
  packet_check_waiver: 'pcw',
  packet_attachment: 'pka',
  idempotency: 'idem',
  /** Agent setup (decision 29; BUILD_SPEC §4, §5.17): files, their versions, workflow versions, installs. */
  agent_file: 'af',
  agent_file_version: 'afv',
  project_workflow: 'wf',
  install: 'ins',
  /** Decision 30 (BUILD_SPEC §4, §5.19): instruction reports and drift records. */
  instruction_report: 'irp',
  drift: 'dft',
  /** A Jira import session (memory only; US9). */
  jira_import: 'imp',
  /** Reference for an `internal` error, quoted in its message (MCP_SPEC §6). */
  error_ref: 'e',
} as const;
export type IdKind = keyof typeof ID_PREFIXES;
export type IdPrefix = (typeof ID_PREFIXES)[IdKind];

const ulid = monotonicFactory();

/** A new `<prefix>_<ULID>`; `time` (ms) sets the ULID's timestamp part. */
export function newId(prefix: IdPrefix, time?: number): string {
  return `${prefix}_${ulid(time)}`;
}

const ITEM_ID = /^([A-Z]{2,5})-([1-9][0-9]*)$/;

export function isItemId(value: string): boolean {
  return ITEM_ID.test(value);
}

export function parseItemId(value: string): { project: string; n: number } | null {
  const m = ITEM_ID.exec(value);
  return m ? { project: m[1]!, n: Number(m[2]) } : null;
}

/**
 * Allocate the next `<KEY>-<n>` for a project. Must run inside the write
 * transaction that creates the item, so a rollback also returns the number.
 */
export function allocateItemId(sqlite: Database.Database, projectKey: string): string {
  if (!sqlite.inTransaction) {
    throw new Error('allocateItemId must run inside the creating transaction');
  }
  const row = sqlite
    .prepare(
      `UPDATE projects SET next_seq = next_seq + 1
       WHERE key = ? AND deleted_at IS NULL
       RETURNING next_seq - 1 AS n`,
    )
    .get(projectKey) as { n: number } | undefined;
  if (!row) {
    throw new ToolError('not_found', `No project ${projectKey}. Check the key with list_projects.`);
  }
  return `${projectKey}-${row.n}`;
}
