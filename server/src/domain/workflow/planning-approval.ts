import {
  ToolError,
  type PlanningFormInput,
  type PlanningQuestionForm,
  type QuestionChoice,
} from '@docket/shared';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Db } from '../../db/client.js';
import type { ServiceDeps } from '../contracts.js';
import { newId } from '../ids.js';
import { ms, requireItem } from '../model.js';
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

export function planningOwnerWaits(db: Db, epicId: string): number {
  const latest = db.sqlite
    .prepare(
      `SELECT invalidated_at FROM planning_approvals WHERE epic_id = ? AND kind = 'set'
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

/** Indexed, read-only projection. Absence of rows is the only legacy bridge case. */
export function planningApprovalFacts(db: Db, epicId: string): PlanningApprovalFacts {
  const rows = db.sqlite
    .prepare(
      `SELECT p.id, p.kind, p.documents_json, p.decision_id, p.approved_at,
              p.invalidated_at, p.invalidated_reason, d.authority, d.status AS decision_status,
              d.scope_kind AS decision_scope_kind, d.scope_id AS decision_scope_id,
              EXISTS (SELECT 1 FROM questions q WHERE q.id = p.question_id AND q.item_id = p.epic_id
                AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL) AS answered_question
       FROM planning_approvals p
       LEFT JOIN decision_records d ON d.id = p.decision_id
       WHERE p.epic_id = ? ORDER BY p.created_at DESC, p.id DESC`,
    )
    .all(epicId) as ApprovalRow[];
  const outcome = rows.find((row) => row.kind === 'outcomes');
  const set = rows.find((row) => row.kind === 'set');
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
    const latest = db.sqlite
      .prepare(
        `SELECT d.name, v.id AS document_version_id
         FROM documents d JOIN document_versions v ON v.document_id = d.id
         WHERE d.item_id = ? AND d.kind = 'planning'
           AND v.version_no = (SELECT max(x.version_no) FROM document_versions x WHERE x.document_id = d.id)`,
      )
      .all(epicId) as PinnedDocument[];
    const currentByName = new Map(latest.map((doc) => [doc.name, doc.document_version_id]));
    current =
      documents.some((doc) => doc.name === 'spec.md') &&
      documents.some((doc) => doc.name === 'plan.md') &&
      documents.every((doc) => currentByName.get(doc.name) === doc.document_version_id) &&
      latest
        .filter((doc) => doc.name.startsWith('prototype'))
        .every((doc) => documents.some((pin) => pin.name === doc.name));
  }
  return {
    has_rows: rows.length > 0,
    owner_outcomes_confirmed: ownerApproved(outcome),
    planning_set_submitted: !!set && set.invalidated_reason !== 'changes_requested',
    planning_set_approved: approved,
    approval_current: current,
    documents,
    decision_id: set?.decision_id ?? null,
  };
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
      `SELECT documents_json FROM planning_approvals WHERE epic_id = ? AND kind = 'set'
     AND approved_at IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epicId) as { documents_json: string } | undefined;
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
  const diff = parts.join('\n\n');
  return {
    diff: diff.length > 4000 ? `${diff.slice(0, 3985)}\n… (truncated)` : diff,
    full_versions,
  };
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
  if (form.kind === 'confirm_outcomes') return form;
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

/** Called by put_document in its transaction; approval history remains visible. */
export function invalidateOnDocumentChange(
  w: WriteContext,
  epicId: string,
  name: string,
  newVersion: string,
): InverseOp | null {
  const row = w.db.sqlite
    .prepare(
      `SELECT id, documents_json FROM planning_approvals WHERE epic_id = ? AND kind = 'set'
     AND approved_at IS NOT NULL AND invalidated_at IS NULL
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epicId) as { id: string; documents_json: string } | undefined;
  if (!row) return null;
  const old = pins(row.documents_json).find((doc) => doc.name === name);
  if (!old && !name.startsWith('prototype')) return null;
  if (old?.document_version_id === newVersion) return null;
  return w.update('planning_approvals', row.id, {
    invalidated_at: w.now,
    invalidated_reason: `${name} changed to ${newVersion}`,
  });
}

/** Submission is a write, so the facts turn from shaping to awaiting approval immediately. */
export function recordPlanningQuestion(
  w: WriteContext,
  epicId: string,
  questionId: string,
  form: PlanningQuestionForm,
): InverseOp {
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
    (form.kind === 'confirm_outcomes' ? 'Confirm outcomes' : 'Approve planning set');
  if (!accepted) {
    const inverse = w.update('planning_approvals', row.id, {
      invalidated_at: w.now,
      invalidated_reason: 'changes_requested',
    });
    return [inverse];
  }
  if (form.kind === 'approve_planning_set') {
    const current = currentPlanningDocuments(w.db, epicId);
    if (JSON.stringify(current) !== row.documents_json)
      throw new ToolError(
        'conflict',
        'The planning documents changed while the owner was answering. Ask for approval of the current versions.',
      );
  }
  const item = requireItem(w.db, epicId);
  const decision = deps.services().decisions.publish(w, {
    project: item.project_key,
    scope: { kind: 'epic', id: epicId },
    title:
      form.kind === 'confirm_outcomes'
        ? `Confirmed outcomes for ${epicId}`
        : `Approved planning set for ${epicId}`,
    decision:
      form.kind === 'confirm_outcomes'
        ? `The owner confirmed these outcomes: ${form.outcomes}`
        : `The owner approved these exact planning document versions: ${form.documents.map((doc) => `${doc.name} ${doc.document_version_id}`).join(', ')}.`,
  });
  const inverse = w.update('planning_approvals', row.id, {
    decision_id: decision.id,
    approved_at: w.now,
  });
  return [inverse];
}
