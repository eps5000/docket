/** DKT-206: one source-backed view of future owner work and host-installed requirements. */
import type { OwnerStep } from '@docket/shared';
import type { SharedPartKind } from '@docket/shared';
import type { Db } from '../db/client.js';
import { targetPaths } from './knock-on-matching.js';
import type { ItemRow } from './model.js';
import { openByUrgency, waitingFor } from './questions/state.js';

export const HOST_INSTALLED_ROOTS = [
  'tools/docket-sync',
  'tools/docket-relay',
  'tools/docket-promote',
  'tools/docket-chats',
] as const;

/** Explicit declarations carry attribution; derived steps retain their own source kind. */
export function declaredOwnerSteps(item: ItemRow): OwnerStep[] {
  if (!item.owner_steps) return [];
  return JSON.parse(item.owner_steps) as OwnerStep[];
}

/** Historical production close declarations remain in storage, not active asks. */
function obsoleteProductionOwnerStep(step: Pick<OwnerStep, 'kind' | 'target'>): boolean {
  return (
    step.target === 'production_smoke' &&
    (step.kind === 'release_review' || step.kind === 'owner_decision')
  );
}

// Strip only recognizable production instructions at clause boundaries. Unknown prose
// may contain a separate owner action, so keep it. Never rewrite the audit record.
const productionActions = [
  'accept the production release',
  'update production(?: and verify there)?',
  '(?:(?:run|perform) (?:the )?)?production smoke(?: test| check)?',
  'verify (?:in|on) production',
];
const productionClause = new RegExp(
  String.raw`(^|(?<=[.!?;\n])\s*)(?:please\s+)?(?:${productionActions.join('|')})(?:[.!?;:,]\s*|\s+(?:and|then)\s+|$)`,
  'gi',
);

export function visibleOwnerSteps(steps: OwnerStep[]): OwnerStep[] {
  return steps.flatMap((step) => {
    if (!obsoleteProductionOwnerStep(step)) return [step];
    const text = step.text.trim().replace(productionClause, '$1').trim();
    return text ? [{ ...step, text }] : [];
  });
}

/** Host-installed roots touched by the item's registered shared-change paths. */
export function hostInstallTargets(db: Db, item: ItemRow): string[] {
  const rows = db.sqlite
    .prepare(
      `SELECT DISTINCT p.key, p.kind, p.paths
       FROM item_shared_changes c JOIN shared_parts p
         ON p.project_key = ? AND (c.part_key = p.key OR c.part_key LIKE p.key || '.%')
       WHERE c.item_id = ? AND p.archived_at IS NULL`,
    )
    .all(item.project_key, item.id) as { key: string; kind: SharedPartKind; paths: string }[];
  return hostInstallTargetsFromParts(rows);
}

export function hostInstallTargetsFromParts(
  rows: { key: string; kind: SharedPartKind; paths: string }[],
): string[] {
  const roots = new Set<string>();
  for (const row of rows) {
    const paths = targetPaths({
      key: row.key,
      kind: row.kind,
      paths: JSON.parse(row.paths) as string[],
    });
    for (const root of HOST_INSTALLED_ROOTS) {
      if (
        paths.some((path) => {
          const canonical = path.toLowerCase();
          return canonical === root || canonical.startsWith(`${root}/`);
        })
      )
        roots.add(root);
    }
  }
  return HOST_INSTALLED_ROOTS.filter((root) => roots.has(root));
}

export function missingHostInstallSteps(db: Db, item: ItemRow): string[] {
  const declared = declaredOwnerSteps(item);
  return hostInstallTargets(db, item).filter(
    (target) => !declared.some((step) => step.kind === 'host_install' && step.target === target),
  );
}

/** Open human-review and question records are already declarations in their own right. */
export function ownerStepsOf(db: Db, item: ItemRow): OwnerStep[] {
  const steps = visibleOwnerSteps(declaredOwnerSteps(item));
  const review = db.sqlite
    .prepare(
      `SELECT id, text FROM hr_items
       WHERE item_id = ? AND state IN ('declared', 'ready')
         AND (kind = 'release_accept' OR ? = 'Epic')
       ORDER BY position, id`,
    )
    .all(item.id, item.type) as { id: string; text: string }[];
  for (const row of review)
    steps.push({ kind: 'release_review', target: row.id, text: row.text, source: 'human_review' });
  // DKT-654: its own open questions, needed first, and those that wait for it as their ticket.
  const r = { db, now: new Date().toISOString() };
  const questions = [
    ...openByUrgency(r, item.id).map(({ question }) => question),
    ...waitingFor(r, item.id).filter((question) => question.item_id !== item.id),
  ];
  for (const row of questions)
    steps.push({ kind: 'owner_decision', target: row.id, text: row.text, source: 'question' });
  if (item.type === 'Epic' && item.status === 'planning') {
    steps.push({
      kind: 'epic_ready',
      target: item.id,
      text: `Move ${item.id} to Ready after planning verification.`,
      source: 'workflow',
    });
  }
  return steps;
}
