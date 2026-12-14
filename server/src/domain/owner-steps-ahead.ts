/** DKT-351: one scoped, deterministic Overview read of future owner work. */
import {
  OWNER_STEPS_AHEAD_LIMIT,
  PREAPPROVABLE_HOST_TARGETS,
  type OverviewResponse,
  type OwnerStepAheadRow,
  type SharedPartKind,
} from '@docket/shared';
import { compareIds } from './links.js';
import {
  declaredOwnerSteps,
  hostInstallTargetsFromParts,
  obsoleteProductionOwnerStep,
} from './owner-step-requirements.js';
import { ownerStepApprovalStates } from './owner-grants.js';
import type { ItemRow } from './model.js';
import type { Scoped } from './views.js';

type Batch = OverviewResponse['owner_steps_ahead'];

const phaseOf = (item: ItemRow): OwnerStepAheadRow['phase'] | null => {
  if (item.status === 'ready' || (item.type === 'Epic' && item.status === 'planning'))
    return 'queued';
  if (item.status === 'progress' || item.status === 'review') return 'in_progress';
  return null;
};

function prerequisite(s: Scoped, item: ItemRow, kind: OwnerStepAheadRow['kind']): string {
  const blockers = [...s.index.state(item.id).blocked_by].sort(compareIds);
  if (blockers.length) return `${blockers.join(', ')} to clear.`;
  switch (kind) {
    case 'host_install':
      return 'the reviewed change to merge.';
    case 'release_review':
      return 'the agent to send the review packet.';
    case 'owner_decision':
      return 'the agent to bring the decision to you.';
    case 'epic_ready':
      return 'planning and independent verification to finish.';
  }
}

export function ownerStepsAhead(
  s: Scoped,
  limit = OWNER_STEPS_AHEAD_LIMIT,
  exactItems = false,
): Batch {
  const candidates = [...s.items.values()]
    .filter((item) => item.archived_at === null && phaseOf(item) !== null)
    .sort((a, b) => {
      const phase = phaseOf(a) === 'queued' ? 0 : 1;
      const other = phaseOf(b) === 'queued' ? 0 : 1;
      return phase - other || a.priority - b.priority || compareIds(a.id, b.id);
    });
  const rows: OwnerStepAheadRow[] = [];
  if (!candidates.length) return { count: 0, queued: 0, in_progress: 0, rows };
  const candidateIds = new Set(candidates.map((item) => item.id));
  const docketIds = new Set(
    candidates.filter((item) => item.project_key === 'DKT').map((item) => item.id),
  );
  const approvalStates = docketIds.size
    ? ownerStepApprovalStates(s.db, s.now, docketIds)
    : new Map<string, 'approved' | 'used'>();
  const projects = [...new Set(candidates.map((item) => item.project_key))];
  const projectHoles = projects.map(() => '?').join(', ');
  const wanted = JSON.stringify([...candidateIds]);
  const reviewScope = exactItems ? 'JOIN json_each(?) wanted ON wanted.value = h.item_id' : '';
  const scopeFilter = exactItems ? '' : `AND i.project_key IN (${projectHoles})`;
  const scopeArgs = exactItems ? [wanted] : projects;
  const reviewByItem = new Map<
    string,
    { id: string; text: string; state: string; kind: string }[]
  >();
  const reviews = s.db.sqlite
    .prepare(
      `SELECT h.item_id, h.id, h.text, h.state, h.kind FROM hr_items h
     JOIN items i ON i.id = h.item_id ${reviewScope}
     WHERE h.state IN ('declared', 'ready') ${scopeFilter}
       AND (i.status IN ('ready', 'progress', 'review')
            OR (i.type = 'Epic' AND i.status = 'planning'))
     ORDER BY h.item_id, h.position, h.id`,
    )
    .all(...scopeArgs) as {
    item_id: string;
    id: string;
    text: string;
    state: string;
    kind: string;
  }[];
  for (const review of reviews) {
    if (!candidateIds.has(review.item_id)) continue;
    const list = reviewByItem.get(review.item_id) ?? [];
    list.push(review);
    reviewByItem.set(review.item_id, list);
  }
  const partsByItem = new Map<string, { key: string; kind: SharedPartKind; paths: string }[]>();
  // Read changed keys once, then seek only those keys and their dot-delimited
  // ancestors through the project/key index. The former project-wide part
  // read grew with every unrelated registered part on the Work roll-up path.
  const changes = s.db.sqlite
    .prepare(
      `SELECT c.item_id, c.part_key, i.project_key
       FROM item_shared_changes c
       JOIN json_each(?) wanted ON wanted.value = c.item_id
       JOIN items i ON i.id = c.item_id`,
    )
    .all(wanted) as { item_id: string; part_key: string; project_key: string }[];
  if (changes.length) {
    const wantedParts = new Map<string, { project_key: string; key: string }>();
    for (const change of changes) {
      let key = change.part_key;
      while (key) {
        wantedParts.set(`${change.project_key}\0${key}`, { project_key: change.project_key, key });
        const dot = key.lastIndexOf('.');
        if (dot < 0) break;
        key = key.slice(0, dot);
      }
    }
    const parts = s.db.sqlite
      .prepare(
        `SELECT p.project_key, p.key, p.kind, p.paths FROM json_each(?) wanted
         JOIN shared_parts p INDEXED BY shared_parts_project_key
           ON p.project_key = json_extract(wanted.value, '$.project_key')
          AND p.key = json_extract(wanted.value, '$.key')
         WHERE p.archived_at IS NULL`,
      )
      .all(JSON.stringify([...wantedParts.values()])) as {
      project_key: string;
      key: string;
      kind: SharedPartKind;
      paths: string;
    }[];
    const byKey = new Map(parts.map((part) => [`${part.project_key}\0${part.key}`, part]));
    const seen = new Set<string>();
    for (const change of changes) {
      let key = change.part_key;
      while (key) {
        const part = byKey.get(`${change.project_key}\0${key}`);
        if (part && !seen.has(`${change.item_id}\0${part.key}`)) {
          seen.add(`${change.item_id}\0${part.key}`);
          const list = partsByItem.get(change.item_id) ?? [];
          list.push(part);
          partsByItem.set(change.item_id, list);
        }
        const dot = key.lastIndexOf('.');
        if (dot < 0) break;
        key = key.slice(0, dot);
      }
    }
  }
  let count = 0;
  let queued = 0;
  let in_progress = 0;
  for (const item of candidates) {
    const phase = phaseOf(item)!;
    const reviewsForItem = reviewByItem.get(item.id) ?? [];
    const readyReviewIds = new Set(
      reviewsForItem.filter((row) => row.state === 'ready').map((row) => row.id),
    );
    const steps = declaredOwnerSteps(item).filter(
      (step) => !readyReviewIds.has(step.target) && !obsoleteProductionOwnerStep(step),
    );
    const hostTargets = hostInstallTargetsFromParts(partsByItem.get(item.id) ?? []);
    for (const review of reviewsForItem) {
      if (review.state !== 'declared' || (review.kind !== 'release_accept' && item.type !== 'Epic'))
        continue;
      steps.push({
        kind: 'release_review',
        target: review.id,
        text: review.text,
        source: 'human_review',
      });
    }
    if (item.type === 'Epic' && item.status === 'planning') {
      steps.push({
        kind: 'epic_ready',
        target: item.id,
        text: `Move ${item.id} to Ready after planning verification.`,
        source: 'workflow',
      });
    }
    for (const target of hostTargets) {
      if (!steps.some((step) => step.kind === 'host_install' && step.target === target)) {
        steps.push({
          kind: 'host_install',
          target,
          text: `Install the ${target.split('/').at(-1)} helper on the host.`,
          source: 'workflow',
        });
      }
    }
    const seen = new Set<string>();
    for (const step of steps) {
      if (step.source === 'question') continue;
      const identity = `${step.kind}\u0000${step.target}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      const row: OwnerStepAheadRow = {
        key: `${item.id}/${step.kind}/${step.target}`,
        item_id: item.id,
        item_title: item.title,
        project: item.project_key,
        epic: item.epic_id
          ? { id: item.epic_id, title: s.items.get(item.epic_id)?.title ?? item.epic_id }
          : item.type === 'Epic'
            ? { id: item.id, title: item.title }
            : { group: 'no-epic', project: item.project_key },
        phase,
        kind: step.kind,
        target: step.target,
        text: step.text,
        source:
          step.source === 'workflow' && step.kind === 'host_install'
            ? 'shared_change'
            : step.source,
        ...(step.declared_by ? { declared_by: step.declared_by } : {}),
        ...(step.declared_at ? { declared_at: step.declared_at } : {}),
        waits_on: prerequisite(s, item, step.kind),
        ...(item.project_key === 'DKT' &&
        (item.status === 'ready' || item.status === 'progress') &&
        step.kind === 'host_install' &&
        step.source === 'declared' &&
        step.declared_at &&
        PREAPPROVABLE_HOST_TARGETS.includes(
          step.target as (typeof PREAPPROVABLE_HOST_TARGETS)[number],
        ) &&
        hostTargets.includes(step.target)
          ? {
              preapproval: approvalStates.get(`${item.id}/${step.target}`) ?? 'eligible',
            }
          : {}),
      };
      count++;
      if (phase === 'queued') queued++;
      else in_progress++;
      if (rows.length < limit) rows.push(row);
    }
  }
  return { count, queued, in_progress, rows };
}
