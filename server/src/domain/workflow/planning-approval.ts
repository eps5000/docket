import {
  ToolError,
  isAgreedRule,
  type OutcomeEntry,
  type PlanningFormInput,
  type PlanningQuestionForm,
  type QuestionChoice,
} from '@docket/shared';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Db } from '../../db/client.js';
import { DECISION_MD_MAX } from '../../db/schema.js';
import type { ServiceDeps } from '../contracts.js';
import { newId } from '../ids.js';
import { ms, requireItem } from '../model.js';
import { CONFIRM_OUTCOMES, outcomesNow, outcomesToConfirm } from '../questions/rules.js';
import type { OutdatedRequest } from '../questions/retire.js';
import type { StoredQuestion } from '../questions/state.js';
import type { InverseOp, WriteContext } from '../write.js';

export interface PinnedDocument {
  name: string;
  document_version_id: string;
}

interface ApprovalRow {
  id: string;
  kind: 'outcomes' | 'set';
  documents_json: string;
  decision_id: string | null;
  approved_at: string | null;
  invalidated_at: string | null;
  invalidated_reason: string | null;
  authority: string | null;
  decision_status: string | null;
  decision_scope_kind: string | null;
  decision_scope_id: string | null;
  answered_question: number;
  /** DKT-658: its request was withdrawn before an answer (retired or withdrawn by its agent). */
  withdrawn_question: number;
}

export interface PlanningApprovalFacts {
  has_rows: boolean;
  owner_outcomes_confirmed: boolean;
  planning_set_submitted: boolean;
  planning_set_approved: boolean;
  approval_current: boolean;
  documents: PinnedDocument[];
  decision_id: string | null;
}

interface PageApproval {
  facts: PlanningApprovalFacts;
  legacy: boolean;
  owner_waits: number;
}

/** A page wrapper is per read, so no cached approval survives a write. */
const pageApprovals = new WeakMap<Db, Map<string, PageApproval>>();

/** One-time migration cohort. Newly planned epics never inherit DKT-188 approval. */
export function usesLegacyPlanningBridge(db: Db, epicId: string): boolean {
  const cached = pageApprovals.get(db)?.get(epicId);
  if (cached) return cached.legacy;
  return !!db.sqlite
    .prepare('SELECT 1 FROM planning_approval_legacy_epics WHERE epic_id = ?')
    .get(epicId);
}

export function planningOwnerWaits(db: Db, epicId: string): number {
  const cached = pageApprovals.get(db)?.get(epicId);
  if (cached) return cached.owner_waits;
  const latest = db.sqlite
    .prepare(
      `SELECT invalidated_at FROM planning_approvals INDEXED BY planning_approvals_latest_approved_set WHERE epic_id = ? AND kind = 'set'
     AND approved_at IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epicId) as { invalidated_at: string | null } | undefined;
  return latest?.invalidated_at ? 1 : 0;
}

function pins(raw: string): PinnedDocument[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (
      Array.isArray(value) &&
      value.every(
        (v) =>
          v &&
          typeof v === 'object' &&
          typeof v.name === 'string' &&
          typeof v.document_version_id === 'string',
      )
    )
      return value as PinnedDocument[];
  } catch {
    // An imported malformed record is never a current approval.
  }
  return [];
}

function latestApprovalRow(
  db: Db,
  epicId: string,
  kind: ApprovalRow['kind'],
): ApprovalRow | undefined {
  return db.sqlite
    .prepare(
      `SELECT p.id, p.kind, p.documents_json, p.decision_id, p.approved_at,
              p.invalidated_at, p.invalidated_reason, d.authority, d.status AS decision_status,
              d.scope_kind AS decision_scope_kind, d.scope_id AS decision_scope_id,
              EXISTS (SELECT 1 FROM questions q WHERE q.id = p.question_id AND q.item_id = p.epic_id
                AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL) AS answered_question,
              EXISTS (SELECT 1 FROM questions q WHERE q.id = p.question_id AND q.item_id = p.epic_id
                AND q.answered_at IS NULL AND q.withdrawn_at IS NOT NULL) AS withdrawn_question
       FROM planning_approvals p INDEXED BY planning_approvals_latest_kind
       LEFT JOIN decision_records d ON d.id = p.decision_id
       WHERE p.epic_id = ? AND p.kind = ? ORDER BY p.created_at DESC, p.id DESC LIMIT 1`,
    )
    .get(epicId, kind) as ApprovalRow | undefined;
}

function approvalFactsFromRows(
  epicId: string,
  outcome: ApprovalRow | undefined,
  set: ApprovalRow | undefined,
  latest: PinnedDocument[],
): PlanningApprovalFacts {
  const ownerApproved = (row: ApprovalRow | undefined) =>
    !!row?.approved_at &&
    row.answered_question === 1 &&
    row.authority === 'owner' &&
    row.decision_status === 'active' &&
    row.decision_scope_kind === 'epic' &&
    row.decision_scope_id === epicId;
  const documents = set ? pins(set.documents_json) : [];
  const approved = ownerApproved(set);
  let current = false;
  if (approved && !set?.invalidated_at && documents.length > 0) {
    const currentByName = new Map(latest.map((doc) => [doc.name, doc.document_version_id]));
    current =
      documents.some((doc) => doc.name === 'spec.md') &&
      documents.some((doc) => doc.name === 'plan.md') &&
      documents.every((doc) => currentByName.get(doc.name) === doc.document_version_id) &&
      latest
        .filter((doc) => doc.name.toLowerCase().startsWith('prototype'))
        .every((doc) => documents.some((pin) => pin.name === doc.name));
  }
  return {
    has_rows: !!outcome || !!set,
    owner_outcomes_confirmed: ownerApproved(outcome),
    // DKT-658: a request that was withdrawn, retired or not, leaves nothing to approve.
    planning_set_submitted:
      !!set && set.invalidated_reason !== 'changes_requested' && set.withdrawn_question !== 1,
    planning_set_approved: approved,
    approval_current: current,
    documents,
    decision_id: set?.decision_id ?? null,
  };
}

/** Indexed, read-only projection of only the latest outcome and set rows. */
export function planningApprovalFacts(db: Db, epicId: string): PlanningApprovalFacts {
  const cached = pageApprovals.get(db)?.get(epicId);
  if (cached) return cached.facts;
  const outcome = latestApprovalRow(db, epicId, 'outcomes');
  const set = latestApprovalRow(db, epicId, 'set');
  const latest =
    set?.approved_at && !set.invalidated_at
      ? (db.sqlite
          .prepare(
            `SELECT d.name, v.id AS document_version_id
         FROM documents d JOIN document_versions v ON v.document_id = d.id
         WHERE d.item_id = ? AND d.kind = 'planning'
           AND (d.name IN ('spec.md', 'plan.md') OR d.name LIKE 'prototype%')
           AND v.version_no = (SELECT max(x.version_no) FROM document_versions x WHERE x.document_id = d.id)`,
          )
          .all(epicId) as PinnedDocument[])
      : [];
  return approvalFactsFromRows(epicId, outcome, set, latest);
}

/** Five fixed indexed queries for all approval inputs on a bounded page. */
export function primePlanningApprovalPage(db: Db, visibleIds: readonly string[]): void {
  const cache = new Map<string, PageApproval>();
  pageApprovals.set(db, cache);
  if (visibleIds.length === 0) return;
  const epicIds = (
    db.sqlite
      .prepare(
        `SELECT DISTINCT CASE WHEN i.type = 'Epic' THEN i.id ELSE i.epic_id END AS epic_id
     FROM items i WHERE i.id IN (SELECT value FROM json_each(?))
       AND (i.type = 'Epic' OR i.epic_id IS NOT NULL)`,
      )
      .all(JSON.stringify(visibleIds)) as { epic_id: string }[]
  ).map((row) => row.epic_id);
  if (epicIds.length === 0) return;
  const ids = JSON.stringify(epicIds);
  const legacy = new Set(
    (
      db.sqlite
        .prepare(
          `SELECT epic_id FROM planning_approval_legacy_epics
     WHERE epic_id IN (SELECT value FROM json_each(?))`,
        )
        .all(ids) as { epic_id: string }[]
    ).map((row) => row.epic_id),
  );
  const rows = db.sqlite
    .prepare(
      `WITH wanted AS (SELECT value AS epic_id FROM json_each(?)),
          kinds(kind) AS (VALUES ('outcomes'), ('set'))
     SELECT w.epic_id, k.kind AS requested_kind, p.id, p.kind, p.documents_json,
            p.decision_id, p.approved_at, p.invalidated_at, p.invalidated_reason,
            d.authority, d.status AS decision_status, d.scope_kind AS decision_scope_kind,
            d.scope_id AS decision_scope_id,
            EXISTS (SELECT 1 FROM questions q WHERE q.id = p.question_id AND q.item_id = p.epic_id
              AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL) AS answered_question,
            EXISTS (SELECT 1 FROM questions q WHERE q.id = p.question_id AND q.item_id = p.epic_id
              AND q.answered_at IS NULL AND q.withdrawn_at IS NOT NULL) AS withdrawn_question
     FROM wanted w CROSS JOIN kinds k
     LEFT JOIN planning_approvals p ON p.id = (
       SELECT x.id FROM planning_approvals x INDEXED BY planning_approvals_latest_kind WHERE x.epic_id = w.epic_id AND x.kind = k.kind
       ORDER BY x.created_at DESC, x.id DESC LIMIT 1)
     LEFT JOIN decision_records d ON d.id = p.decision_id`,
    )
    .all(ids) as (ApprovalRow & { epic_id: string; requested_kind: ApprovalRow['kind'] })[];
  const byEpic = new Map<string, { outcome?: ApprovalRow; set?: ApprovalRow }>();
  for (const row of rows) {
    const group = byEpic.get(row.epic_id) ?? {};
    if (row.id) group[row.requested_kind === 'outcomes' ? 'outcome' : 'set'] = row;
    byEpic.set(row.epic_id, group);
  }
  const approved = db.sqlite
    .prepare(
      `SELECT w.value AS epic_id, p.invalidated_at FROM json_each(?) w
     LEFT JOIN planning_approvals p ON p.id = (
       SELECT x.id FROM planning_approvals x INDEXED BY planning_approvals_latest_approved_set
       WHERE x.epic_id = w.value AND x.kind = 'set' AND x.approved_at IS NOT NULL
       ORDER BY x.created_at DESC, x.id DESC LIMIT 1)`,
    )
    .all(ids) as { epic_id: string; invalidated_at: string | null }[];
  const waits = new Map(approved.map((row) => [row.epic_id, row.invalidated_at ? 1 : 0]));
  const docs = db.sqlite
    .prepare(
      `SELECT d.item_id AS epic_id, d.name, v.id AS document_version_id
     FROM documents d JOIN document_versions v ON v.document_id = d.id
     WHERE d.item_id IN (SELECT value FROM json_each(?)) AND d.kind = 'planning'
       AND (d.name IN ('spec.md', 'plan.md') OR d.name LIKE 'prototype%')
       AND v.version_no = (SELECT max(x.version_no) FROM document_versions x WHERE x.document_id = d.id)`,
    )
    .all(ids) as (PinnedDocument & { epic_id: string })[];
  const docsByEpic = new Map<string, PinnedDocument[]>();
  for (const doc of docs) {
    const list = docsByEpic.get(doc.epic_id) ?? [];
    list.push(doc);
    docsByEpic.set(doc.epic_id, list);
  }
  for (const epicId of epicIds) {
    const group = byEpic.get(epicId);
    cache.set(epicId, {
      facts: approvalFactsFromRows(
        epicId,
        group?.outcome,
        group?.set,
        docsByEpic.get(epicId) ?? [],
      ),
      legacy: legacy.has(epicId),
      owner_waits: waits.get(epicId) ?? 0,
    });
  }
}

function currentPlanningDocuments(db: Db, epicId: string): PinnedDocument[] {
  return db.sqlite
    .prepare(
      `SELECT d.name, v.id AS document_version_id FROM documents d
     JOIN document_versions v ON v.document_id = d.id
     WHERE d.item_id = ? AND d.kind = 'planning'
       AND v.version_no = (SELECT max(x.version_no) FROM document_versions x WHERE x.document_id = d.id)
       AND (d.name IN ('spec.md', 'plan.md') OR d.name LIKE 'prototype%')
     ORDER BY d.name`,
    )
    .all(epicId) as PinnedDocument[];
}

function changedLines(before: string, after: string): string {
  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  let first = 0;
  while (first < oldLines.length && first < newLines.length && oldLines[first] === newLines[first])
    first++;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > first && newEnd > first && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return [
    ...oldLines.slice(first, oldEnd).map((line) => `- ${line}`),
    ...newLines.slice(first, newEnd).map((line) => `+ ${line}`),
  ].join('\n');
}

function previewText(docsRoot: string, path: string | undefined): string {
  if (!path) return '';
  const root = resolve(docsRoot);
  const full = resolve(root, path);
  const inside = relative(root, full);
  if (
    !inside ||
    inside === '..' ||
    inside.startsWith(`..\\`) ||
    inside.startsWith('../') ||
    isAbsolute(inside)
  )
    throw new ToolError('conflict', 'A planning document has an invalid storage path.');
  // The owner can use the full-version links when a document is too large for a preview.
  if (statSync(full).size > 256_000)
    return '[Document too large for a diff preview; open the full version.]';
  return readFileSync(full, 'utf8');
}

/** Build the re-approval preview at submission time, never during a read. */
function reapprovalDiff(db: Db, docsRoot: string, epicId: string, current: PinnedDocument[]) {
  const approved = db.sqlite
    .prepare(
      `SELECT documents_json, invalidated_reason FROM planning_approvals INDEXED BY planning_approvals_latest_approved_set WHERE epic_id = ? AND kind = 'set'
     AND approved_at IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epicId) as { documents_json: string; invalidated_reason: string | null } | undefined;
  if (!approved) return null;
  const old = new Map(
    pins(approved.documents_json).map((doc) => [doc.name, doc.document_version_id]),
  );
  const parts: string[] = [];
  const full_versions: { name: string; url: string }[] = [];
  for (const doc of current) {
    const previous = old.get(doc.name);
    if (previous === doc.document_version_id) continue;
    if (previous)
      full_versions.push({
        name: `${doc.name} approved`,
        url: `/api/documents/${previous}/content`,
      });
    full_versions.push({
      name: `${doc.name} current`,
      url: `/api/documents/${doc.document_version_id}/content`,
    });
    const paths = db.sqlite
      .prepare(
        `SELECT v.id, v.path FROM document_versions v JOIN documents d ON d.id = v.document_id
       WHERE d.item_id = ? AND v.id IN (?, ?)`,
      )
      .all(epicId, previous ?? '', doc.document_version_id) as { id: string; path: string }[];
    const pathFor = (id: string) => paths.find((row) => row.id === id)?.path;
    const before = previous ? previewText(docsRoot, pathFor(previous)) : '';
    const after = previewText(docsRoot, pathFor(doc.document_version_id));
    parts.push(`${doc.name}:\n${changedLines(before, after)}`);
  }
  const reason = approved.invalidated_reason?.startsWith('Design change: ')
    ? `Reason: ${approved.invalidated_reason.slice('Design change: '.length)}`
    : null;
  const diff = [reason, ...parts].filter(Boolean).join('\n\n');
  return {
    diff: diff.length > 4000 ? `${diff.slice(0, 3985)}\n… (truncated)` : diff,
    full_versions,
  };
}

/** An approved design version is immutable to agents until they explicitly reopen it. */
export function assertDesignDocumentWritable(
  w: WriteContext,
  epicId: string,
  name: string,
  reopenApproval: boolean | undefined,
  reason: string | undefined,
): void {
  if (reopenApproval && !reason?.trim())
    throw new ToolError('validation', 'Give a reason when reopening planning approval.');
  if (w.actor.kind === 'owner') return;
  const row = w.db.sqlite
    .prepare(
      `SELECT documents_json FROM planning_approvals INDEXED BY planning_approvals_latest_approved_set WHERE epic_id = ? AND kind = 'set'
       AND approved_at IS NOT NULL AND invalidated_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epicId) as { documents_json: string } | undefined;
  if (
    !row ||
    (!name.toLowerCase().startsWith('prototype') &&
      !pins(row.documents_json).some((doc) => doc.name === name))
  )
    return;
  if (!reopenApproval)
    throw new ToolError(
      'approved_document_protected',
      `${name} is an approved design document. Put breakdown changes in workplan.md, or pass reopen_approval: true with a reason for a design change.`,
    );
}

/** Validate the exact set before ask_owner stores the owner question. */
export function preparePlanningForm(
  w: WriteContext,
  docsRoot: string,
  epicId: string,
  form: PlanningFormInput,
): PlanningQuestionForm {
  const item = requireItem(w.db, epicId);
  if (item.type !== 'Epic' || !['planning', 'progress', 'ready', 'review'].includes(item.status))
    throw new ToolError('validation', 'Planning approval questions belong on an open epic.');
  // DKT-648: each outcome applies to the epic or one of its tickets (FR-004).
  if (form.kind === 'confirm_outcomes')
    return { kind: form.kind, outcomes: outcomesToConfirm(w, item, form.outcomes) };
  const facts = planningApprovalFacts(w.db, epicId);
  if (!facts.owner_outcomes_confirmed)
    throw new ToolError(
      'clarify_incomplete',
      `${epicId} needs an answered owner question and confirmed outcomes before its planning set can be submitted.`,
    );
  const current = currentPlanningDocuments(w.db, epicId);
  if (
    !current.some((doc) => doc.name === 'spec.md') ||
    !current.some((doc) => doc.name === 'plan.md')
  )
    throw new ToolError('validation', `${epicId} needs both spec.md and plan.md before approval.`);
  const supplied = [...form.documents].sort((a, b) => a.name.localeCompare(b.name));
  if (JSON.stringify(current) !== JSON.stringify(supplied))
    throw new ToolError(
      'conflict',
      'The submitted spec, plan or prototype versions are not current. Read the latest document versions and ask again.',
    );
  return {
    ...form,
    documents: supplied,
    ...(reapprovalDiff(w.db, docsRoot, epicId, current) ?? {}),
  };
}

/** DKT-658: what changed between the versions a request pins and the current ones. */
function documentsChange(pinned: readonly PinnedDocument[], current: readonly PinnedDocument[]) {
  const was = new Map(pinned.map((doc) => [doc.name, doc.document_version_id]));
  const now = new Map(current.map((doc) => [doc.name, doc.document_version_id]));
  const parts = [
    ...current
      .filter((doc) => was.has(doc.name) && was.get(doc.name) !== doc.document_version_id)
      .map((doc) => `${doc.name} has a new version`),
    ...current.filter((doc) => !was.has(doc.name)).map((doc) => `${doc.name} was added`),
    ...pinned.filter((doc) => !now.has(doc.name)).map((doc) => `${doc.name} was removed`),
  ];
  return parts.length === 0
    ? null
    : parts.length === 1
      ? parts[0]!
      : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
}

/**
 * DKT-658: the open requests to approve `epicId`'s planning set whose pinned
 * spec, plan or prototype versions are no longer the current ones, with what
 * changed (`questions/retire.ts` retires them). The same set `onPlanningAnswer`
 * checks, so an approval never meets other versions than it names.
 */
export function outdatedPlanningRequests(w: WriteContext, epicId: string): OutdatedRequest[] {
  const open = w.db.sqlite
    .prepare(
      `SELECT q.*, p.documents_json FROM questions q
       JOIN planning_approvals p ON p.question_id = q.id AND p.epic_id = q.item_id
       WHERE q.item_id = ? AND q.answered_at IS NULL AND q.withdrawn_at IS NULL
         AND p.kind = 'set' AND p.approved_at IS NULL AND p.invalidated_at IS NULL
       ORDER BY q.created_at, q.id`,
    )
    .all(epicId) as (StoredQuestion & { documents_json: string })[];
  if (open.length === 0) return [];
  const current = currentPlanningDocuments(w.db, epicId);
  return open.flatMap(({ documents_json, ...question }) => {
    const changed = documentsChange(pins(documents_json), current);
    return changed ? [{ question: question as StoredQuestion, changed }] : [];
  });
}

/** Called by put_document in its transaction; approval history remains visible. */
export function invalidateOnDocumentChange(
  w: WriteContext,
  epicId: string,
  name: string,
  newVersion: string,
  fullPath?: string,
  reason?: string,
): { inverse: InverseOp; invalidated: boolean } | null {
  const row = w.db.sqlite
    .prepare(
      `SELECT id, documents_json, invalidated_at, decision_id FROM planning_approvals INDEXED BY planning_approvals_latest_approved_set WHERE epic_id = ? AND kind = 'set'
     AND approved_at IS NOT NULL
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epicId) as
    | {
        id: string;
        documents_json: string;
        invalidated_at: string | null;
        decision_id: string | null;
      }
    | undefined;
  if (!row || row.invalidated_at) return null;
  const old = pins(row.documents_json).find((doc) => doc.name === name);
  if (!old && !name.toLowerCase().startsWith('prototype')) return null;
  if (old?.document_version_id === newVersion) return null;
  if (fullPath && (name === 'spec.md' || name === 'plan.md') && row.decision_id) {
    const scope = w.db.sqlite
      .prepare(
        `SELECT 1 FROM scope_results s JOIN items i ON i.id = s.item_id
       WHERE i.epic_id = ? AND s.owner_choice = 'add' AND s.owner_decision_id = ? LIMIT 1`,
      )
      .get(epicId, row.decision_id);
    if (scope && readFileSync(fullPath, 'utf8').includes(row.decision_id)) {
      const next = pins(row.documents_json).map((pin) =>
        pin.name === name ? { ...pin, document_version_id: newVersion } : pin,
      );
      return {
        inverse: w.update('planning_approvals', row.id, { documents_json: JSON.stringify(next) }),
        invalidated: false,
      };
    }
  }
  return {
    inverse: w.update('planning_approvals', row.id, {
      invalidated_at: w.now,
      invalidated_reason: reason ? `Design change: ${reason}` : `${name} changed to ${newVersion}`,
    }),
    invalidated: true,
  };
}

/** Returning an epic to Planning ends its current document approval. The
 * outcome confirmation remains in history; a new packet must approve the
 * planning documents before the epic can become Ready again. */
export function resetPlanningSetOnReturn(w: WriteContext, epicId: string): InverseOp | null {
  const row = w.db.sqlite
    .prepare(
      `SELECT id FROM planning_approvals INDEXED BY planning_approvals_latest_approved_set
       WHERE epic_id = ? AND kind = 'set' AND approved_at IS NOT NULL
       AND invalidated_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epicId) as { id: string } | undefined;
  return row
    ? w.update('planning_approvals', row.id, {
        invalidated_at: w.now,
        invalidated_reason: 'Returned to Planning by owner',
      })
    : null;
}

/** Submission is a write, so the facts turn from shaping to awaiting approval immediately. */
export function recordPlanningQuestion(
  w: WriteContext,
  epicId: string,
  questionId: string,
  form: PlanningQuestionForm,
): InverseOp {
  const decisionText = planningDecisionText(form, questionId, epicId);
  if (decisionText.length > DECISION_MD_MAX)
    throw new ToolError(
      'validation',
      `The planning decision would exceed ${DECISION_MD_MAX} characters. Shorten the form and ask again.`,
    );
  const id = newId('pap', ms(w.now));
  const inverse = w.insert('planning_approvals', {
    id,
    epic_id: epicId,
    kind: form.kind === 'confirm_outcomes' ? 'outcomes' : 'set',
    question_id: questionId,
    documents_json: form.kind === 'approve_planning_set' ? form.documents : [],
    decision_id: null,
    approved_at: null,
    invalidated_at: null,
    invalidated_reason: null,
  });
  return inverse;
}

/** DKT-648: how far one confirmed outcome reaches, in the record. */
function outcomeLine(entry: OutcomeEntry, epicId: string): string {
  if (entry.reach === 'ticket') return `${entry.text} (for ${entry.ticket} only)`;
  if (!isAgreedRule(entry)) return `${entry.text} (for ${epicId})`;
  const where =
    entry.reach === 'all' ? 'every project' : `all of ${epicId.slice(0, epicId.lastIndexOf('-'))}`;
  return `${entry.text} (a rule for ${where}, question ${entry.question})`;
}

/** Keep decision reads useful while the question and approval row retain the complete payloads. */
function planningDecisionText(
  form: PlanningQuestionForm,
  questionId: string,
  epicId: string,
): string {
  if (form.kind === 'confirm_outcomes' && typeof form.outcomes !== 'string') {
    // Each outcome with its reach; the rules agreed on the way apart (FR-004).
    const outcomes = form.outcomes.filter((entry) => !isAgreedRule(entry));
    const rules = form.outcomes.filter(isAgreedRule);
    return [
      `The owner confirmed the outcomes in question ${questionId}:`,
      ...outcomes.map((entry, i) => `${i + 1}. ${outcomeLine(entry, epicId)}`),
      ...(rules.length > 0
        ? [
            '',
            'Rules agreed on the way, each in its own question; confirming the outcomes does not change them:',
            ...rules.map((entry) => `- ${outcomeLine(entry, epicId)}`),
          ]
        : []),
    ].join('\n');
  }
  if (form.kind === 'confirm_outcomes') {
    const prefix = `The owner confirmed the outcomes in question ${questionId}: `;
    const full = prefix + form.outcomes;
    if (full.length <= DECISION_MD_MAX) return full;
    const suffix = '… Full text in the question.';
    return (
      prefix +
      form.outcomes.slice(0, Math.max(0, DECISION_MD_MAX - prefix.length - suffix.length)) +
      suffix
    );
  }

  const prefix = `The owner approved planning document versions in question ${questionId}: `;
  const versions = form.documents.map((doc) => `${doc.name} ${doc.document_version_id}`);
  for (let shown = versions.length; shown >= 0; shown--) {
    const remaining = versions.length - shown;
    const suffix = remaining
      ? `${shown ? ', ' : ''}+${remaining} more (full list in question).`
      : '.';
    const text = prefix + versions.slice(0, shown).join(', ') + suffix;
    if (text.length <= DECISION_MD_MAX) return text;
  }
  return `${prefix}+${versions.length} more (full list in question).`;
}

/** Only the owner answer route can turn a submitted form into an owner decision. */
export function onPlanningAnswer(
  w: WriteContext,
  deps: ServiceDeps,
  epicId: string,
  questionId: string,
  form: PlanningQuestionForm | undefined,
  choice: QuestionChoice | null,
): InverseOp[] {
  if (!form) return [];
  if (w.actor.kind !== 'owner')
    throw new ToolError(
      'forbidden',
      'Only the owner can confirm outcomes or approve a planning set.',
    );
  const row = w.db.sqlite
    .prepare(
      'SELECT id, documents_json FROM planning_approvals WHERE question_id = ? AND epic_id = ?',
    )
    .get(questionId, epicId) as { id: string; documents_json: string } | undefined;
  if (!row)
    throw new ToolError(
      'conflict',
      'The planning question has no submitted approval record. Reload the epic.',
    );
  const accepted =
    choice?.option ===
    (form.kind === 'confirm_outcomes' ? CONFIRM_OUTCOMES : 'Approve planning set');
  if (!accepted) {
    const inverse = w.update('planning_approvals', row.id, {
      invalidated_at: w.now,
      invalidated_reason: 'changes_requested',
    });
    return [inverse];
  }
  if (form.kind === 'approve_planning_set') {
    // DKT-658: a changed set is retired when it changes; should it differ anyway, nothing is saved.
    const changed = documentsChange(
      pins(row.documents_json),
      currentPlanningDocuments(w.db, epicId),
    );
    if (changed)
      throw new ToolError(
        'conflict',
        `Docket can’t approve this planning set: ${changed} after you were asked. Nothing was saved. The agent asks again with the current versions.`,
      );
  }
  const item = requireItem(w.db, epicId);
  if (form.kind === 'confirm_outcomes' && typeof form.outcomes !== 'string') {
    // DKT-648: the owner confirms only the reach they were shown; each is worked out again.
    const now = outcomesNow(w, item, form.outcomes);
    const i = now.findIndex((entry) => entry.changed !== undefined);
    if (i >= 0)
      throw new ToolError(
        'conflict',
        `Outcome ${i + 1} changed since you were asked: ${now[i]!.changed} Nothing was saved. Choose Request changes, so the agent asks again with the outcomes as they are now.`,
      );
  }
  const decision = deps.services().decisions.publish(w, {
    project: item.project_key,
    scope: { kind: 'epic', id: epicId },
    title:
      form.kind === 'confirm_outcomes'
        ? `Confirmed outcomes for ${epicId}`
        : `Approved planning set for ${epicId}`,
    decision: planningDecisionText(form, questionId, epicId),
  });
  const inverse = w.update('planning_approvals', row.id, {
    decision_id: decision.id,
    approved_at: w.now,
  });
  return [inverse];
}
