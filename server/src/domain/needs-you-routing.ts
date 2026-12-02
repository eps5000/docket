import type { NeedsYouResponse, Problem } from '@docket/shared';
import type { Db } from '../db/client.js';
import { currentTarget, sha256 } from './agent-files.js';
import { targetName } from './agent-proposals.js';

type OwnerAction = NonNullable<NeedsYouResponse['owner_actions']>[number];
type HandledRow = NonNullable<NeedsYouResponse['handled_by_others']>[number];

/** A problem is a signal, not an owner request. The resolver is independent of
 * the old explanation.who visibility rule. A problem may become an owner action
 * only through a separately recorded, current owner-only proposal or packet. */
export const PROBLEM_RESOLVERS = {
  stale_run: ['producer', 'Verify custody, then use the safe takeover path.'],
  failed_run: ['producer', 'Read the failure and redispatch or return the ticket to Ready.'],
  cycle: ['producer', 'Correct the erroneous dependency or prepare a scope choice.'],
  date_risk: ['producer', 'Adjust the plan after checking blocker dates.'],
  canceled_blocker: ['producer', 'Remove the stale link or prepare a scope choice.'],
  deferred_verified_blocker: [
    'producer',
    'Link a verification follow-up or prepare a reduced-verification choice.',
  ],
  extra_backup_failed: [
    'coordinator',
    'Diagnose the extra copy destination and restore protection.',
  ],
  backup_missed: ['coordinator', 'Restore and verify the scheduled backup.'],
  orphaned_resources: [
    'docket',
    'Clean up only proven safe resources; send uncertain custody to coordinator triage.',
  ],
  unpushed_work: [
    'coordinator',
    'Triage the worktree and push legitimate ticket work before takeover.',
  ],
  parked_too_long: ['coordinator', 'Verify the wait and its wake event.'],
  resume_unattended: ['coordinator', 'Resume the exact run or verify custody before replacement.'],
  agent_files_drift: [
    'producer',
    'Verify the install, exact bytes and duplicate drift before proposing an owner choice.',
  ],
  radar_conflict: ['producer', 'Reconcile the branches or disown a stale branch.'],
  wait_no_next_step: ['coordinator', 'Name the next step or revise the wait.'],
  wait_owner_unasked: [
    'coordinator',
    'Ask a valid owner question with options if owner judgment is required.',
  ],
  wait_missing_wake: ['coordinator', 'Repair the wake route and verify dispatch custody.'],
  dispatch_custody: [
    'coordinator',
    'Verify the exact live Orca dispatch and worktree before release.',
  ],
  dispatch_resources: [
    'docket',
    'Reclaim proven safe resources; send unknown or protected state to coordinator triage.',
  ],
  idle_ticket: ['producer', 'Triage the ticket within approved scope.'],
  workflow_missing: ['producer', 'Prepare the missing Workflow notes.'],
  workflow_switch_unreadable: [
    'docket',
    'Refuse ambiguous switches; ask the producer for an exact correction.',
  ],
  workflow_transition_stale: [
    'docket',
    'Remove a proven obsolete transition or ask the producer to correct it.',
  ],
  check_in_overdue: ['producer', 'Investigate the exact overdue check-in.'],
  missed_pickup: ['producer', 'Pick up, recover or reassign the handoff.'],
} as const satisfies Record<
  Problem['kind'],
  readonly ['producer' | 'coordinator' | 'docket', string]
>;

const target = (itemId: string | null, problemId?: string) =>
  itemId
    ? `/items/${encodeURIComponent(itemId)}${problemId ? `?problem=${encodeURIComponent(problemId)}` : ''}`
    : '/#problems';

const HOUR = 60 * 60_000;
/** A missed deadline changes the non-owner resolver to coordinator. It never
 * turns elapsed time into permission to ask the owner. */
export const HANDLING_LIMIT_MS: Record<Problem['kind'], number> = {
  stale_run: 2 * HOUR,
  failed_run: 4 * HOUR,
  cycle: 24 * HOUR,
  date_risk: 24 * HOUR,
  canceled_blocker: 24 * HOUR,
  deferred_verified_blocker: 24 * HOUR,
  extra_backup_failed: 4 * HOUR,
  backup_missed: 4 * HOUR,
  orphaned_resources: 24 * HOUR,
  unpushed_work: 4 * HOUR,
  parked_too_long: 4 * HOUR,
  resume_unattended: 2 * HOUR,
  agent_files_drift: 24 * HOUR,
  radar_conflict: 24 * HOUR,
  wait_no_next_step: 2 * HOUR,
  wait_owner_unasked: 2 * HOUR,
  wait_missing_wake: 2 * HOUR,
  dispatch_custody: 2 * HOUR,
  dispatch_resources: 24 * HOUR,
  idle_ticket: 24 * HOUR,
  workflow_missing: 24 * HOUR,
  workflow_switch_unreadable: 4 * HOUR,
  workflow_transition_stale: 24 * HOUR,
  check_in_overdue: 2 * HOUR,
  missed_pickup: 2 * HOUR,
};

function overdue(since: string | null | undefined, now: string, limit: number): boolean {
  const age = Date.parse(now) - Date.parse(since ?? '');
  return Number.isFinite(age) && age >= limit;
}

/** The proposal must carry the alternatives, impact and recommendation;
 * a bare "rescope" label cannot manufacture an owner decision. */
function scopeChoice(
  plan: string,
): { alternatives: string; impact: string; recommendation: string; other: string } | null {
  const field = (name: string) => plan.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'))?.[1]?.trim();
  const alternatives = field('Alternatives');
  const impact = field('Impact');
  const recommendation = field('Recommendation');
  const other = field('Other');
  return alternatives && impact && recommendation && other
    ? { alternatives, impact, recommendation, other }
    : null;
}

/** A single exact replacement, with unchanged prefix/suffix implied by the
 * character offsets. JSON escaping keeps newlines and quotes unambiguous. */
function exactDiff(before: string, after: string): string {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return `at character ${start}, replace ${JSON.stringify(before.slice(start, oldEnd))} with ${JSON.stringify(after.slice(start, newEnd))}`;
}

/** Stable entity keys keep several cards about one ticket, resource or install
 * from asking the owner twice. Owner entries win over handled entries. */
export function routeNeedsYou(
  view: NeedsYouResponse,
  db: Db,
  scope: string,
  now: string,
): Pick<NeedsYouResponse, 'owner_actions' | 'handled_by_others'> {
  const owner = new Map<string, OwnerAction>();
  const handled = new Map<string, HandledRow>();
  const addOwner = (row: OwnerAction) => {
    const prior = owner.get(row.id);
    owner.set(
      row.id,
      prior
        ? {
            ...prior,
            reason: `${prior.reason}; ${row.reason}`,
            action_text: `${prior.action_text} ${row.action_text}`,
            sources: [...prior.sources, ...row.sources],
          }
        : row,
    );
    handled.delete(row.id);
  };
  const addHandled = (row: HandledRow, since?: string | null, limit = 24 * HOUR) => {
    const escalated = overdue(since, now, limit);
    const routed = escalated ? { ...row, resolver: 'coordinator' as const, escalated } : row;
    if (!owner.has(row.id) && !handled.has(row.id)) handled.set(row.id, routed);
  };

  for (const row of view.for_you_now) {
    const id = `ticket:${row.item_id}`;
    if (row.kind === 'packet') {
      if (!row.stale && row.to_verify > 0) {
        addOwner({
          id,
          kind: 'review',
          reason: `Current human review packet ${row.packet_id}`,
          action_text: `Review ${row.item_id}/packet ${row.round} (version ${row.packet_version ?? 1}, ${row.built_from_commit || 'document build'}): ${(row.judgments ?? []).join('; ') || `${row.to_verify} personal review steps`}. Approve, request changes, or defer.`,
          sources: [row.packet_id],
          target: target(row.item_id),
          item_id: row.item_id,
        });
      } else {
        addHandled(
          {
            id,
            kind: 'packet',
            reason: 'Packet is stale or has no ready personal review step.',
            resolver: 'producer',
            next_step: 'Refresh the packet or close the empty review.',
            target: target(row.item_id),
            item_id: row.item_id,
            escalated: false,
          },
          row.submitted_at,
        );
      }
    } else if (row.run_id && row.form && row.form.options.length > 0 && !row.settled_by) {
      const options = row.form.options.map((x) => x.label).join(' or ');
      addOwner({
        id,
        kind: 'question',
        reason: `Unanswered material question ${row.question_id}`,
        action_text: `Decide ${row.item_id}: ${row.text} Choose ${options} so ${row.form.why_it_matters} can continue.`,
        sources: [row.question_id],
        target: target(row.item_id),
        item_id: row.item_id,
      });
    } else {
      addHandled(
        {
          id,
          kind: 'question',
          reason: row.settled_by
            ? `Question is covered by recorded ${row.settled_by}.`
            : 'Question needs a current form with explicit options and consequence.',
          resolver: row.settled_by ? 'docket' : 'producer',
          next_step: row.settled_by
            ? 'Withdraw the redundant question and keep the recorded authority.'
            : 'Ask a valid material question or apply the recorded delegation.',
          target: target(row.item_id),
          item_id: row.item_id,
          escalated: false,
        },
        row.asked_at,
      );
    }
  }

  const problemRows = [...view.problems, ...(view.agent_problems ?? [])];
  for (const p of problemRows) {
    const [resolver, next_step] = PROBLEM_RESOLVERS[p.kind];
    const id = `problem:${p.id ?? `${p.kind}:${p.item_id ?? p.run_id ?? p.resource_ids[0] ?? 'service'}`}`;
    addHandled(
      {
        id,
        kind: p.kind,
        reason: p.reason,
        resolver,
        next_step,
        target: target(p.item_id, p.id),
        item_id: p.item_id,
        escalated: false,
      },
      p.observed_at,
      HANDLING_LIMIT_MS[p.kind],
    );
  }
  for (const p of view.acknowledged ?? []) {
    // Acknowledged findings are history; a changed problem re-enters above.
    void p;
  }
  for (const row of view.onboarding_reviews ?? []) {
    if (row.state === 'ready_for_review' && !row.reviewed_at) {
      addOwner({
        id: `onboarding:${row.id}`,
        kind: 'review',
        reason: 'Finished onboarding awaits personal approval.',
        action_text: `Review ${row.project} onboarding: ${row.summary ?? 'the proposed project setup'}. Approve, request changes, or defer.`,
        sources: [row.id],
        target: `/work?onboarding=${encodeURIComponent(row.id)}`,
        item_id: null,
      });
    }
  }
  for (const row of view.design_reviews ?? []) {
    if (row.state === 'open')
      addOwner({
        id: `ticket:${row.item.id}`,
        kind: 'review',
        reason: 'Current approved-design change proposal.',
        action_text: `Review ${row.item.id}: ${row.entries.map((e) => `${e.part} ${e.change}: ${e.note}`).join('; ')}. Approve, request changes, or defer.`,
        sources: [row.id],
        target: target(row.item.id),
        item_id: row.item.id,
      });
  }
  for (const row of view.review_moves ?? []) {
    if (row.state === 'pending')
      addOwner({
        id: `ticket:${row.item_id}`,
        kind: 'review',
        reason: 'Personal review step move requires approval.',
        action_text: `Review ${row.item_id}: move “${row.step}” to agent check “${row.check}”. Approve, request changes, or defer.`,
        sources: [row.id],
        target: target(row.item_id),
        item_id: row.item_id,
      });
  }
  for (const row of view.overlaps ?? []) {
    addHandled(
      {
        id: `ticket:${row.items[0].id}`,
        kind: 'overlap',
        reason: `Shared parts: ${row.parts.join(', ')}`,
        resolver: 'producer',
        next_step: 'Settle ordering or document an irreducible owner scope choice.',
        target: target(row.items[0].id),
        item_id: row.items[0].id,
        escalated: false,
      },
      row.raised_at,
    );
  }
  for (const row of view.undeclared_holds ?? []) {
    addHandled(
      {
        id: `ticket:${row.item.id}`,
        kind: 'undeclared_hold',
        reason: `Undeclared changes: ${row.parts.join(', ')}`,
        resolver: 'producer',
        next_step:
          'Declare the actual shared change or revert it; propose a true scope exception separately.',
        target: target(row.item.id),
        item_id: row.item.id,
        escalated: false,
      },
      row.created_at,
    );
  }
  for (const row of view.resolutions ?? []) {
    const choice = scopeChoice(row.plan_md);
    if (row.state === 'open' && row.kind === 'rescope' && choice) {
      addOwner({
        id: `ticket:${row.item_id}`,
        kind: 'scope',
        reason: `Pending scope proposal ${row.id}: ${row.reason}`,
        action_text: `Decide ${row.item_id}: ${choice.alternatives}; impact: ${choice.impact}. Approve ${choice.recommendation} or choose ${choice.other}.`,
        sources: [row.id],
        target: target(row.item_id),
        item_id: row.item_id,
      });
      continue;
    }
    addHandled(
      {
        id: `ticket:${row.item_id}`,
        kind: 'resolution',
        reason: row.reason,
        resolver: 'producer',
        next_step:
          row.kind === 'rescope' && !choice
            ? 'Document concrete alternatives, impact, recommendation and other choice before asking the owner.'
            : 'Apply approved policy or document why owner scope is required.',
        target: target(row.item_id),
        item_id: row.item_id,
        escalated: false,
      },
      row.created_at,
    );
  }
  for (const row of view.project_decisions ?? []) {
    addHandled(
      {
        id: `decision:${row.id}`,
        kind: 'decision',
        reason: row.title,
        resolver: row.provenance === 'relayed' ? 'docket' : 'producer',
        next_step:
          row.provenance === 'relayed'
            ? 'Keep the relayed decision in history; no new owner choice.'
            : 'Document a concrete rule change and effect if owner confirmation is needed.',
        target: `/projects/${encodeURIComponent(row.project)}/decisions`,
        item_id: null,
        escalated: false,
      },
      row.provenance === 'relayed' ? undefined : row.created_at,
    );
  }
  for (const group of view.project_decision_groups ?? [])
    for (const row of group.decisions) {
      addHandled(
        {
          id: `decision:${row.id}`,
          kind: 'decision',
          reason: row.title,
          resolver: 'docket',
          next_step: 'Keep the older decision in history; no new owner choice.',
          target: `/projects/${encodeURIComponent(group.project)}/decisions`,
          item_id: null,
          escalated: false,
        },
        undefined,
      );
    }
  for (const row of view.self_readied ?? []) {
    addHandled(
      {
        id: `ticket:${row.item_id}`,
        kind: 'self_readied',
        reason: `Readied by ${row.label}`,
        resolver: 'producer',
        next_step: 'Check mid-flight reason and readiness within approved scope.',
        target: target(row.item_id),
        item_id: row.item_id,
        escalated: false,
      },
      row.readied_at,
    );
  }
  for (const row of view.planning_queue) {
    addHandled(
      {
        id: `ticket:${row.id}`,
        kind: 'planning',
        reason: 'Planning work',
        resolver: 'producer',
        next_step: 'Shape and triage the item.',
        target: target(row.id),
        item_id: row.id,
        escalated: false,
      },
      row.updated_at,
      7 * 24 * HOUR,
    );
  }
  const proposals = db.sqlite
    .prepare(
      `SELECT id, project_key, file_key, content, reason, created_at FROM agent_file_proposals
    WHERE state = 'pending' AND (? = 'all' OR project_key = ?)
    ORDER BY created_at DESC, id DESC`,
    )
    .all(scope, scope) as {
    id: string;
    project_key: string | null;
    file_key: string;
    content: string;
    reason: string;
    created_at: string;
  }[];
  for (const row of proposals) {
    const project = row.project_key ?? 'default';
    const id = `install:${project}:${row.file_key}`;
    const current = currentTarget(db, row.file_key, row.project_key);
    const name = targetName(row.file_key);
    const href = `/agent-files?project=${encodeURIComponent(project)}&file=${encodeURIComponent(row.file_key)}#proposals`;
    if (current?.content === row.content) {
      addHandled(
        {
          id,
          kind: 'agent_file',
          reason: `Proposal ${row.id} matches the current ${name}.`,
          resolver: 'docket',
          next_step: 'Close the duplicate proposal.',
          target: href,
          item_id: null,
          escalated: false,
        },
        row.created_at,
      );
    } else if (row.file_key === 'workflow') {
      addHandled(
        {
          id,
          kind: 'workflow',
          reason: `Workflow proposal ${row.id} changes current instructions.`,
          resolver: 'producer',
          next_step: 'Document the rule change and effect for owner governance review.',
          target: href,
          item_id: null,
          escalated: false,
        },
        row.created_at,
      );
    } else {
      addOwner({
        id,
        kind: 'agent_file',
        reason: `Pending managed-instruction proposal ${row.id}; current ${current?.sha256 ?? 'none'}, proposed ${sha256(row.content)}.`,
        action_text: `Review ${project} agent-file change: ${name} (${exactDiff(current?.content ?? '', row.content)}). Adopt Docket copy, restore it, or keep local.`,
        sources: [row.id],
        target: href,
        item_id: null,
      });
    }
  }
  return { owner_actions: [...owner.values()], handled_by_others: [...handled.values()] };
}
