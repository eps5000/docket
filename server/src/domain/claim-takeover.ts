/**
 * A producer's takeover of a stale epic or ticket claim (DKT-158; BUILD_SPEC §5.48;
 * MCP_SPEC §5.4; decisions dec_01M8SDQ4H995NCV5AVSBDG1QKP and
 * dec_01M8SDZKYJECK8N419FGH967YE).
 *
 * `release_lead { id, run_id, reason, take_over: true }`: the ticket's
 * epic's recorded producer, calling with its own live run, ends the lead run
 * holding the ticket and returns the ticket to Ready, when every condition
 * holds:
 *
 * - the requester is the epic's recorded producer (by label, normalised, or
 *   by the recorded session); a claim on a parked epic can establish this
 *   identity before its new lead run exists;
 * - the holder isn't live: it is parked, or its lease ran out;
 * - the holder has been silent for `DOCKET_TAKEOVER_AFTER` (default 2h): no
 *   signal, park or event of its own. A fresh Orca audit saying its worker is
 *   lost waives the wait;
 * - the ticket isn't in Review and has no open packet;
 * - the holder's worktree is clean with its head pushed: from the host
 *   helper's fresh git facts; only without them, from the run's workspace
 *   record (`dirty: false` and the head pushed), and only when written after
 *   the holder's last signal: a triage agent's `report_commit { clean: true }`
 *   (evidence.ts), never the holder's own old report.
 * - `run_id` is the caller's own run: its client and its MCP session.
 *
 * A refusal lists every failed condition. When the worktree is the only one,
 * it is `takeover_needs_triage` with the path and branch, so the producer
 * sends a triage agent instead of the owner; otherwise `takeover_risky`, for
 * the owner. Both are written as `claim.rejected` in a write of their own.
 */
import { ToolError, type ErrorCode, type ItemSummary, type OrcaAuditRecord } from '@docket/shared';
import type { In } from './contracts.js';
import { epicProducer, normaliseLabel, sessionFingerprint } from './epic-producer.js';
import { hostChecks, hostFactsFor, isFresh } from './host-worktrees.js';
import {
  activeLead,
  actorName,
  callerName,
  getRun,
  isRunOpen,
  leaseExpired,
  ms,
  requireItem,
  utcTime,
  type ItemRow,
  type RunRow,
  summaryOf,
  windowsOf,
} from './model.js';
import { auditFreshAt, PARKED_AUDIT_FRESH_MS } from './orca-audit-freshness.js';
import { openPacketOf } from './packets.js';
import { parseJson, storedWorkspace, treeKey, workspaceFacts } from './recovery-model.js';
import type { WriteContext } from './write.js';
import type { Config } from '../config.js';
import { releaseStatusProjection } from './workflow/transitions.js';
import { endChildrenForParent } from './run-children.js';

/** Each condition a takeover can fail, in the order a refusal names them (the tie-break). */
export const TAKEOVER_FAILURES = [
  'not_epic_producer',
  'live_holder',
  'in_review',
  'open_packet',
  'recent_activity',
  'dirty_worktree',
  'unpushed_worktree',
  'unknown_worktree',
] as const;
export type TakeoverFailure = (typeof TAKEOVER_FAILURES)[number];

const WORKTREE_FAILURES: readonly TakeoverFailure[] = [
  'dirty_worktree',
  'unpushed_worktree',
  'unknown_worktree',
];

/** Admit a triage child only when worktree evidence is the sole takeover blocker. */
export function assertStaleTriageAllowed(
  w: WriteContext,
  item: ItemRow,
  holder: RunRow,
  takeoverAfterMs: number,
  sessionGone: boolean,
): void {
  const lastSignal = lastSignalOf(w, holder);
  const live = holder.state !== 'parked' && !leaseExpired(holder, w.now) && !sessionGone;
  const waitMs = orcaSaysGone(holder, w.now) ? 0 : takeoverAfterMs;
  const tree = worktreeOf(w, holder, item, lastSignal, 'triage');
  const failed = [
    ...(live ? ['live_holder'] : []),
    ...(item.status === 'review' ? ['in_review'] : []),
    ...(openPacketOf(w.db, item.id) ? ['open_packet'] : []),
    ...(ms(w.now) - ms(lastSignal) < waitMs ? ['recent_activity'] : []),
    ...(item.type === 'Epic' && !tree.branch ? ['no_branch'] : []),
    ...(tree.state !== 'unknown' ? ['worktree_not_unknown'] : []),
  ];
  if (failed.length)
    throw new ToolError('validation', `Triage run refused for ${item.id}: ${failed.join(', ')}.`, {
      details: { failed },
    });
}

const FAILURE_TEXT: Record<TakeoverFailure, string> = {
  not_epic_producer: "you aren't its epic's recorded producer",
  live_holder: 'the holder is live',
  in_review: 'it is in Review',
  open_packet: 'it has an open review packet',
  recent_activity: 'the holder was active recently',
  dirty_worktree: "the holder's worktree has uncommitted changes",
  unpushed_worktree: "the holder's worktree has unpushed commits",
  unknown_worktree: "the holder's worktree state is unknown",
};

interface Worktree {
  state: 'clean' | 'dirty' | 'unpushed' | 'unknown';
  path: string | null;
  branch: string | null;
  head_sha: string | null;
  /** Where the state came from: the host helper's fresh facts, or the run's workspace record. */
  source: 'host' | 'record' | null;
  /** When the host helper read it, for a source of `host`. */
  checked_at?: string;
  guidance?: string;
}

/**
 * The holder's worktree. The host helper's fresh facts decide (docket-sync's
 * worktrees source reads `git status` and unpushed commits on the host);
 * the run's workspace record counts only when there are none, and shows it
 * clean only when written after the holder's last signal (a triage agent's
 * `report_commit { clean: true }`), never the holder's own old report.
 */
function worktreeOf(
  w: WriteContext,
  holder: RunRow,
  item: ItemRow,
  lastSignal: string,
  route: 'triage' | 'host' | 'producer',
): Worktree {
  const facts = workspaceFacts(w.db, [holder], new Map());
  const ws = facts.merged;
  const path = ws.path ?? null;
  const branch =
    ws.branch ??
    (
      w.db.sqlite
        .prepare(
          "SELECT json_extract(data, '$.branch') AS branch FROM events WHERE type = 'claim.granted' AND json_extract(data, '$.run_id') = ? LIMIT 1",
        )
        .get(holder.id) as { branch: string | null } | undefined
    )?.branch ??
    null;
  const project = w.db.sqlite
    .prepare('SELECT repo_path, main_branch FROM projects WHERE key = ? AND deleted_at IS NULL')
    .get(item.project_key) as { repo_path: string | null; main_branch: string } | undefined;
  const checks =
    path && project?.repo_path
      ? hostChecks(
          w.db,
          { key: item.project_key, repo_path: project.repo_path, main_branch: project.main_branch },
          w.now,
        )
      : undefined;
  const host = path ? checks?.get(treeKey(path)) : undefined;
  if (host) {
    const state =
      host.uncommitted_files === null || host.unpushed_commits === null
        ? 'unknown'
        : host.uncommitted_files > 0
          ? 'dirty'
          : host.unpushed_commits > 0
            ? 'unpushed'
            : 'clean';
    return {
      state,
      path,
      branch,
      head_sha: host.head_sha,
      source: 'host',
      checked_at: host.checked_at,
    };
  }
  // hostChecks needs merge metadata for other consumers. On the new epic routes,
  // a positive count alone can veto recovery, but an incomplete row cannot prove safety.
  if (item.type === 'Epic' && route !== 'producer' && path && project?.repo_path) {
    const facts = hostFactsFor(w.db, {
      key: item.project_key,
      repo_path: project.repo_path,
      main_branch: project.main_branch,
    });
    const key = treeKey(path);
    const row = facts?.trees.find((t) => treeKey(t.path) === key);
    if (row?.read === 'ok' && isFresh(row.checked_at, ms(w.now))) {
      const dirty = (row.uncommitted_files ?? 0) > 0;
      if (dirty || (row.unpushed_commits ?? 0) > 0) {
        return {
          state: dirty ? 'dirty' : 'unpushed',
          path,
          branch,
          head_sha: row.head,
          source: 'host',
          checked_at: row.checked_at,
        };
      }
    }
  }
  const head = ws.head_sha ?? null;
  // Only a triage agent's clean report stamps this; a plain report_commit moving the record doesn't.
  const stamp = storedWorkspace(holder)?.clean_verified_at;
  const verified = !!stamp && ms(stamp) > ms(lastSignal);
  const state =
    ws.dirty === true
      ? 'dirty'
      : head && facts.unpushed_commits !== null && facts.unpushed_commits > 0
        ? 'unpushed'
        : verified && ws.dirty === false && head && facts.unpushed_commits === 0
          ? 'clean'
          : 'unknown';
  const guidance = !holder.workspace
    ? 'The lead recorded no workspace.'
    : !path
      ? 'The lead recorded no worktree path.'
      : !project?.repo_path
        ? "Docket has no worktree facts for this project. Ask the owner to set the project's repository folder."
        : !checks?.size
          ? 'Docket has no fresh worktree facts for this project. Ask the host coordinator to check the helper.'
          : undefined;
  return { state, path, branch, head_sha: head, source: ws.updated_at ? 'record' : null, guidance };
}

/** The holder's newest sign of its own: a signal, its park, or an event it wrote. */
export function lastSignalOf(w: WriteContext, holder: RunRow): string {
  const event = w.db.sqlite
    .prepare('SELECT max(at) AS at FROM events WHERE run_id = ?')
    .get(holder.id) as { at: string | null };
  return [holder.last_signal_at, holder.parked_at, event.at, holder.created_at]
    .filter((t): t is string => !!t)
    .reduce((a, b) => (ms(b) > ms(a) ? b : a));
}

/** A fresh Orca audit of this very run saying its worker is lost. */
export function orcaSaysGone(holder: RunRow, now: string): boolean {
  const audit = parseJson<OrcaAuditRecord>(holder.resource_observation);
  const dispatch = parseJson<{ dispatch_id?: string }>(holder.orchestrator)?.dispatch_id;
  return (
    !!audit &&
    audit.key === dispatch &&
    audit.run_id === holder.id &&
    auditFreshAt(audit.observed_at, now, PARKED_AUDIT_FRESH_MS) &&
    audit.liveness === 'lost'
  );
}

/** Is the caller the epic's recorded producer? By its label, normalised, or its session. */
export function isClaimantRecordedProducer(
  w: WriteContext,
  epicId: string | null,
  label: string | null,
  sessionId: string | null,
): boolean {
  if (!epicId) return false;
  const producer = epicProducer(w.db, epicId);
  if (!producer || producer.source !== 'recorded') return false;
  if (label && normaliseLabel(label) === normaliseLabel(producer.name)) {
    return true;
  }
  return !!producer.session && !!sessionId && sessionFingerprint(sessionId) === producer.session;
}

/** A Review claim needs a recorded connection, a prior lead claim or the owner's handoff. */
export function canLeadReviewEpic(w: WriteContext, item: ItemRow, label: string | null): boolean {
  const session = w.actor.session_id;
  const producer = epicProducer(w.db, item.id);
  if (!session || producer?.source !== 'recorded') return false;
  if (producer.session === sessionFingerprint(session)) return true;
  if (!label || normaliseLabel(label) !== normaliseLabel(producer.name)) return false;
  const last = w.db.sqlite
    .prepare(
      `SELECT r.session_id, r.label, r.end_reason FROM runs r JOIN items i ON i.id = r.item_id
     WHERE r.item_id = ? AND r.is_lead = 1 AND r.created_at >= coalesce(i.producer_at, '')
     ORDER BY r.created_at DESC, r.id DESC LIMIT 1`,
    )
    .get(item.id) as Pick<RunRow, 'session_id' | 'label' | 'end_reason'> | undefined;
  return (
    last?.end_reason === 'owner_released' ||
    (last?.session_id === session &&
      !!last.label &&
      normaliseLabel(last.label) === normaliseLabel(producer.name))
  );
}

function isRecordedProducer(w: WriteContext, epicId: string | null, requester: RunRow): boolean {
  return (
    !!requester.is_lead &&
    !requester.parent_run_id &&
    isClaimantRecordedProducer(w, epicId, requester.label, requester.session_id)
  );
}

/** A refused takeover: rolled back with the call, so the adapter records it in a write of its own. */
export class TakeoverRefused extends ToolError {
  readonly recordRejection: (w: WriteContext) => void;
  constructor(
    code: ErrorCode,
    message: string,
    details: Record<string, unknown>,
    item: { id: string; project_key: string },
    failed: readonly TakeoverFailure[],
  ) {
    super(code, message, { details });
    this.name = 'TakeoverRefused';
    this.recordRejection = (w) => {
      w.event({
        type: 'claim.rejected',
        summary: `Takeover of ${item.id} by ${callerName(w.db, w.actor)} refused (${code}: ${failed.join(', ')})`,
        item_id: item.id,
        project_key: item.project_key,
        data: { takeover: { code, failed } },
      });
    };
  }
}

/**
 * The takeover (`release_lead` with `take_over`). Writes in the caller's
 * transaction; `summary` renders the item afterwards.
 */
export function takeOver(
  w: WriteContext,
  input: In<'release_lead'>,
  opts: { takeoverAfterMs: number; summary: (id: string) => ItemSummary },
): ItemSummary {
  const item = requireItem(w.db, input.id) as unknown as ItemRow;
  if (input.exit || input.release_story !== undefined) {
    throw new ToolError(
      'validation',
      `take_over ends another lead's run, so exit and release_story don't apply. Leave them out.`,
      {
        details: {
          fields: {
            ...(input.exit ? { exit: 'not with take_over' } : {}),
            ...(input.release_story !== undefined ? { release_story: 'not with take_over' } : {}),
          },
        },
      },
    );
  }
  const requester = getRun(w.db, input.run_id);
  if (!requester) {
    throw new ToolError(
      'not_found',
      `No run ${input.run_id}. Pass your own live run as run_id to take over ${item.id}.`,
    );
  }
  // The run must be the caller's own: same client and the MCP session that started it.
  if (
    w.actor.kind === 'agent' &&
    (w.actor.client !== requester.client ||
      !w.actor.session_id ||
      requester.session_id !== w.actor.session_id)
  ) {
    throw new ToolError(
      'forbidden',
      `Run ${requester.id} isn't yours. Pass your own live run as run_id to take over ${item.id}.`,
    );
  }
  if (
    !isRunOpen(requester.state) ||
    requester.state === 'parked' ||
    leaseExpired(requester, w.now)
  ) {
    throw new ToolError(
      'validation',
      `Run ${requester.id} isn't live. Take over ${item.id} with an open run of your own.`,
      { details: { fields: { run_id: 'not a live run' } } },
    );
  }
  const holder = activeLead(w.db, item.id);
  if (!holder || holder.id === requester.id) {
    throw new ToolError(
      'conflict',
      `${item.id} has no other lead claim to take over; it may have ended already. Showing the latest.`,
      { current: opts.summary(item.id) },
    );
  }

  return releaseStaleHolder(w, item, holder, {
    producerScope: item.type === 'Epic' ? item.id : item.epic_id,
    producerOk:
      isRecordedProducer(w, item.type === 'Epic' ? item.id : item.epic_id, requester) &&
      (item.type !== 'Epic' ||
        item.status !== 'review' ||
        canLeadReviewEpic(w, item, requester.label)),
    claimantLabel: requester.label,
    byRunId: requester.id,
    who: callerName(w.db, w.actor),
    reason: input.reason,
    takeoverAfterMs: opts.takeoverAfterMs,
    summary: opts.summary,
  });
}

/** Claiming a parked epic is the producer's entry point when no lead is free. */
export function takeOverForEpicClaim(
  w: WriteContext,
  item: ItemRow,
  holder: RunRow,
  claimantLabel: string | null,
  opts: { takeoverAfterMs: number; summary: (id: string) => ItemSummary },
): void {
  releaseStaleHolder(w, item, holder, {
    producerScope: item.id,
    producerOk: isClaimantRecordedProducer(w, item.id, claimantLabel, w.actor.session_id ?? null),
    byRunId: null,
    claimantLabel,
    who: actorName({ kind: 'agent', client: w.actor.client, label: claimantLabel }),
    reason: 'Recorded producer claimed the stale epic.',
    takeoverAfterMs: opts.takeoverAfterMs,
    summary: opts.summary,
  });
}

/** Never replace a recorded producer or disturb a review through host release. */
export function hostCanRecoverEpic(
  w: WriteContext,
  item: ItemRow,
  holder: RunRow | undefined,
): boolean {
  return (
    item.type === 'Epic' &&
    holder?.state === 'parked' &&
    item.status !== 'review' &&
    !openPacketOf(w.db, item.id) &&
    epicProducer(w.db, item.id)?.source !== 'recorded'
  );
}

/** The host capability authorizes ticket recovery and orphaned epic recovery. */
export function releaseStandaloneLeadForHost(
  w: WriteContext,
  input: { id: string; reason: string },
  config: Config,
  hasStream: (sessionId: string) => boolean,
): { id: string; released_run_id: string; item: ItemSummary } {
  if (w.actor.kind !== 'system')
    throw new ToolError('forbidden', 'Ticket lead release requires the host coordinator.');
  const item = requireItem(w.db, input.id) as unknown as ItemRow;
  const holder = activeLead(w.db, item.id);
  if (item.type === 'Epic' && !hostCanRecoverEpic(w, item, holder)) {
    throw new ToolError(
      'validation',
      'Host release requires a parked epic outside Review with no recorded producer or open packet.',
    );
  }
  if (!holder) throw new ToolError('conflict', `${item.id} has no lead claim to release.`);
  const summary = (id: string) =>
    summaryOf({ db: w.db, windows: windowsOf(config), now: w.now }, id);
  const result = releaseStaleHolder(w, item, holder, {
    producerScope: null,
    producerOk: true,
    byRunId: null,
    who: 'host coordinator',
    authority:
      item.type === 'Epic'
        ? 'host capability verified for this epic'
        : 'host capability verified for this ticket',
    reason: input.reason,
    takeoverAfterMs: config.takeoverAfterMs,
    sessionGone: !!holder.session_id && !hasStream(holder.session_id),
    summary,
  });
  return { id: item.id, released_run_id: holder.id, item: result };
}

function recoveryAction(
  tree: Worktree,
  failed: TakeoverFailure[],
  reviewEpic: boolean,
  needsProducer: boolean,
) {
  if (reviewEpic) return { next: 'ask_owner', message: 'Ask the owner to hand off the epic.' };
  if (failed.every((f) => f === 'recent_activity' || f === 'live_holder'))
    return {
      next: 'wait',
      message: 'Wait until the lead is parked or expired and silent, then retry.',
    };
  if (needsProducer)
    return {
      next: 'ask_owner',
      message:
        'Ask the recorded producer to claim from their recorded connection, or the owner to hand off the epic.',
    };
  if (!tree.branch || !failed.every((f) => WORKTREE_FAILURES.includes(f)))
    return { next: 'ask_owner', message: 'Ask the owner to release it, quoting this.' };
  return {
    next: 'triage',
    message:
      tree.state === 'unknown'
        ? 'Use start_run with this lead as parent_run_id and triage: true. Verify the branch is clean and pushed, report_commit with clean: true and pushed: true, then retry.'
        : 'Send a triage agent to commit and push the work. Retry after the host confirms a clean worktree.',
  };
}

// An epic's Build stage outlives its producer session. Only ticket work
// returns to Ready when its worker leaves.
export function returnsToReadyOnRelease(item: Pick<ItemRow, 'type' | 'status'>): boolean {
  return item.status === 'progress' && item.type !== 'Epic';
}

function releaseStaleHolder(
  w: WriteContext,
  item: ItemRow,
  holder: RunRow,
  opts: {
    producerScope: string | null;
    producerOk: boolean;
    byRunId: string | null;
    who: string;
    authority?: string;
    claimantLabel?: string | null;
    reason: string;
    takeoverAfterMs: number;
    sessionGone?: boolean;
    summary: (id: string) => ItemSummary;
  },
): ItemSummary {
  const gone = orcaSaysGone(holder, w.now);
  const lastSignal = lastSignalOf(w, holder);
  const silentMs = ms(w.now) - ms(lastSignal);
  const waitMs = gone ? 0 : opts.takeoverAfterMs;
  const live = holder.state !== 'parked' && !leaseExpired(holder, w.now) && !opts.sessionGone;
  const tree = worktreeOf(
    w,
    holder,
    item,
    lastSignal,
    w.actor.kind === 'system' ? 'host' : 'producer',
  );
  // Recover the producer of an open review without releasing a ticket or changing the round.
  const packet = openPacketOf(w.db, item.id);
  const reviewEpic = item.type === 'Epic' && item.status === 'review' && !!packet;
  // Keep the new epic paths behind the same continuity proof as a Review claim.
  const proven =
    item.type === 'Epic' &&
    (w.actor.kind === 'system' || canLeadReviewEpic(w, item, opts.claimantLabel ?? null));
  const verifiedByReport =
    item.type === 'Epic' && tree.state === 'clean' && tree.source === 'record';
  // An epic producer may only have coordinated work. A branch-only claim is still work.
  const noCheckout =
    item.type === 'Epic' &&
    holder.state === 'parked' &&
    item.status !== 'review' &&
    !packet &&
    holder.workspace === null &&
    !tree.branch &&
    proven;
  const failed = TAKEOVER_FAILURES.filter((f) => {
    switch (f) {
      case 'not_epic_producer':
        return !opts.producerOk || (verifiedByReport && !proven);
      case 'live_holder':
        return live;
      case 'in_review':
        return item.status === 'review' && !reviewEpic;
      case 'open_packet':
        return !!packet && !reviewEpic;
      case 'recent_activity':
        return silentMs < waitMs;
      case 'dirty_worktree':
        return tree.state === 'dirty';
      case 'unpushed_worktree':
        return tree.state === 'unpushed';
      case 'unknown_worktree':
        return tree.state === 'unknown' && !noCheckout;
    }
  });

  const holderName = actorName({ kind: 'agent', client: holder.client, label: holder.label });
  const state = live
    ? 'live'
    : holder.state === 'parked'
      ? 'parked'
      : opts.sessionGone
        ? 'MCP session gone'
        : 'lease expired';
  const stateSince =
    holder.state === 'parked'
      ? holder.parked_at
      : live || opts.sessionGone
        ? null
        : holder.lease_expires_at;
  if (failed.length > 0) {
    const triage = failed.every((f) => WORKTREE_FAILURES.includes(f));
    const code: ErrorCode = triage ? 'takeover_needs_triage' : 'takeover_risky';
    const where = `${tree.path ?? 'unknown path'} on ${tree.branch ?? 'unknown branch'}`;
    const action = recoveryAction(
      tree,
      failed,
      reviewEpic,
      (verifiedByReport && !proven) ||
        (item.type === 'Epic' && !holder.workspace && !tree.branch && triage),
    );
    const { guidance, ...worktree } = tree;
    throw new TakeoverRefused(
      code,
      `${item.id} is held by ${holderName} since ${utcTime(holder.created_at, w.now)} (${state}${stateSince ? ` since ${utcTime(stateSince, w.now)}` : ''}), last signal ${utcTime(lastSignal, w.now)}, worktree ${where}. Takeover refused: ${failed.map((f) => FAILURE_TEXT[f]).join('; ')}. ${guidance ? guidance + ' ' : ''}${action.message}`,
      {
        holder: holderName,
        run_id: holder.id,
        holder_state: state,
        since: holder.created_at,
        state_since: stateSince,
        last_signal_at: lastSignal,
        takeover_after: new Date(ms(lastSignal) + waitMs).toISOString(),
        orca_gone: gone,
        worktree,
        failed,
        next: action.next,
      },
      item,
      failed,
    );
  }

  // Safe: end the holder's run with the reason, return the ticket to Ready, note the checks.
  const who = opts.who;
  w.update('runs', holder.id, {
    state: 'interrupted',
    end_reason: 'released',
    summary: `Ended: taken over by ${who}: ${opts.reason}`,
  });
  w.event({
    type: 'claim.released',
    summary: `${who} took over ${item.id} from ${holderName} (stale ${state}): ${opts.reason}`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      run_id: holder.id,
      end_reason: 'released',
      takeover: true,
      ...(opts.byRunId ? { by_run_id: opts.byRunId } : {}),
      reason: opts.reason,
    },
    objects: [{ kind: 'run', id: holder.id }],
  });
  endChildrenForParent(w, holder.id);
  if (returnsToReadyOnRelease(item)) {
    releaseStatusProjection(w, item.id, {
      status_pin: null,
      status_pin_at: null,
      status_pin_by: null,
    });
    w.event({
      type: 'item.status_changed',
      summary: `${item.id} moved from progress to ready: taken over by ${who}`,
      item_id: item.id,
      project_key: item.project_key,
      data: { status: { old: 'progress', new: 'ready' }, run_id: holder.id },
    });
  } else w.update('items', item.id, {});
  const text = [
    `Takeover checks passed for ${item.id}: ${opts.authority ?? `${who} is ${opts.producerScope}'s recorded producer`};`,
    `${holderName} was ${state}${stateSince ? ` since ${utcTime(stateSince, w.now)}` : ''}, silent since ${utcTime(lastSignal, w.now)}`,
    gone ? '(Orca reported its worker lost);' : `(at least ${Math.round(waitMs / 60_000)} min);`,
    noCheckout
      ? 'the epic lead recorded no workspace or branch;'
      : `worktree ${tree.path ?? '?'} on ${tree.branch ?? '?'} clean and pushed at ${tree.head_sha?.slice(0, 7) ?? '?'} (${tree.source === 'host' ? 'host check' : 'workspace record'});`,
    'not in Review, no open packet.',
  ].join(' ');
  w.event({
    type: 'note.added',
    summary: text,
    item_id: item.id,
    project_key: item.project_key,
    data: { text, takeover: true, run_id: holder.id },
  });
  return opts.summary(item.id);
}
