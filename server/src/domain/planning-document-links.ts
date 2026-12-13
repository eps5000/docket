import type { PlanningDocumentLink } from '@docket/shared';
import type { Db } from '../db/client.js';

export type OpenQuestionLink = { itemId: string; questionId: string };

const roleOf = (name: string): PlanningDocumentLink['role'] => {
  const lower = name.toLowerCase();
  if (lower.startsWith('prototype')) return 'prototype';
  if (lower === 'spec.md') return 'spec';
  if (lower === 'plan.md') return 'plan';
  return 'other';
};

const order = (a: PlanningDocumentLink, b: PlanningDocumentLink) =>
  ['prototype', 'spec', 'plan', 'other'].indexOf(a.role) -
    ['prototype', 'spec', 'plan', 'other'].indexOf(b.role) || a.name.localeCompare(b.name);

/** The question's own planning-set versions win over later document edits. */
export function planningDocumentLinks(
  db: Db,
  questions: readonly OpenQuestionLink[],
): ReadonlyMap<string, readonly PlanningDocumentLink[]> {
  if (questions.length === 0) return new Map();
  const ids = [...new Set(questions.map((q) => q.questionId))];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.sqlite
    .prepare(
      `SELECT q.id, q.item_id, q.form, i.status
       FROM questions q JOIN items i ON i.id = q.item_id
       WHERE q.id IN (${placeholders}) AND i.type = 'Epic'
         AND q.answer IS NULL AND q.withdrawn_at IS NULL`,
    )
    .all(...ids) as { id: string; item_id: string; form: string | null; status: string }[];
  const planningEpics = [
    ...new Set(rows.filter((row) => row.status === 'planning').map((row) => row.item_id)),
  ];
  const latest = new Map<string, PlanningDocumentLink[]>();
  if (planningEpics.length) {
    const epicPlaceholders = planningEpics.map(() => '?').join(',');
    const versions = db.sqlite
      .prepare(
        `SELECT d.item_id, d.name, v.id AS document_version_id
         FROM documents d JOIN document_versions v ON v.document_id = d.id
         WHERE d.item_id IN (${epicPlaceholders}) AND d.kind = 'planning'
           AND v.version_no = (SELECT MAX(v2.version_no) FROM document_versions v2 WHERE v2.document_id = d.id)`,
      )
      .all(...planningEpics) as { item_id: string; name: string; document_version_id: string }[];
    for (const version of versions) {
      const links = latest.get(version.item_id) ?? [];
      links.push({
        name: version.name,
        document_version_id: version.document_version_id,
        role: roleOf(version.name),
      });
      latest.set(version.item_id, links);
    }
    for (const links of latest.values()) links.sort(order);
  }
  const result = new Map<string, readonly PlanningDocumentLink[]>();
  for (const row of rows) {
    if (row.status !== 'planning') continue;
    let pinned: { name: string; document_version_id: string }[] | undefined;
    if (row.form) {
      try {
        const form: unknown = JSON.parse(row.form);
        if (form && typeof form === 'object' && 'form' in form) {
          const inner = form.form;
          if (
            inner &&
            typeof inner === 'object' &&
            'kind' in inner &&
            inner.kind === 'approve_planning_set' &&
            'documents' in inner &&
            Array.isArray(inner.documents)
          ) {
            pinned = inner.documents.filter(
              (doc): doc is { name: string; document_version_id: string } =>
                !!doc &&
                typeof doc === 'object' &&
                typeof doc.name === 'string' &&
                typeof doc.document_version_id === 'string',
            );
          }
        }
      } catch {
        // An unreadable historical form cannot supply pinned versions.
      }
    }
    const links = pinned
      ? pinned.map((doc) => ({ ...doc, role: roleOf(doc.name) })).sort(order)
      : (latest.get(row.item_id) ?? []);
    if (links.length) result.set(row.id, links.slice(0, 4));
  }
  return result;
}
