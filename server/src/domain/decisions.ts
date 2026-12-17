/**
 * Decision records (BUILD_SPEC §5.14; MCP_SPEC §5.8; FR-041–FR-043): the
 * `decisions` service, and the one scope rule every reader uses.
 *
 * - **Scope inheritance:** an item sees the active records of its project,
 *   its epic (an epic also sees its own), its labels and itself
 *   (`inScopeOf`). `get_item`, `get_context`, `list_decisions in_scope_of`
 *   and the ticket's Decisions section all read through it.
 * - **Order:** owner records first, then newest (MCP_SPEC §5.8).
 * - **Authority:** agents publish `agent` records and may supersede or
 *   withdraw agent records; owner records are authoritative, so agents get
 *   `forbidden` and a pointer to `ask_owner`. The owner records `owner`
 *   decisions, confirms agent ones (`authority=owner`, `confirmed_at`) and
 *   may supersede or withdraw anything.
 * - **Events:** `decision.published`, `.confirmed`, `.superseded`,
 *   `.withdrawn` and (decision 38) `.acknowledged`, on the scope item (epic
 *   or item scope) or on the project. Each carries its inverse, so every
 *   owner action is undoable (§5.11).
 * - **Needs you (DKT-340):** recorded decisions do not become cards. Only a
 *   concrete agent project rule proposal with `Rule change:` and `Effect:`
 *   lines routes to a governance owner action. Historical acknowledgement
 *   and grouped-review fields remain stored without a migration.
 */
import { createHash } from 'node:crypto';
import {
  LIMITS,
  ToolError,
  isToolError,
  type DecisionPlace,
  type DecisionRecord,
  type DecisionScopeKind,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { type DecisionsService, type ReadContext, type ServiceDeps } from './contracts.js';
import { newId } from './ids.js';
import { callerName } from './model.js';
import { changeRefusal } from './questions/records.js';
import type { StoredQuestion } from './questions/state.js';
import { decisionBuildState, type BuildKind } from './decision-retirement.js';
import { buildLinkVersionBumps } from './decision-provenance.js';
import { ownerDecisionProvenance } from './decision-source-index.js';
import {
  ownerMessageInChat,
  registerDecisionAgentFingerprint,
  runningChatTurn,
  type Actor,
  type InverseOp,
  type Row,
  type WriteContext,
} from './write.js';
import {
  applicableGrants,
  grantHistory,
  confirmGrant,
  preapproveOwnerStep,
  withdrawGrant,
  reserveGrant,
  reconcileGrant,
  recordDelegatedChoice,
} from './owner-grants.js';

// ---- Rows and the record view ----

interface DecisionDbRow {
  id: string;
  project_key: string;
  scope_kind: DecisionScopeKind;
  scope_id: string | null;
  title: string;
  decision_md: string;
  rationale_md: string | null;
  authority: DecisionRecord['authority'];
  author: string;
  status: DecisionRecord['status'];
  supersedes_id: string | null;
  building_ticket_id: string | null;
  build_kind: BuildKind | null;
  superseded_by_id: string | null;
  confirmed_at: string | null;
  provenance: DecisionRecord['provenance'] | null;
  relayed_from: string | null;
  acknowledged_at: string | null;
  review_grouped: number;
  /** Decision 53: 1 on the record that pauses its project. */
  pauses_project: number;
  /** DKT-306: the question whose answer wrote it, and "every project". */
  question_id: string | null;
  all_projects: number;
  version: number;
  agent_version: number;
  created_at: string;
  /** DKT-653, DKT-668: only in what an agent reads; its status as the answers given leave it. */
  agent_status?: DecisionDbRow['status'];
}

/**
 * DKT-668: the decision a rule question names (DKT-653) is decided by that question's
 * answers alone while nothing else retired it: not a pause, active or superseded, and
 * superseded by no other decision that is not withdrawn. Its state is worked out, not
 * tracked: replaced while the answer is a rule (stored at project scope), in force
 * otherwise. The owner reads the answer as it is now, which `records.settle` stores as
 * the status; agents read the last answer they were given (`givenDecision`).
 * `alias` names `decision_records`.
 */
const decidedByAnswers = (alias: string) => `(${alias}.pauses_project = 0
  AND ${alias}.status IN ('active', 'superseded')
  AND EXISTS (SELECT 1 FROM questions nq WHERE nq.rule_replaces = ${alias}.id AND nq.decision_id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM decision_records nx WHERE nx.supersedes_id = ${alias}.id
    AND nx.status <> 'withdrawn' AND (nx.question_id IS NULL OR nx.question_id NOT IN
      (SELECT nq2.id FROM questions nq2 WHERE nq2.rule_replaces = ${alias}.id))))`;
/**
 * The decision of the last answer agents were given of question `q`: its current one
 * once read, else the one its current decision replaced in the same question (a change
 * supersedes, in its own question, only the decision of an answer that was given).
 */
const givenDecision = (
  q: string,
) => `(CASE WHEN ${q}.read_by_agent_at IS NOT NULL THEN ${q}.decision_id
  ELSE (SELECT gc.supersedes_id FROM decision_records gc JOIN decision_records gp ON gp.id = gc.supersedes_id
    WHERE gc.id = ${q}.decision_id AND gp.question_id = ${q}.id) END)`;
/** The rule answer that replaces `alias`, as the owner (`agents` false) or agents read it; null when none. */
const ruleSuccessor = (alias: string, agents: boolean) => `(SELECT rd.id FROM questions nq
  JOIN decision_records rd ON rd.id = ${agents ? givenDecision('nq') : 'nq.decision_id'}
  WHERE nq.rule_replaces = ${alias}.id AND nq.withdrawn_at IS NULL AND rd.scope_kind = 'project'
  ORDER BY nq.answered_at DESC, nq.id DESC LIMIT 1)`;
/**
 * A decision of an answer that was changed before an agent had it is superseded and
 * no decision names it: it was replaced by its question's current decision. Agents
 * never see it (`seenByAgents`).
 */
const changedAnswerSuccessor = (alias: string) => `(SELECT cq.decision_id FROM questions cq
  WHERE ${alias}.status = 'superseded' AND cq.id = ${alias}.question_id AND cq.withdrawn_at IS NULL
  AND cq.decision_id <> ${alias}.id)`;
const explicitSuccessor = (alias: string, seen: boolean) => `(SELECT n.id FROM decision_records n
  WHERE n.supersedes_id = ${alias}.id ${seen ? `AND ${seenByAgents('n')}` : ''}
  ORDER BY n.created_at DESC, n.id DESC LIMIT 1)`;

const SELECT = `SELECT d.*, CASE WHEN d.status = 'superseded' AND ${decidedByAnswers('d')}
  THEN ${ruleSuccessor('d', false)}
  ELSE COALESCE(${explicitSuccessor('d', false)}, ${changedAnswerSuccessor('d')}) END AS superseded_by_id
  FROM decision_records d`;

/**
 * DKT-570: what an agent reads. The decision of an answer reaches agents once its
 * answer was given: until then the answer is its own agent's to read first
 * (DKT-649), and the owner can still undo it. Once given, it is an ordinary owner
 * decision for every agent in its scope. A moot or withdrawn answer is never given,
 * so its decision never shows.
 *
 * DKT-668: an answer can be changed, so a question can have several decisions.
 * The one it names (`questions.decision_id`) is seen once the answer as it is now
 * was given. An earlier one was seen when a later decision of the same question
 * replaced it (`supersedes_id`): that happens only to an answer an agent had. One
 * that was changed before any agent had it is replaced without being named and
 * never shows. A question that names no decision counts for any of its own, as before.
 */
/**
 * The same rule as SQL, for any query an agent's input reaches: `alias` names
 * `decision_records`. Other places that take a decision ID from an agent use it.
 */
export const seenByAgents = (alias: string) =>
  `(${alias}.question_id IS NULL OR EXISTS (SELECT 1 FROM questions ga
  WHERE ga.id = ${alias}.question_id AND ga.withdrawn_at IS NULL
  AND ((ga.read_by_agent_at IS NOT NULL AND COALESCE(ga.decision_id, ${alias}.id) = ${alias}.id)
    OR EXISTS (SELECT 1 FROM decision_records gs
      WHERE gs.supersedes_id = ${alias}.id AND gs.question_id = ga.id))))`;
const GIVEN = `AND ${seenByAgents('d')}`;

/**
 * DKT-653: a decision an owner's answer superseded stays in force for agents
 * until that answer is given. The answer's decision is hidden from them until
 * then (`seenByAgents`), so otherwise they would see neither. The owner sees it
 * replaced at once. `alias` names `decision_records`.
 */
const supersededBy = (alias: string, seen: boolean) =>
  `EXISTS (SELECT 1 FROM decision_records n WHERE n.supersedes_id = ${alias}.id
  AND ${seen ? '' : 'NOT '}${seenByAgents('n')})`;
/** In force for agents: the answers they were given decide it (DKT-653, DKT-668). */
const inForceForAgents = (alias: string) => `(CASE WHEN ${decidedByAnswers(alias)}
  THEN ${ruleSuccessor(alias, true)} IS NULL
  ELSE (${alias}.status = 'active' OR (${alias}.status = 'superseded'
    AND ${supersededBy(alias, false)} AND NOT ${supersededBy(alias, true)})) END)`;
/**
 * DKT-668: the agent view, a decision's status as agents see it. Every agent read and
 * write goes through it (`inForce`, `decisionById(…, true)` and `agentView`): a
 * decision a rule names follows the last answer agents were given, and any other one
 * an answer superseded is held over until that answer is given (DKT-653).
 * `alias` names `decision_records`.
 */
export const agentStatus = (alias: string) => `(CASE WHEN ${inForceForAgents(alias)} THEN 'active'
  WHEN ${alias}.status = 'active' THEN 'superseded' ELSE ${alias}.status END)`;
/** In force for the reader: active, as the owner reads it or as agents see it. */
export const inForce = (alias: string, forAgent: boolean) =>
  forAgent ? `${agentStatus(alias)} = 'active'` : `${alias}.status = 'active'`;
/** What an agent reads: the agent view, and only a successor it may see. */
const AGENT_SELECT = `SELECT d.*, CASE WHEN ${decidedByAnswers('d')} THEN ${ruleSuccessor('d', true)}
  ELSE ${explicitSuccessor('d', true)} END AS superseded_by_id,
  ${agentStatus('d')} AS agent_status FROM decision_records d`;
const selectFor = (forAgent: boolean | undefined) => (forAgent ? AGENT_SELECT : SELECT);

/** DKT-668: the agent view of one decision (`agentStatus`); undefined when there is none. */
export function agentView(db: Db, id: string): DecisionRecord | undefined {
  return decisionById(db, id, true);
}

/** The fields whose change requires a new agent version in the write path. */
export function agentVersionFingerprint(db: Db, id: string): string | null {
  const view = agentView(db, id);
  if (!view) return null;
  const visible: Partial<DecisionRecord> = { ...view };
  delete visible.version;
  delete visible.source_event_seq;
  return JSON.stringify(visible);
}
registerDecisionAgentFingerprint(agentVersionFingerprint);

/** A question receipt can change older decisions without writing their rows. */
export function withGivenAnswerDecisionVersions(
  db: Db,
  questionId: string,
  give: () => void,
): void {
  const visible = db.sqlite
    .prepare(
      `WITH RECURSIVE affected(id) AS (
         SELECT id FROM decision_records WHERE question_id = ?
         UNION SELECT rule_replaces FROM questions WHERE id = ? AND rule_replaces IS NOT NULL
         UNION SELECT d.supersedes_id FROM decision_records d JOIN affected a ON d.id = a.id
           WHERE d.supersedes_id IS NOT NULL
       )
       SELECT DISTINCT d.id FROM affected a JOIN decision_records d ON d.id = a.id
       WHERE ${seenByAgents('d')}`,
    )
    .all(questionId, questionId) as { id: string }[];
  const before = visible.map(({ id }) => [id, agentVersionFingerprint(db, id)] as const);
  give();
  for (const [id, fingerprint] of before) {
    if (fingerprint !== agentVersionFingerprint(db, id))
      db.sqlite
        .prepare('UPDATE decision_records SET agent_version = agent_version + 1 WHERE id = ?')
        .run(id);
  }
}

const missing = (id: string) =>
  new ToolError('not_found', `No decision ${id}. Check it with list_decisions include_inactive.`);

/** DKT-570: an answer's decision that this caller may not see yet, so it reads as missing. */
function unseen(db: Db, actor: Actor, row: { id: string; question_id: string | null }): boolean {
  if (actor.kind !== 'agent' || !row.question_id) return false;
  return !db.sqlite
    .prepare(`SELECT 1 FROM decision_records d WHERE d.id = ? AND ${seenByAgents('d')}`)
    .get(row.id);
}

/** Owner records first, then newest. */
/** DKT-570: how an answer's decision is named in the feed; `docket-relay` matches it. */
const ANSWER_DECISION_SUMMARY = 'Owner kept an answer as a decision: ';

const ORDER = `ORDER BY CASE d.authority WHEN 'owner' THEN 0 ELSE 1 END, d.created_at DESC, d.id DESC`;

export function recordView(db: Db, d: DecisionDbRow): DecisionRecord {
  const build = decisionBuildState(db, d.building_ticket_id, d.build_kind);
  const own = d.agent_status ?? d.status;
  const retired = own === 'active' && build.state === 'retired';
  const provenance = ownerDecisionProvenance(db, { ...d, status: own });
  let sourceEventSeq = provenance.sourceEventSeq;
  if (sourceEventSeq !== null) {
    const sourceVersion = (d.confirmed_at ? 2 : 1) + provenance.acknowledgments;
    // Most owner decisions have no build-link writes. Their matching version
    // proves provenance without scanning the event log on every read.
    if (
      (d.agent_status === undefined ? d.version : d.agent_version) < sourceVersion ||
      ((d.agent_status === undefined ? d.version : d.agent_version) > sourceVersion &&
        (d.agent_status === undefined ? d.version : d.agent_version) !==
          sourceVersion + buildLinkVersionBumps(db, d.id))
    )
      sourceEventSeq = null;
  }
  return {
    id: d.id,
    project: d.project_key,
    // DKT-570: "every project" is a place of its own, stored on a project record.
    scope: d.all_projects ? { kind: 'all', id: null } : { kind: d.scope_kind, id: d.scope_id },
    title: d.title,
    decision_md: d.decision_md,
    rationale_md: d.rationale_md,
    authority: d.authority,
    author: d.author,
    status: retired ? 'retired' : own,
    building_ticket_id: d.building_ticket_id,
    build_kind: d.build_kind,
    build_state: build.state,
    retired_by: build.retired_by,
    supersedes_id: d.supersedes_id,
    superseded_by_id: d.superseded_by_id,
    created_at: d.created_at,
    confirmed_at: d.confirmed_at,
    ...(d.provenance ? { provenance: d.provenance } : {}),
    ...(d.relayed_from ? { relayed_from: d.relayed_from } : {}),
    version: d.agent_status === undefined ? d.version : d.agent_version,
    source_event_seq: sourceEventSeq,
  };
}

export function decisionById(db: Db, id: string, forAgent = false): DecisionRecord | undefined {
  const row = db.sqlite.prepare(`${selectFor(forAgent)} WHERE d.id = ?`).get(id) as
    DecisionDbRow | undefined;
  return row ? recordView(db, row) : undefined;
}

/** REST-only provenance projection. MCP decision records retain their existing shape. */
export function decisionChatSources(db: Db, records: DecisionRecord[]) {
  const candidates = new Map(
    records
      .filter(
        (record) =>
          record.provenance === 'relayed' &&
          /^chat:cm_[A-Za-z0-9]+$/.test(record.relayed_from ?? ''),
      )
      .map((record) => [record.id, record]),
  );
  const sources = new Map<
    string,
    {
      chat_provenance: {
        kind: 'owner_words_via_chat';
        message_id: string;
        chat_id: string;
        project: string;
        item_id: string | null;
      };
    }
  >();
  if (!candidates.size) return sources;
  const events = db.sqlite
    .prepare(
      `SELECT at, project_key, data FROM events
     WHERE type = 'decision.published' AND actor_kind = 'agent'
       AND project_key IN (SELECT value FROM json_each(?))
       AND json_extract(data, '$.owner_words_via_chat') = 1
       AND json_extract(data, '$.decision_id') IN (SELECT value FROM json_each(?))
     ORDER BY seq DESC LIMIT ?`,
    )
    .all(
      JSON.stringify([...new Set([...candidates.values()].map((record) => record.project))]),
      JSON.stringify([...candidates.keys()]),
      candidates.size,
    ) as {
    at: string;
    project_key: string | null;
    data: string;
  }[];
  for (const event of events) {
    const data = JSON.parse(event.data) as Record<string, unknown>;
    const record = candidates.get(data.decision_id as string);
    if (
      !record ||
      record.created_at !== event.at ||
      record.project !== event.project_key ||
      record.relayed_from !== `chat:${data.chat_message}` ||
      typeof data.chat_id !== 'string' ||
      typeof data.chat_turn !== 'string'
    )
      continue;
    const chatId = data.chat_id;
    const advisor = /^ch_a_([A-Z]{2,5})$/.exec(chatId);
    const epic = /^ch_e_(([A-Z]{2,5})-[1-9][0-9]*)$/.exec(chatId);
    if (!advisor && !epic) continue;
    sources.set(record.id, {
      chat_provenance: {
        kind: 'owner_words_via_chat',
        message_id: data.chat_message as string,
        chat_id: chatId,
        project: advisor?.[1] ?? epic![2]!,
        item_id: epic?.[1] ?? null,
      },
    });
  }
  return sources;
}

/**
 * DKT-570, for the owner's pages: the question each record's answer came from.
 * *Change* (DKT-668) is on the decision the answer names now, while it can be
 * changed; never on one a change replaced.
 */
function answerSources(db: Db, records: DecisionRecord[]) {
  const rows = records.length
    ? (db.sqlite
        .prepare(
          `SELECT q.*, d.id AS record_id FROM decision_records d
           JOIN questions q ON q.id = d.question_id
           WHERE d.id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(records.map((d) => d.id))) as (StoredQuestion & {
        record_id: string;
      })[])
    : [];
  return new Map(
    rows.map((row) => [
      row.record_id,
      {
        id: row.id,
        item_id: row.item_id,
        can_change: row.decision_id === row.record_id && changeRefusal(db, row) === null,
      },
    ]),
  );
}

// ---- Scope (the one rule) ----

/** What an item inherits from: the item row and its label names. */
export interface ScopeSubject {
  id: string;
  project_key: string;
  type: string;
  epic_id: string | null;
  labels: readonly string[];
}

/** The item's label names. */
export function labelsOf(db: Db, itemId: string): string[] {
  return (
    db.sqlite
      .prepare(
        `SELECT l.name FROM item_labels il JOIN labels l ON l.id = il.label_id
         WHERE il.item_id = ? ORDER BY l.name`,
      )
      .all(itemId) as { name: string }[]
  ).map((l) => l.name);
}

/**
 * A decision the owner's answer wrote on one of `epic`'s tickets: an epic shows
 * them too (DKT-570), although they apply only to their ticket.
 */
export const ticketAnswerOf = (epicId: string, d: DecisionRecord) =>
  d.scope.kind === 'item' && d.scope.id !== epicId;

/**
 * Every record that applies to an item: its project, every project (DKT-570),
 * its epic (and, for an epic, itself), its labels and the item. An epic also
 * lists the decisions its owner's answers wrote on its tickets, unless
 * `ticketAnswers` is false (`ticketAnswerOf` tells them apart). Active only
 * unless asked. `forAgent`: an answer's decision only once its answer was given.
 */
export function inScopeOf(
  db: Db,
  subject: ScopeSubject,
  opts: { includeInactive?: boolean; ticketAnswers?: boolean; forAgent?: boolean } = {},
): DecisionRecord[] {
  return scopeRows(db, subject, opts)
    .map((row) => recordView(db, row))
    .filter((row) => opts.includeInactive || row.status === 'active');
}

/** Keys sorted at every level, so a print doesn't depend on the order properties come in. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
  );
}

/**
 * DKT-571: eight hex characters of SHA-256 over decision records, field for field.
 */
export function decisionsPrint(records: readonly object[]): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(records)))
    .digest('hex')
    .slice(0, 8);
}

/**
 * DKT-571: the print of the decisions a reader sees on an item: every active record
 * `inScopeOf` gives that reader, whole, as an uncut `get_context` shows them. It is
 * conservative, not literally the part a reply shows: `get_item` shows only id, title
 * and authority, and a budgeted `get_context` can cut the list, so a change in a field
 * or a record a reply leaves out still brings the decisions part. An extra decisions
 * part is possible, a missed one isn't. It changes whenever the records do, with or
 * without an event on the item.
 *
 * `answers`: the decisions of answers this reply gives. Each travels as its answer
 * and is left out while it shows nothing more than the answer did when it was
 * published (version 1); a build link or any later write makes it count.
 *
 */
export function decisionPrint(
  db: Db,
  itemId: string,
  forAgent: boolean,
  answers: readonly string[] = [],
): string {
  const item = db.sqlite
    .prepare('SELECT id, project_key, type, epic_id FROM items WHERE id = ?')
    .get(itemId) as Omit<ScopeSubject, 'labels'>;
  const rows = scopeRows(db, { ...item, labels: labelsOf(db, itemId) }, { forAgent });
  const shown = rows.flatMap((row) => {
    const record = recordView(db, row);
    if (record.status !== 'active') return [];
    if (answers.includes(record.id) && record.version === 1) return [];
    return [record];
  });
  return decisionsPrint(shown);
}

function scopeRows(
  db: Db,
  subject: ScopeSubject,
  opts: { includeInactive?: boolean; ticketAnswers?: boolean; forAgent?: boolean },
): DecisionDbRow[] {
  const epics = [subject.epic_id, subject.type === 'Epic' ? subject.id : null].filter(
    (x): x is string => x !== null,
  );
  const ticketAnswers = subject.type === 'Epic' && opts.ticketAnswers !== false;
  return db.sqlite
    .prepare(
      `${selectFor(opts.forAgent)} WHERE ${opts.includeInactive ? '' : `${inForce('d', !!opts.forAgent)} AND`} (
           d.all_projects = 1 OR (d.project_key = ? AND (
           d.scope_kind = 'project'
           OR (d.scope_kind = 'epic' AND d.scope_id IN (SELECT value FROM json_each(?)))
           OR (d.scope_kind = 'item' AND d.scope_id = ?)
           OR (d.scope_kind = 'label' AND d.scope_id IN (SELECT value FROM json_each(?)))
           OR (? AND d.scope_kind = 'item' AND d.question_id IS NOT NULL
             AND d.scope_id IN (SELECT id FROM items WHERE epic_id = ?)))))
         ${opts.forAgent ? GIVEN : ''} ${ORDER}`,
    )
    .all(
      subject.project_key,
      JSON.stringify(epics),
      subject.id,
      JSON.stringify(subject.labels),
      ticketAnswers ? 1 : 0,
      subject.id,
    ) as DecisionDbRow[];
}

/**
 * The records of exactly one place (an epic's own, a label's, the project-wide
 * ones, or those for every project, from whichever project recorded them).
 */
export function ofScope(
  db: Db,
  project: string,
  scope: { kind: DecisionPlace; id?: string | null },
  opts: { includeInactive?: boolean; forAgent?: boolean } = {},
): DecisionRecord[] {
  const status = `${opts.includeInactive ? '' : `AND ${inForce('d', !!opts.forAgent)}`} ${opts.forAgent ? GIVEN : ''}`;
  const select = selectFor(opts.forAgent);
  const rows =
    scope.kind === 'all'
      ? db.sqlite.prepare(`${select} WHERE d.all_projects = 1 ${status} ${ORDER}`).all()
      : db.sqlite
          .prepare(
            `${select} WHERE d.project_key = ? AND d.scope_kind = ? AND d.scope_id IS ?
             AND d.all_projects = 0 ${status} ${ORDER}`,
          )
          .all(project, scope.kind, scope.kind === 'project' ? null : (scope.id ?? null));
  return (rows as DecisionDbRow[])
    .map((row) => recordView(db, row))
    .filter((row) => opts.includeInactive || row.status === 'active');
}

// ---- Validation helpers ----

function validation(message: string, fields: Record<string, string>): ToolError {
  return new ToolError('validation', message, { details: { fields } });
}

function requireProject(db: Db, key: string): void {
  const p = db.sqlite
    .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
    .get(key);
  if (!p) {
    throw new ToolError('not_found', `No project ${key}. Check the key with list_projects.`);
  }
}

interface ItemCore {
  id: string;
  project_key: string;
  type: string;
  epic_id: string | null;
}

function itemCore(db: Db, id: string): ItemCore | undefined {
  return db.sqlite
    .prepare(
      `SELECT i.id, i.project_key, i.type, i.epic_id FROM items i JOIN projects p ON p.key = i.project_key
       WHERE i.id = ? AND p.deleted_at IS NULL`,
    )
    .get(id) as ItemCore | undefined;
}

/** The scope must exist and belong to `project` (MCP_SPEC §5.8: `validation`). */
function checkScope(
  db: Db,
  project: string,
  scope: { kind: DecisionPlace; id?: string | undefined },
): string | null {
  if (scope.kind === 'project' || scope.kind === 'all') return null;
  const id = scope.id ?? '';
  if (!id) {
    throw validation(`A ${scope.kind} scope needs its id.`, { 'scope.id': 'required' });
  }
  if (scope.kind === 'label') {
    const label = db.sqlite
      .prepare('SELECT name FROM labels WHERE project_key = ? AND name = ?')
      .get(project, id);
    if (!label) {
      throw validation(
        `No label "${id}" in ${project}. Use an existing label, or create it with upsert_label first.`,
        { 'scope.id': 'no such label in this project' },
      );
    }
    return id;
  }
  const item = itemCore(db, id);
  if (!item) {
    throw validation(`No item ${id}. Check the ID with search_items.`, {
      'scope.id': 'no such item',
    });
  }
  if (item.project_key !== project) {
    throw validation(
      `${id} is in ${item.project_key}, not ${project}. Publish it in ${item.project_key}, or pick a scope in ${project}.`,
      { 'scope.id': 'in another project' },
    );
  }
  if (scope.kind === 'epic' && item.type !== 'Epic') {
    throw validation(`${id} is a ${item.type}, not an epic. Use scope kind "item" for it.`, {
      'scope.kind': 'not an epic',
    });
  }
  return id;
}

// ---- Cursor ----

const encodeCursor = (offset: number) =>
  Buffer.from(JSON.stringify({ d: offset }), 'utf8').toString('base64url');

function decodeCursor(cursor: string): number {
  try {
    const o = (JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { d?: unknown }).d;
    if (typeof o === 'number' && Number.isInteger(o) && o >= 0) return o;
  } catch {
    // fall through
  }
  throw validation(
    'That cursor is not valid here. Pass next_cursor from the previous list_decisions, or leave it out.',
    { cursor: 'not a list_decisions cursor' },
  );
}

// ---- Events ----

const short = (t: string) => (t.length > 80 ? `${t.slice(0, 79)}…` : t);

/** Epic and item records log on that item; project and label records on the project. */
function where(d: { project_key: string; scope_kind: string; scope_id: string | null }) {
  const onItem = d.scope_kind === 'epic' || d.scope_kind === 'item' ? d.scope_id : null;
  return { item_id: onItem, project_key: d.project_key };
}

/**
 * DKT-570: the decision an owner's answer already wrote, when an agent records
 * the same answer again: its question named in `relayed_from`, or the same
 * text. The agent gets that one back and nothing is written.
 */
function answerRecorded(
  db: Db,
  input: { project: string; decision: string; relayed_from?: string | undefined },
): DecisionRecord | undefined {
  // Only an answer that was given: before that, its decision would hand it over.
  // DKT-653: one in force for agents (also held over while its replacement isn't
  // given), or one a given answer superseded, which comes back as superseded.
  const where = `${agentStatus('d')} IN ('active', 'superseded') AND (d.project_key = ? OR d.all_projects = 1) ${GIVEN}`;
  const asked = /\bq_[A-Za-z0-9]+/.exec(input.relayed_from ?? '')?.[0];
  const row = (
    asked
      ? db.sqlite
          .prepare(
            // DKT-668: the last decision agents were given for it, also while a change waits.
            `SELECT d.id FROM questions q JOIN decision_records d ON d.id = ${givenDecision('q')}
             WHERE q.id = ? AND ${where}`,
          )
          .get(asked, input.project)
      : undefined
  ) as { id: string } | undefined;
  const same =
    row ??
    (db.sqlite
      .prepare(
        `SELECT d.id FROM decision_records d WHERE d.question_id IS NOT NULL AND ${where}
         AND d.decision_md = ? ORDER BY ${inForce('d', true)} DESC, d.created_at DESC LIMIT 1`,
      )
      .get(input.project, input.decision.trim()) as { id: string } | undefined);
  // What the agent may read: a held-over decision names no successor.
  return same ? decisionById(db, same.id, true) : undefined;
}

const ownerOnly = (what: string) =>
  new ToolError(
    'forbidden',
    `${what} is an owner decision; agents can't change it. To challenge it, use ask_owner.`,
  );

// ---- The service ----

export function createDecisionsService(deps: ServiceDeps): DecisionsService {
  const writtenView = (w: WriteContext, id: string) =>
    decisionById(w.db, id, w.actor.kind === 'agent')!;
  /** The record, or `not_found`; `conflict` with `current` on a stale expected version. */
  function load(w: WriteContext, id: string, expected?: number): DecisionDbRow {
    const stored = w.get('decision_records', id) as DecisionDbRow | undefined;
    if (stored && unseen(w.db, w.actor, stored)) throw missing(id);
    if (w.actor.kind === 'agent' && stored) {
      const seen = agentView(w.db, id)!;
      if (expected !== undefined && seen.version !== expected)
        throw new ToolError(
          'conflict',
          `${id} changed since you read it (now v${seen.version}, you sent v${expected}). Read the current state and retry only if your change still makes sense.`,
          { current: seen },
        );
      return stored;
    }
    try {
      return w.checkVersion('decision_records', id, expected) as unknown as DecisionDbRow;
    } catch (err) {
      // This refusal sends the stored row back: leave out what DKT-646 added to it.
      if (!isToolError(err) || !err.current) throw err;
      const current = { ...(err.current as Row) };
      delete current.question_id;
      delete current.all_projects;
      throw new ToolError(err.code, err.message, { current });
    }
  }

  function mustBeActive(db: Db, row: DecisionDbRow, verb: string, actor?: Actor): void {
    const effective = decisionById(db, row.id)!;
    if (actor?.kind === 'agent') {
      const seen = agentView(db, row.id)!;
      // DKT-653, DKT-668: an answer agents don't have yet changes it: say only that it exists.
      if (seen.status !== effective.status)
        throw new ToolError(
          'conflict',
          seen.status === 'active'
            ? `${row.id} can't be ${verb} now: the owner answered a question that replaces it, and Docket gives that answer to its own agent first. Follow ${row.id} until then, and check list_decisions again later.`
            : `${row.id} can't be ${verb} now: the owner answered a question about it, and Docket gives that answer to its own agent first. Until then ${row.id} is ${seen.status}, as list_decisions shows it.`,
          { current: seen },
        );
      if (seen.status !== 'active')
        throw new ToolError(
          'conflict',
          `${row.id} is already ${seen.status}; only an active decision can be ${verb}. List the active ones with list_decisions.`,
          { current: seen },
        );
      return;
    }
    if (effective.status !== 'active') {
      throw new ToolError(
        'conflict',
        `${row.id} is already ${effective.status}; only an active decision can be ${verb}. List the active ones with list_decisions.`,
        { current: effective },
      );
    }
  }

  return {
    ownerRead(r, records) {
      const sources = decisionChatSources(r.db, records);
      const asked = answerSources(r.db, records);
      return records.map((record) => ({
        ...record,
        ...sources.get(record.id),
        ...(asked.has(record.id) ? { question: asked.get(record.id)! } : {}),
        ...(record.scope.kind === 'all' ? { all_projects: true } : {}),
      }));
    },
    listGrants: applicableGrants,
    grantHistory,
    confirmGrant,
    preapproveOwnerStep,
    withdrawGrant,
    reserveGrant: (w, input) => reserveGrant(w, input, deps),
    reconcileGrant,
    recordDelegatedChoice,
    publish(w, input, opts) {
      const owner = w.actor.kind === 'owner';
      const agent = w.actor.kind === 'agent';
      if (!owner && !agent) {
        throw new ToolError('forbidden', 'Only the owner or an agent can record a decision.');
      }
      requireProject(w.db, input.project);
      if (agent && input.scope.kind === 'all') {
        throw new ToolError(
          'forbidden',
          'Only the owner decides for every project. To propose it, use ask_owner with reach all.',
        );
      }
      if (agent) {
        const recorded = answerRecorded(w.db, input);
        if (recorded) return recorded;
      }
      const provenance = input.provenance ?? 'agent';
      const relayedFrom = input.relayed_from?.trim();
      if (provenance === 'relayed' && (!agent || !relayedFrom || relayedFrom.length > 200)) {
        throw validation(
          'A relayed owner instruction needs relayed_from of at most 200 characters from an agent.',
          {
            relayed_from: 'required when provenance is relayed; 1 to 200 characters',
          },
        );
      }
      if (provenance !== 'relayed' && input.relayed_from !== undefined) {
        throw validation(
          'relayed_from is only for provenance relayed. Remove it or choose relayed.',
          {
            relayed_from: 'only with provenance relayed',
          },
        );
      }
      const turn = provenance === 'relayed' ? runningChatTurn(w.db, w.actor, w.now) : null;
      const sourceId = /^(?:chat:)?(cm_[A-Za-z0-9]+)$/.exec(relayedFrom ?? '')?.[1];
      const ownerWordsViaChat = !!(turn && sourceId && ownerMessageInChat(w.db, turn, sourceId));
      const scopeId = checkScope(w.db, input.project, input.scope);
      const buildingTicket = input.building_ticket_id
        ? itemCore(w.db, input.building_ticket_id)
        : null;
      if (input.build_kind && !input.building_ticket_id) {
        throw validation('build_kind needs building_ticket_id.', {
          building_ticket_id: 'required',
        });
      }
      if (
        input.building_ticket_id &&
        (!buildingTicket ||
          buildingTicket.project_key !== input.project ||
          buildingTicket.type === 'Epic')
      ) {
        throw validation('The building ticket must be a ticket in this project.', {
          building_ticket_id: 'not a ticket in this project',
        });
      }
      const author = owner ? 'owner' : callerName(w.db, w.actor);
      const inverse: InverseOp[] = [];

      // Superseding: agents only agent records; the owner anything (§5.14).
      let old: DecisionDbRow | null = null;
      if (input.supersedes) {
        const row = w.get('decision_records', input.supersedes) as DecisionDbRow | undefined;
        if (!row || unseen(w.db, w.actor, row)) {
          throw new ToolError(
            'not_found',
            `No decision ${input.supersedes}. Check it with list_decisions include_inactive.`,
          );
        }
        // DKT-653: a decision for every project may replace one of any project.
        if (row.project_key !== input.project && input.scope.kind !== 'all') {
          throw validation(
            `${row.id} is in ${row.project_key}, not ${input.project}. Supersede it from its own project.`,
            { supersedes: 'in another project' },
          );
        }
        if (agent && row.authority === 'owner') throw ownerOnly(row.id);
        mustBeActive(w.db, row, 'superseded', w.actor);
        // Decision 53: rewording a pause keeps the project paused; only resuming lifts it.
        if (row.pauses_project === 1 && input.scope.kind !== 'project') {
          throw validation(
            `${row.id} pauses all of ${row.project_key}, so its replacement must be project-wide. To lift it, resume the project.`,
            { 'scope.kind': 'must be project' },
          );
        }
        old = row;
      }

      const id = newId('dec', new Date(w.now).getTime());
      const title = input.title.trim();
      const all = input.scope.kind === 'all';
      // DKT-570: only the owner's answer links a decision to its question.
      const answerOf = owner ? (opts?.questionId ?? null) : null;
      inverse.push(
        w.insert('decision_records', {
          id,
          project_key: input.project,
          // DKT-570: every project is a project record that applies everywhere.
          scope_kind: all ? 'project' : input.scope.kind,
          scope_id: scopeId,
          title,
          decision_md: input.decision.trim(),
          rationale_md: input.rationale?.trim() || null,
          authority: owner ? 'owner' : 'agent',
          author,
          status: 'active',
          supersedes_id: old?.id ?? null,
          building_ticket_id: buildingTicket?.id ?? null,
          build_kind: buildingTicket ? (input.build_kind ?? 'code') : null,
          confirmed_at: null,
          provenance: agent ? provenance : null,
          relayed_from:
            provenance === 'relayed'
              ? ownerWordsViaChat
                ? `chat:${sourceId}`
                : relayedFrom
              : null,
          acknowledged_at: null,
          review_grouped: 0,
          pauses_project: opts?.pausesProject || old?.pauses_project === 1 ? 1 : 0,
          question_id: answerOf,
          all_projects: all ? 1 : 0,
          version: 1,
        }),
      );
      const record = {
        project_key: input.project,
        scope_kind: all ? 'project' : input.scope.kind,
        scope_id: scopeId,
      };
      const who = owner ? 'Owner' : ownerWordsViaChat ? 'Owner words via chat' : author;
      if (old) {
        // The old record first, so undo restores it after removing the new one.
        const oldInverse = w.update('decision_records', old.id, { status: 'superseded' });
        w.event({
          type: 'decision.superseded',
          summary: `${who} superseded ${old.id}: ${short(old.title)}`,
          ...where(old),
          data: {
            decision_id: old.id,
            superseded_by: id,
            status: { old: 'active', new: 'superseded' },
          },
          inverse: [oldInverse],
          objects: [{ kind: 'decision', id: old.id }],
        });
      }
      w.event({
        type: 'decision.published',
        // DKT-570: an answer's decision says so; the relay counts it as part of the answer.
        summary: answerOf
          ? `${ANSWER_DECISION_SUMMARY}${short(title)}`
          : `${who} recorded a decision: ${short(title)}`,
        ...where(record),
        data: {
          decision_id: id,
          authority: owner ? 'owner' : 'agent',
          ...(agent ? { provenance } : {}),
          ...(ownerWordsViaChat
            ? {
                chat_message: sourceId,
                chat_id: turn!.chat_id,
                owner_words_via_chat: true,
              }
            : {}),
          scope: { kind: input.scope.kind, id: scopeId },
          ...(old ? { supersedes: old.id } : {}),
        },
        inverse,
        objects: [{ kind: 'decision', id }],
      });
      return writtenView(w, id);
    },

    list(r: ReadContext, input) {
      requireProject(r.db, input.project);
      const includeInactive = input.include_inactive ?? false;
      const forAgent = r.actor.kind !== 'owner';
      let all: DecisionRecord[];
      if (input.in_scope_of) {
        const item = itemCore(r.db, input.in_scope_of);
        if (!item) {
          throw new ToolError(
            'not_found',
            `No item ${input.in_scope_of}. Check the ID with search_items.`,
          );
        }
        if (item.project_key !== input.project) {
          throw validation(
            `${item.id} is in ${item.project_key}, not ${input.project}. List ${item.project_key}'s decisions instead.`,
            { in_scope_of: 'in another project' },
          );
        }
        all = inScopeOf(
          r.db,
          { ...item, labels: labelsOf(r.db, item.id) },
          { includeInactive, forAgent },
        );
        if (input.scope) {
          const s = input.scope;
          all = all.filter(
            (d) =>
              d.scope.kind === s.kind &&
              (s.kind === 'project' || s.kind === 'all' || d.scope.id === s.id),
          );
        }
      } else if (input.scope) {
        all = ofScope(r.db, input.project, input.scope, { includeInactive, forAgent });
      } else {
        // DKT-570: with the records for every project, wherever they were recorded.
        all = (
          r.db.sqlite
            .prepare(
              `${selectFor(forAgent)} WHERE (d.project_key = ? OR d.all_projects = 1) ${includeInactive ? '' : `AND ${inForce('d', forAgent)}`} ${forAgent ? GIVEN : ''} ${ORDER}`,
            )
            .all(input.project) as DecisionDbRow[]
        )
          .map((row) => recordView(r.db, row))
          .filter((row) => includeInactive || row.status === 'active');
      }
      const limit = input.limit ?? LIMITS.page_default;
      const offset = input.cursor ? decodeCursor(input.cursor) : 0;
      return {
        items: all.slice(offset, offset + limit),
        next_cursor: offset + limit < all.length ? encodeCursor(offset + limit) : null,
      };
    },

    setBuild(w, input) {
      const row = load(w, input.decision_id, input.expected_version);
      if (w.actor.kind !== 'agent' && w.actor.kind !== 'owner') {
        throw new ToolError(
          'forbidden',
          'Only the owner or an agent can link a decision to its building ticket.',
        );
      }
      if (w.actor.kind === 'agent' && row.authority === 'owner') throw ownerOnly(row.id);
      if (row.pauses_project === 1) {
        throw validation('A project pause must be lifted by the owner, not retired by delivery.', {
          decision_id: 'project pause cannot have a building ticket',
        });
      }
      if (row.status !== 'active' || w.actor.kind === 'agent')
        mustBeActive(w.db, row, 'linked to a building ticket', w.actor);
      const ticketId = input.building_ticket_id;
      const ticket = ticketId ? itemCore(w.db, ticketId) : null;
      if (
        ticketId &&
        (!ticket || ticket.project_key !== row.project_key || ticket.type === 'Epic')
      ) {
        throw validation("The building ticket must be a ticket in the decision's project.", {
          building_ticket_id: 'not a ticket in this project',
        });
      }
      if (!ticketId && input.build_kind) {
        throw validation('build_kind needs building_ticket_id.', {
          building_ticket_id: 'required',
        });
      }
      const kind = ticketId ? (input.build_kind ?? 'code') : null;
      if (row.building_ticket_id === ticketId && row.build_kind === kind)
        return writtenView(w, row.id);
      const inverse = w.update('decision_records', row.id, {
        building_ticket_id: ticketId,
        build_kind: kind,
      });
      w.event({
        type: 'decision.build_linked',
        summary: `${callerName(w.db, w.actor)} set ${row.id}'s building ticket to ${ticketId ?? 'none'}`,
        ...where(row),
        data: { decision_id: row.id, building_ticket_id: ticketId, build_kind: kind },
        inverse: [inverse],
        objects: [{ kind: 'decision', id: row.id }],
      });
      return writtenView(w, row.id);
    },

    withdraw(w, input) {
      const row = load(w, input.decision_id, input.expected_version);
      if (w.actor.kind === 'agent' && row.authority === 'owner') throw ownerOnly(row.id);
      if (w.actor.kind !== 'agent' && w.actor.kind !== 'owner') {
        throw new ToolError('forbidden', 'Only the owner or an agent can withdraw a decision.');
      }
      mustBeActive(w.db, row, 'withdrawn', w.actor);
      const who = w.actor.kind === 'owner' ? 'Owner' : callerName(w.db, w.actor);
      const reason = input.reason.trim();
      const lifting = row.pauses_project === 1;
      const inverse = w.update('decision_records', row.id, {
        status: 'withdrawn',
        // Decision 53: aging restarts from this moment, and undo puts it back.
        ...(lifting ? { pause_lifted_at: w.now } : {}),
      });
      w.event({
        type: 'decision.withdrawn',
        summary: `${who} withdrew a decision: ${short(row.title)}${reason ? ` (${short(reason)})` : ''}`,
        ...where(row),
        data: { decision_id: row.id, reason, status: { old: 'active', new: 'withdrawn' } },
        inverse: [inverse],
        objects: [{ kind: 'decision', id: row.id }],
      });
      if (lifting) {
        // However it's withdrawn, the history says the project resumed.
        w.event({
          type: 'project.updated',
          summary: `Owner resumed project ${row.project_key}`,
          project_key: row.project_key,
          data: {
            old: { paused: true },
            new: { paused: false },
            decision_id: row.id,
          },
          inverse: [{ op: 'update', table: 'decision_records', id: row.id, set: {} }],
          objects: [
            { kind: 'project', id: row.project_key },
            { kind: 'decision', id: row.id },
          ],
        });
      }
      return writtenView(w, row.id);
    },

    confirm(w, input) {
      if (w.actor.kind !== 'owner') {
        throw new ToolError(
          'forbidden',
          'Only the owner can confirm a decision. To propose one, use publish_decision.',
        );
      }
      const row = load(w, input.decision_id, input.expected_version);
      mustBeActive(w.db, row, 'confirmed');
      if (row.authority === 'owner') {
        throw new ToolError(
          'conflict',
          `${row.id} is already an owner decision; there is nothing to confirm.`,
          { current: decisionById(w.db, row.id) },
        );
      }
      const inverse = w.update('decision_records', row.id, {
        authority: 'owner',
        confirmed_at: w.now,
      });
      w.event({
        type: 'decision.confirmed',
        summary: `Owner confirmed a decision: ${short(row.title)}`,
        ...where(row),
        data: {
          decision_id: row.id,
          authority: { old: 'agent', new: 'owner' },
          author: row.author,
        },
        inverse: [inverse],
        objects: [{ kind: 'decision', id: row.id }],
      });
      return decisionById(w.db, row.id)!;
    },

    acknowledge(w, input) {
      if (w.actor.kind !== 'owner') {
        throw new ToolError('forbidden', 'Only the owner can acknowledge a decision.');
      }
      const ids = [...new Set(input.decision_ids)];
      // Check them all first, so one stale record leaves the rest untouched.
      const rows = ids.map((id) => {
        const row = load(w, id);
        mustBeActive(w.db, row, 'acknowledged');
        if (row.provenance === 'relayed') {
          throw new ToolError(
            'conflict',
            `${row.id} relays an owner instruction. Confirm, supersede or withdraw it instead of acknowledging it.`,
            { current: decisionById(w.db, row.id) },
          );
        }
        if (row.scope_kind !== 'project' || row.authority !== 'agent') {
          throw new ToolError(
            'conflict',
            `${row.id} isn't an agent's project-wide decision; only those wait for your review.`,
            { current: decisionById(w.db, row.id) },
          );
        }
        if (row.acknowledged_at !== null) {
          throw new ToolError('conflict', `${row.id} is already acknowledged.`, {
            current: decisionById(w.db, row.id),
          });
        }
        return row;
      });
      return rows.map((row) => {
        const inverse = w.update('decision_records', row.id, { acknowledged_at: w.now });
        w.event({
          type: 'decision.acknowledged',
          summary: `Owner acknowledged a decision by ${row.author}: ${short(row.title)}`,
          ...where(row),
          data: { decision_id: row.id, author: row.author },
          inverse: [inverse],
          objects: [{ kind: 'decision', id: row.id }],
        });
        return decisionById(w.db, row.id)!;
      });
    },
  };
}
