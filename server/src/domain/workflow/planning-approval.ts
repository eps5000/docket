import type { Db } from '../../db/client.js';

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
  authority: string | null;
  decision_status: string | null;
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
              p.invalidated_at, d.authority, d.status AS decision_status
       FROM planning_approvals p
       LEFT JOIN decision_records d ON d.id = p.decision_id
       WHERE p.epic_id = ? ORDER BY p.created_at DESC, p.id DESC`,
    )
    .all(epicId) as ApprovalRow[];
  const outcome = rows.find((row) => row.kind === 'outcomes');
  const set = rows.find((row) => row.kind === 'set');
  const ownerApproved = (row: ApprovalRow | undefined) =>
    !!row?.approved_at && row.authority === 'owner' && row.decision_status === 'active';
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
    planning_set_submitted: !!set,
    planning_set_approved: approved,
    approval_current: current,
    documents,
    decision_id: set?.decision_id ?? null,
  };
}
