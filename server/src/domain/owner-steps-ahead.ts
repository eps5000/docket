/** DKT-351: one scoped, deterministic Overview read of future owner work. */
import {
  OWNER_STEPS_AHEAD_LIMIT,
  type OverviewResponse,
  type OwnerStepAheadRow,
} from '@docket/shared';
import { compareIds } from './links.js';
import { hostInstallTargets, ownerStepsOf } from './owner-step-requirements.js';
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
  const blockers = s.index
    .state(item.id)
    .blocked_by.filter((id) => s.items.has(id))
    .sort(compareIds);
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

export function ownerStepsAhead(s: Scoped): Batch {
  const candidates = [...s.items.values()]
    .filter((item) => item.archived_at === null && phaseOf(item) !== null)
    .sort((a, b) => {
      const phase = phaseOf(a) === 'queued' ? 0 : 1;
      const other = phaseOf(b) === 'queued' ? 0 : 1;
      return phase - other || a.priority - b.priority || compareIds(a.id, b.id);
    });
  const rows: OwnerStepAheadRow[] = [];
  let count = 0;
  let queued = 0;
  let in_progress = 0;
  for (const item of candidates) {
    const phase = phaseOf(item)!;
    // A ready review is a current ask. An open question is likewise already in Needs You.
    const readyReviewIds = new Set(
      (
        s.db.sqlite
          .prepare("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'")
          .all(item.id) as { id: string }[]
      ).map((row) => row.id),
    );
    const steps = ownerStepsOf(s.db, item).filter((step) => !readyReviewIds.has(step.target));
    for (const target of hostInstallTargets(s.db, item)) {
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
        item_id: item.id,
        item_title: item.title,
        project: item.project_key,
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
      };
      count++;
      if (phase === 'queued') queued++;
      else in_progress++;
      if (rows.length < OWNER_STEPS_AHEAD_LIMIT) rows.push(row);
    }
  }
  return { count, queued, in_progress, rows };
}
