/**
 * Who may read an answer and who may withdraw a question (DKT-306).
 * DKT-665 moved the rules here. After a takeover the answer goes to the run that
 * took over while it is live, else to the item's current lead (DKT-550). Once
 * the asking run has ended, that lead may also withdraw its question (DKT-565).
 */
import { createHash } from 'node:crypto';
import { ToolError, type QuestionKind } from '@docket/shared';
import type { Db } from '../../db/client.js';
import type { LiveQuestionSession, ReadContext, ServiceDeps } from '../contracts.js';
import {
  activeLead,
  callerName,
  getRun,
  isRunOpen,
  leaseExpired,
  ms,
  requireItem,
  type RunRow,
} from '../model.js';
import { namesCoordinator, projectCoordinators } from '../run-activity.js';
import type { Actor } from '../write.js';
import { kindOf, type StoredQuestion } from './state.js';

/** The agent that calls. Its client, label and session are in the context's `actor`. */
export interface QuestionCaller {
  run: RunRow | null;
  /** A coordinator names itself to withdraw (`coordinator`) ... */
  coordinator?: string | undefined;
  /** ... and its dispatch to read an answer (`coordinator_dispatch_id`). */
  dispatch_id?: string | undefined;
}

/** The run the caller acts through, if it names one. */
export const callingRun = (r: ReadContext): RunRow | null =>
  (r.actor.run_id && getRun(r.db, r.actor.run_id)) || null;

export function mayRead(
  r: ReadContext,
  deps: ServiceDeps,
  caller: QuestionCaller,
  q: StoredQuestion,
): boolean {
  return canDeliverAnswer(
    r.db,
    r.actor,
    q,
    caller.dispatch_id,
    r.now,
    q.asking_session_id ? deps.liveSession?.(q.asking_session_id) : undefined,
    deps.config.liveWindowMs,
  );
}

/**
 * Who asks each kind of question. An agent that takes over decides only about
 * what an agent asked; Docket's own questions stay with the owner.
 */
const ASKED_BY = {
  plain: 'agent',
  rule: 'agent',
  permission: 'agent',
  outcomes: 'agent',
  approval: 'agent',
  scope: 'docket',
  known_gaps: 'docket',
} as const satisfies Record<QuestionKind, 'agent' | 'docket'>;
export const askedBy = (kind: QuestionKind): 'agent' | 'docket' => ASKED_BY[kind];

/** The caller is the item's current lead: its run, its client and its session. */
function leadsItem(r: ReadContext, itemId: string): boolean {
  const lead = activeLead(r.db, itemId);
  return (
    !!lead &&
    !leaseExpired(lead, r.now) &&
    r.actor.kind === 'agent' &&
    r.actor.run_id === lead.id &&
    r.actor.client === lead.client &&
    !!lead.session_id &&
    r.actor.session_id === lead.session_id
  );
}

/** In what role the caller may withdraw `q` or close its answer, if any. */
function withdrawalRights(r: ReadContext, caller: QuestionCaller, q: StoredQuestion) {
  const closingAnswered = q.answered_at !== null;
  const run = q.run_id ? getRun(r.db, q.run_id) : undefined;
  const ownerDismiss =
    r.actor.kind === 'owner' &&
    (closingAnswered || (!!run && !['open', 'needs_input', 'parked'].includes(run.state)));
  const asker =
    !closingAnswered &&
    r.actor.kind === 'agent' &&
    !!run &&
    r.actor.run_id === run.id &&
    r.actor.client === run.client;
  // The stored state says whether the asking run has ended. One that is parked,
  // silent or past its lease hasn't, until a claim, a takeover or the sweep ends it.
  const successor =
    !closingAnswered &&
    !!run &&
    !isRunOpen(run.state) &&
    askedBy(kindOf(q)) === 'agent' &&
    leadsItem(r, q.item_id);
  const name = caller.coordinator;
  const coordinator =
    r.actor.kind === 'agent' &&
    name !== undefined &&
    (run
      ? namesCoordinator(r.db, requireItem(r.db, q.item_id).project_key, run, name)
      : projectCoordinators(r.db, requireItem(r.db, q.item_id).project_key).includes(name));
  return { asker, successor, coordinator, ownerDismiss };
}

export function mayWithdraw(
  r: ReadContext,
  _deps: ServiceDeps,
  caller: QuestionCaller,
  question: StoredQuestion,
): boolean {
  const { asker, successor, coordinator, ownerDismiss } = withdrawalRights(r, caller, question);
  return asker || successor || coordinator || ownerDismiss;
}

/** Who withdrew it, for its history. Only for a caller that `mayWithdraw`. */
export function withdrawnBy(
  r: ReadContext,
  caller: QuestionCaller,
  question: StoredQuestion,
): string {
  const { asker, successor, ownerDismiss } = withdrawalRights(r, caller, question);
  if (ownerDismiss) return 'owner';
  return asker || successor ? callerName(r.db, r.actor) : `${caller.coordinator!} (coordinator)`;
}

export const successorHandle = (questionId: string, sessionId: string) =>
  createHash('sha256').update(questionId).update('\0').update(sessionId).digest('base64url');

function runLocation(run: RunRow): string {
  try {
    const orchestrator = JSON.parse(run.orchestrator ?? '{}') as { dispatch_id?: string };
    if (orchestrator.dispatch_id) return `dispatch ${orchestrator.dispatch_id}`;
  } catch {
    /* A malformed report cannot authorize a destination. */
  }
  try {
    const workspace = JSON.parse(run.workspace ?? '{}') as { path?: string };
    if (workspace.path)
      return `worktree ${workspace.path.replace(/\\/g, '/').split('/').filter(Boolean).at(-1)}`;
  } catch {
    /* Show the stable run instead of an untrusted path. */
  }
  return `run ${run.id} (worktree or dispatch not reported)`;
}

function recordedTakeover(
  db: Db,
  q: Pick<StoredQuestion, 'run_id' | 'item_id'>,
): { by_run_id: string | null } | undefined {
  if (!q.run_id) return undefined;
  const asking = getRun(db, q.run_id);
  if (!asking || asking.state !== 'interrupted') return undefined;
  return db.sqlite
    .prepare(
      `SELECT json_extract(data, '$.by_run_id') AS by_run_id
       FROM events WHERE item_id = ? AND type = 'claim.released'
       AND json_extract(data, '$.run_id') = ? AND json_extract(data, '$.takeover') = 1
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(q.item_id, q.run_id) as { by_run_id: string | null } | undefined;
}

/** Only the current related leads can receive a session-bound owner handoff. */
function relatedLeads(db: Db, itemId: string): RunRow[] {
  const item = requireItem(db, itemId);
  return [activeLead(db, itemId), item.epic_id ? activeLead(db, item.epic_id) : undefined].filter(
    (run): run is RunRow =>
      !!run &&
      run.state !== 'parked' &&
      requireItem(db, run.item_id).project_key === item.project_key,
  );
}

export function stillRelatedSession(
  db: Db,
  itemId: string,
  sessionId: string,
  client: string,
): boolean {
  return relatedLeads(db, itemId).some(
    (run) => run.session_id === sessionId && run.client === client,
  );
}

/**
 * The run that took over keeps the answer while it is live: it still leads the
 * item or its epic, isn't parked and has a valid lease. Without one, also when
 * none was recorded, the answer goes to the item's current lead, as after a
 * normal release (DKT-550).
 */
function takeoverSuccessor(
  db: Db,
  itemId: string,
  byRunId: string | null,
  now: string,
): RunRow | null {
  return (
    relatedLeads(db, itemId).find((run) => run.id === byRunId && !leaseExpired(run, now)) ??
    currentItemLead(db, itemId, now)
  );
}

/** A normal release or end passes an unread answer to the item's current lead. */
function endedRunSuccessor(db: Db, run: RunRow, now: string): RunRow | null {
  if (isRunOpen(run.state) && !leaseExpired(run, now)) return null;
  const lead = currentItemLead(db, run.item_id, now);
  return lead?.id === run.id ? null : lead;
}

function currentItemLead(db: Db, itemId: string, now: string): RunRow | null {
  return (
    relatedLeads(db, itemId).find((lead) => lead.item_id === itemId && !leaseExpired(lead, now)) ??
    null
  );
}

/** The existing two-minute live window protects recent MCP activity without a GET stream. */
function askingSessionGone(
  session: LiveQuestionSession | undefined,
  sessionId: string | null | undefined,
  client: string | null | undefined,
  now: string,
  graceMs: number,
): boolean {
  if (!sessionId || !client) return false;
  return (
    !session ||
    session.session_id !== sessionId ||
    session.client !== client ||
    (!session.stream_open &&
      Math.max(0, ms(now) - ms(session.last_seen_at ?? session.started_at)) > graceMs)
  );
}

/** Owner read and fresh POST resolution share one question-scoped candidate calculation. */
export function questionSuccessorCandidates(
  db: Db,
  questionId: string,
  sessions: readonly LiveQuestionSession[],
  now = new Date().toISOString(),
  graceMs = 120_000,
) {
  const q = db.sqlite.prepare('SELECT * FROM questions WHERE id = ?').get(questionId) as
    StoredQuestion | undefined;
  if (!q) throw new ToolError('not_found', 'No question with that ID. Reload the item.');
  if (q.run_id || !q.asking_session_id || !q.asking_client) {
    if (q.withdrawn_at || q.read_by_agent_at || !q.answered_at) {
      return {
        question: {
          id: q.id,
          item_id: q.item_id,
          client: q.asking_client ?? q.asked_by,
          label: q.asked_by,
          since: q.created_at,
        },
        status: q.withdrawn_at
          ? ('withdrawn' as const)
          : q.read_by_agent_at
            ? ('delivered' as const)
            : ('unanswered' as const),
        note: null,
        candidates: [],
      };
    }
    const takeover = q.answered_at && !q.read_by_agent_at ? recordedTakeover(db, q) : undefined;
    const askingRun = q.run_id ? getRun(db, q.run_id) : undefined;
    const lead = takeover
      ? takeoverSuccessor(db, q.item_id, takeover.by_run_id, now)
      : askingRun && q.answered_at && !q.read_by_agent_at
        ? endedRunSuccessor(db, askingRun, now)
        : null;
    const nextClaimant =
      askingRun &&
      !lead &&
      !activeLead(db, q.item_id) &&
      (!isRunOpen(askingRun.state) || leaseExpired(askingRun, now));
    return {
      question: {
        id: q.id,
        item_id: q.item_id,
        client: q.asking_client ?? q.asked_by,
        label: q.asked_by,
        since: q.created_at,
      },
      status: lead ? ('routed_to_lead' as const) : ('not_session_bound' as const),
      note: lead
        ? lead.id === takeover?.by_run_id
          ? `Answer routed to the recorded takeover lead ${lead.label || lead.client} on ${lead.item_id} (${lead.id}).`
          : `Answer available to the successor lead ${lead.label || lead.client} on ${lead.item_id} (${lead.id}).`
        : nextClaimant
          ? `Delivered to the next agent who claims ${q.item_id}.`
          : null,
      candidates: [],
    };
  }
  const askerGone = askingSessionGone(
    sessions.find((session) => session.session_id === q.asking_session_id),
    q.asking_session_id,
    q.asking_client,
    now,
    graceMs,
  );
  const lead =
    q.answered_at && !q.read_by_agent_at && !q.withdrawn_at && !q.successor_reviewed_at && askerGone
      ? currentItemLead(db, q.item_id, now)
      : null;
  const live = sessions.filter((s) => s.stream_open);
  const askerLive = !askerGone;
  const reviewedLive = live.some(
    (s) =>
      s.session_id === q.successor_session_id &&
      s.client === q.successor_client &&
      stillRelatedSession(db, q.item_id, s.session_id, s.client),
  );
  const status:
    'withdrawn' | 'delivered' | 'unanswered' | 'asker_live' | 'successor_live' | 'lost' =
    q.withdrawn_at
      ? 'withdrawn'
      : q.read_by_agent_at
        ? 'delivered'
        : !q.answered_at
          ? 'unanswered'
          : askerLive
            ? 'asker_live'
            : reviewedLive
              ? 'successor_live'
              : 'lost';
  const leads = relatedLeads(db, q.item_id);
  const candidates =
    status === 'lost'
      ? leads
          .flatMap((run) => {
            const session = live.find(
              (s) =>
                s.session_id === run.session_id &&
                s.client === run.client &&
                s.session_id !== q.asking_session_id,
            );
            if (!session) return [];
            return [
              {
                handle: successorHandle(q.id, session.session_id),
                client: session.client,
                label: run.label || session.client,
                item_id: run.item_id,
                run_id: run.id,
                location: runLocation(run),
                connected_since: session.started_at,
              },
            ];
          })
          .filter(
            (candidate, index, all) =>
              all.findIndex((other) => other.handle === candidate.handle) === index,
          )
          .map((candidate, index) => ({ ...candidate, recommended: index === 0 }))
      : [];
  if (lead) {
    return {
      question: {
        id: q.id,
        item_id: q.item_id,
        client: q.asking_client,
        label: q.asked_by,
        since: q.created_at,
      },
      status: 'routed_to_lead' as const,
      note: `Answer available to the successor lead ${lead.label || lead.client} on ${lead.item_id} (${lead.id}).`,
      candidates: [],
    };
  }
  return {
    question: {
      id: q.id,
      item_id: q.item_id,
      client: q.asking_client,
      label: q.asked_by,
      since: q.created_at,
    },
    status,
    note:
      status === 'lost' &&
      !q.successor_reviewed_at &&
      candidates.length === 0 &&
      !currentItemLead(db, q.item_id, now)
        ? `Delivered to the next agent who claims ${q.item_id}.`
        : null,
    candidates,
  };
}

/** One owner-choice rule for Needs you and the epic headline. The caller's
 * set-based question read supplies only possible runless, unread answers; the
 * live-session check runs only for those rows. Include zero-candidate lost
 * answers so Needs you can keep its coordinator recovery row. */
export interface LostAnswerSeed {
  id: string;
  item_id: string;
  answered_at: string | null;
  read_by_agent_at: string | null;
  withdrawn_at: string | null;
  run_id: string | null;
  asking_session_id: string | null;
  item_status: string;
  item_archived_at: string | null;
}

export function lostAnsweredQuestions<T extends LostAnswerSeed>(
  db: Db,
  questions: readonly T[],
  sessions: readonly LiveQuestionSession[],
  now: string,
  graceMs = 120_000,
): (T & { candidates: number })[] {
  return questions
    .filter(
      (q) =>
        q.run_id === null &&
        q.asking_session_id !== null &&
        q.answered_at !== null &&
        q.read_by_agent_at === null &&
        q.withdrawn_at === null &&
        q.item_archived_at === null &&
        !['done', 'canceled'].includes(q.item_status),
    )
    .flatMap((q) => {
      const view = questionSuccessorCandidates(db, q.id, sessions, now, graceMs);
      return view.status === 'lost' ? [{ ...q, candidates: view.candidates.length }] : [];
    })
    .sort((a, b) => a.answered_at!.localeCompare(b.answered_at!) || a.id.localeCompare(b.id));
}

/** A read by another agent cannot consume or reveal the asking run's answer. */
export function recordedCoordinator(run: { orchestrator: string | null } | undefined) {
  if (!run?.orchestrator) return null;
  try {
    const value = JSON.parse(run.orchestrator) as {
      name?: unknown;
      dispatch_id?: unknown;
      session_id?: unknown;
    };
    return typeof value.name === 'string' &&
      /^[^\r\n]{1,100}$/.test(value.name) &&
      typeof value.dispatch_id === 'string' &&
      /^ctx_[A-Za-z0-9_-]{1,96}$/.test(value.dispatch_id) &&
      typeof value.session_id === 'string' &&
      /^[A-Za-z0-9_-]{1,128}$/.test(value.session_id)
      ? { name: value.name, dispatch_id: value.dispatch_id, session_id: value.session_id }
      : null;
  } catch {
    return null;
  }
}

/**
 * DKT-608: whether the caller leads the asking item now, following takeovers:
 * the live run that took over when one is recorded, else the item's current
 * lead. Only that run is told of a discussion (a write's notice, or a read that
 * marks it told); a former lead may still read the question but tells nobody.
 */
export function leadsAskingItem(
  db: Db,
  actor: Actor,
  q: Pick<StoredQuestion, 'run_id' | 'item_id'>,
  now: string,
): boolean {
  if (actor.kind !== 'agent') return false;
  const takeover = recordedTakeover(db, q);
  const lead = takeover
    ? takeoverSuccessor(db, q.item_id, takeover.by_run_id, now)
    : currentItemLead(db, q.item_id, now);
  return (
    !!lead &&
    actor.run_id === lead.id &&
    actor.client === lead.client &&
    !!lead.session_id &&
    actor.session_id === lead.session_id
  );
}

/**
 * DKT-657: the run that answers for a review the owner discusses, and may send
 * a new packet or withdraw it: the reviewed item's lead now, or, when the item
 * has no lead (its agent finished after handing off, and an item in Review
 * can't be claimed), the lead of its epic.
 */
export function reviewLead(db: Db, itemId: string, now: string): RunRow | null {
  if (activeLead(db, itemId)) return currentItemLead(db, itemId, now);
  const epic = requireItem(db, itemId).epic_id;
  return epic ? currentItemLead(db, epic, now) : null;
}

/** The caller is `reviewLead` of this item: its run, its client and its session. */
export function leadsReviewedItem(db: Db, actor: Actor, itemId: string, now: string): boolean {
  if (actor.kind !== 'agent') return false;
  const lead = reviewLead(db, itemId, now);
  return (
    !!lead &&
    actor.run_id === lead.id &&
    actor.client === lead.client &&
    !!lead.session_id &&
    actor.session_id === lead.session_id
  );
}

export function canDeliverAnswer(
  db: Db,
  actor: Actor,
  q: Pick<StoredQuestion, 'run_id' | 'item_id' | 'asked_by'> &
    Partial<
      Pick<
        StoredQuestion,
        | 'asking_session_id'
        | 'asking_client'
        | 'successor_session_id'
        | 'successor_client'
        | 'successor_reviewed_at'
      >
    >,
  coordinatorDispatchId?: string,
  now = new Date().toISOString(),
  askingSession?: LiveQuestionSession,
  graceMs = 120_000,
): boolean {
  if (actor.kind !== 'agent') return false;
  const run = q.run_id ? getRun(db, q.run_id) : undefined;
  if (q.run_id === null) {
    if (!actor.session_id) return false;
    if (q.successor_reviewed_at) {
      return (
        q.successor_session_id === actor.session_id &&
        q.successor_client === actor.client &&
        relatedLeads(db, q.item_id).some(
          (lead) =>
            lead.session_id === actor.session_id &&
            lead.client === actor.client &&
            !leaseExpired(lead, now) &&
            (!actor.run_id || lead.id === actor.run_id),
        )
      );
    }
    if (q.asking_session_id === actor.session_id && q.asking_client === actor.client) return true;
    if (!askingSessionGone(askingSession, q.asking_session_id, q.asking_client, now, graceMs))
      return false;
    const successor = currentItemLead(db, q.item_id, now);
    return (
      !!successor &&
      actor.run_id === successor.id &&
      actor.client === successor.client &&
      !!successor.session_id &&
      actor.session_id === successor.session_id
    );
  }
  if (!run || run.item_id !== q.item_id) return false;
  const takeover = recordedTakeover(db, q);
  if (takeover) {
    const successor = takeoverSuccessor(db, q.item_id, takeover.by_run_id, now);
    return (
      !!successor &&
      actor.run_id === successor.id &&
      actor.client === successor.client &&
      !!successor.session_id &&
      actor.session_id === successor.session_id
    );
  }
  if (!isRunOpen(run.state) || leaseExpired(run, now)) {
    const successor = endedRunSuccessor(db, run, now);
    if (
      successor &&
      actor.run_id === successor.id &&
      actor.client === successor.client &&
      !!successor.session_id &&
      actor.session_id === successor.session_id
    )
      return true;
    // A normally finished run can still collect its answer until another lead claims.
    if (
      run.state === 'finished' &&
      !activeLead(db, q.item_id) &&
      actor.run_id === run.id &&
      actor.client === run.client &&
      !!run.session_id &&
      actor.session_id === run.session_id
    )
      return true;
  } else if (
    actor.run_id === run.id &&
    actor.client === run.client &&
    !!run.session_id &&
    actor.session_id === run.session_id
  )
    return true;
  const coordinator = recordedCoordinator(run);
  return (
    !!coordinator &&
    actor.run_id === run.id &&
    actor.label === coordinator.name &&
    coordinatorDispatchId === coordinator.dispatch_id &&
    actor.session_id === coordinator.session_id
  );
}
