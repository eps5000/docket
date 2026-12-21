/**
 * Bounded waits for a running build change, or for the owner on an item: one
 * named request, or (DKT-650) every needed answer of the item.
 */
import { ToolError } from '@docket/shared';
import type { Runtime } from '../runtime.js';
import { readContext, type ReadContext } from './contracts.js';
import { isReady, itemAnswers, readyAt, unreadAnswers } from './questions/delivery.js';
import { canDeliverAnswer, reviewLead } from './questions/rights.js';
import {
  neededNow,
  newestOpenQuestion,
  questionTalkStarted,
  type StoredQuestion,
} from './questions/state.js';
import { SYSTEM_ACTOR, type Actor } from './write.js';
import { packetTalk } from './packet-talk.js';

export interface ConditionalInput {
  until_production?: string;
  since_commit?: string;
  until_decision?: string;
  decision_ref?: string;
  run?: string;
  /** Trusted route header, never taken from the query. */
  session_id?: string;
}

export interface ConditionalResult {
  condition_status: 'changed' | 'timeout' | 'closed' | 'aborted';
  server_commit?: string;
  linear_main?: 'yes' | 'no' | 'unknown';
  decision_ref?: string;
}

/** DKT-373's documented linear-main merge-order fallback, never presented as graph ancestry. */
function linearMain(runtime: Runtime, target: string, running: string): 'yes' | 'no' | 'unknown' {
  if (target === running) return 'yes';
  const rows = runtime.db.sqlite
    .prepare(
      `SELECT repo, merged_sha, merged_at, default_branch FROM github_prs
       WHERE lower(merged_sha) IN (?, ?) AND state = 'merged' AND merged_at IS NOT NULL
         AND base_branch IS NOT NULL AND base_branch = default_branch LIMIT 21`,
    )
    .all(target, running) as {
    repo: string;
    merged_sha: string;
    merged_at: string;
    default_branch: string;
  }[];
  if (rows.length > 20) return 'unknown';
  const positions = new Set<'yes' | 'no'>();
  for (const t of rows.filter((r) => r.merged_sha.toLowerCase() === target)) {
    for (const r of rows.filter(
      (x) =>
        x.merged_sha.toLowerCase() === running &&
        x.repo.toLowerCase() === t.repo.toLowerCase() &&
        x.default_branch === t.default_branch,
    )) {
      const a = Date.parse(t.merged_at);
      const b = Date.parse(r.merged_at);
      if (Number.isFinite(a) && Number.isFinite(b) && a !== b) positions.add(a < b ? 'yes' : 'no');
    }
  }
  return positions.size === 1 ? [...positions][0]! : 'unknown';
}

/** The answers part of a decision wait: the item wait's ref is `<item>_<event seq it began at>`. */
interface Decision {
  ref: string;
  done: boolean;
  /** When to look again although no event came: an answer that is ready by then. */
  recheckAt?: number;
}

const itemRef = (item: string, ref: string): number | null => {
  const rest = ref.startsWith(`${item}_`) ? ref.slice(item.length + 1) : '';
  return /^[0-9]{1,15}$/.test(rest) ? Number(rest) : null;
};

/** The earliest time one of these saved answers becomes ready, as epoch ms. */
function firstReady(r: ReadContext, answers: StoredQuestion[]): number | undefined {
  const times = answers
    .map((q) => readyAt(r, q))
    .filter((at): at is string => at !== null)
    .map((at) => Date.parse(at));
  return times.length > 0 ? Math.min(...times) : undefined;
}

/**
 * DKT-650's item-wide wait, or DKT-747's wait for the authenticated run's own
 * ready answer and discussion. The runless form keeps the older item-wide rule.
 */
function mayReceive(runtime: Runtime, actor: Actor, q: StoredQuestion, now: string): boolean {
  const asking = q.asking_session_id ? runtime.mcp.session(q.asking_session_id) : undefined;
  return canDeliverAnswer(
    runtime.db,
    actor,
    q,
    undefined,
    now,
    asking ? { ...asking, stream_open: runtime.mcp.hasStream(asking.session_id) } : undefined,
    runtime.config.liveWindowMs,
  );
}

function itemDecision(
  runtime: Runtime,
  r: ReadContext,
  item: string,
  since: number,
  actor?: Actor,
): Decision {
  const deps = { services: () => runtime.services };
  const unread = unreadAnswers(r, item).filter(
    (q) => !actor || mayReceive(runtime, actor, q, r.now),
  );
  const ready = actor ? unread.some((q) => isReady(r, deps, q)) : itemAnswers(r, deps, item).ready;
  // A runless caller keeps the legacy event wake. A run sees only its own discussion or deferral;
  // Send these now makes its unread answer ready, which the first predicate catches.
  const sent = actor
    ? (
        runtime.db.sqlite
          .prepare(
            `SELECT type, data FROM events WHERE item_id = ? AND seq > ?
             AND (type IN ('question.discussion_started', 'packet.discussion_started')
               OR (type = 'question.wait_set' AND actor_kind = 'owner'))`,
          )
          .all(item, since) as { type: string; data: string }[]
      ).some((event) => {
        const data = JSON.parse(event.data) as { question_id?: string; packet_id?: string };
        if (event.type !== 'packet.discussion_started') {
          const q = runtime.db.sqlite
            .prepare('SELECT * FROM questions WHERE id = ? AND item_id = ?')
            .get(data.question_id, item) as StoredQuestion | undefined;
          if (!q || !mayReceive(runtime, actor, q, r.now)) return false;
          // Answer later releases this run only after its last needed question.
          return (
            event.type !== 'question.wait_set' ||
            !neededNow(r, item).some((needed) => mayReceive(runtime, actor, needed, r.now))
          );
        }
        return !!data.packet_id && reviewLead(runtime.db, item, r.now)?.id === actor.run_id;
      })
    : !!runtime.db.sqlite
        .prepare(
          `SELECT 1 FROM events WHERE item_id = ? AND seq > ?
           AND type IN ('question.answers_sent', 'question.discussion_started', 'packet.discussion_started') LIMIT 1`,
        )
        .get(item, since);
  const discussed = actor
    ? (
        runtime.db.sqlite
          .prepare(
            `SELECT * FROM questions WHERE item_id = ?
             AND answered_at IS NULL AND withdrawn_at IS NULL`,
          )
          .all(item) as StoredQuestion[]
      ).some((q) => questionTalkStarted(q) && mayReceive(runtime, actor, q, r.now))
    : false;
  return {
    ref: `${item}_${since}`,
    done: ready || sent || discussed,
    recheckAt: firstReady(
      r,
      unread.filter((q) => !isReady(r, deps, q)),
    ),
  };
}

/** DKT-655: the owner put `question` off until a ticket after event `since` (*Answer later*). */
function putOffSince(r: ReadContext, question: StoredQuestion, since: number): boolean {
  return !!r.db.sqlite
    .prepare(
      `SELECT 1 FROM events WHERE item_id = ? AND seq > ? AND type = 'question.wait_set'
       AND actor_kind = 'owner' AND json_extract(data, '$.question_id') = ? LIMIT 1`,
    )
    .get(question.item_id, since, question.id);
}

function decision(
  runtime: Runtime,
  item: string,
  ref: string | undefined,
  since: number,
  actor?: Actor,
): Decision {
  const sql = runtime.db.sqlite;
  const r = readContext(runtime.db, SYSTEM_ACTOR, runtime.clock());
  const deps = { services: () => runtime.services };
  if (ref) {
    const began = itemRef(item, ref);
    if (began !== null) return itemDecision(runtime, r, item, began, actor);
    const question = sql
      .prepare('SELECT * FROM questions WHERE id = ? AND item_id = ?')
      .get(ref, item) as StoredQuestion | undefined;
    if (question) {
      if (actor && !mayReceive(runtime, actor, question, r.now))
        throw new ToolError(
          'forbidden',
          'This run cannot wait on that question. Read the item again.',
        );
      if (question.withdrawn_at)
        throw new ToolError('conflict', 'That question was withdrawn. Read the item again.');
      // A named question: its answer, once it is ready, or
      // the owner's wish to discuss it (DKT-608): its agent has to talk, not wait. Or the
      // owner put it off until a ticket since the wait began (DKT-655): it can go on.
      return {
        ref,
        done:
          isReady(r, deps, question) ||
          questionTalkStarted(question) ||
          putOffSince(r, question, since),
        recheckAt: firstReady(r, [question]),
      };
    }
    const packet = sql
      .prepare('SELECT id, state FROM packets WHERE id = ? AND item_id = ?')
      .get(ref, item) as { id: string; state: string } | undefined;
    if (packet) {
      if (actor && reviewLead(runtime.db, item, r.now)?.id !== actor.run_id)
        throw new ToolError(
          'forbidden',
          'This run cannot wait on that packet. Read the item again.',
        );
      if (packet.state === 'withdrawn')
        throw new ToolError('conflict', 'That packet was withdrawn. Read the item again.');
      // DKT-657: the owner wants to discuss the review: its agent has to talk, not wait.
      return {
        ref,
        done: packet.state === 'decided' || packetTalk(runtime.db, packet.id) !== null,
      };
    }
    throw new ToolError('not_found', 'That decision is not on this item. Read the item again.');
  }
  // One needed question and no answer to read: wait for it, as before.
  const needed = neededNow(r, item);
  if (actor) {
    // A run cannot acquire another run's question reference through an item wait.
    // A review lead still pins its packet when no question or answer needs it.
    if (!itemAnswers(r, deps, item).waits) {
      const packet = sql
        .prepare(
          "SELECT id FROM packets WHERE item_id = ? AND state = 'open' ORDER BY round DESC LIMIT 1",
        )
        .get(item) as { id: string } | undefined;
      if (packet && reviewLead(runtime.db, item, r.now)?.id === actor.run_id)
        return { ref: packet.id, done: packetTalk(runtime.db, packet.id) !== null };
    }
    return itemDecision(runtime, r, item, since, actor);
  }
  if (needed.length === 1 && unreadAnswers(r, item).length === 0)
    return { ref: needed[0]!.id, done: false };
  // Several, or answers too: wait for every needed answer of the item.
  if (itemAnswers(r, deps, item).waits) return itemDecision(runtime, r, item, since);
  const packet = sql
    .prepare(
      "SELECT id FROM packets WHERE item_id = ? AND state = 'open' ORDER BY round DESC LIMIT 1",
    )
    .get(item) as { id: string } | undefined;
  if (packet) return { ref: packet.id, done: packetTalk(runtime.db, packet.id) !== null };
  // Only a question that can wait or is being discussed is open: wait for it, as before. One
  // the owner discusses ends the wait at once (DKT-608): its agent has to talk.
  const question = newestOpenQuestion(r, item);
  if (question) return { ref: question.id, done: question.discussed };
  const latest = sql
    .prepare(
      `SELECT id, done FROM (
         SELECT id, answered_at IS NOT NULL AS done, created_at FROM questions
           WHERE item_id = ? AND withdrawn_at IS NULL
         UNION ALL
         SELECT id, state = 'decided' AS done, created_at FROM packets
           WHERE item_id = ? AND state != 'withdrawn'
       ) ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(item, item) as { id: string; done: number } | undefined;
  if (!latest) throw new ToolError('not_found', 'This item has no packet or question to wait for.');
  return { ref: latest.id, done: latest.done === 1 };
}

export async function waitForCondition(
  runtime: Runtime,
  input: ConditionalInput,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ConditionalResult> {
  let actor: Actor | undefined;
  if (input.run) {
    if (!input.until_decision) throw new ToolError('validation', 'run requires until_decision.');
    const session = input.session_id ? runtime.mcp.session(input.session_id) : undefined;
    const row = runtime.db.sqlite
      .prepare('SELECT item_id, session_id, client, label FROM runs WHERE id = ?')
      .get(input.run) as
      | { item_id: string; session_id: string | null; client: string; label: string | null }
      | undefined;
    if (
      !session ||
      !row ||
      row.item_id !== input.until_decision ||
      row.session_id !== input.session_id ||
      row.client !== session.client
    )
      throw new ToolError(
        'forbidden',
        'This run is not bound to the caller session. Rebind the run and retry.',
      );
    actor = {
      kind: 'agent',
      client: session.client,
      label: row.label,
      session_id: input.session_id,
      run_id: input.run,
    };
  }
  if (!!input.until_production === !!input.until_decision)
    throw new ToolError('validation', 'Choose exactly one wait condition.');
  if (input.until_production) {
    if (input.decision_ref)
      throw new ToolError('validation', 'decision_ref requires until_decision.');
    const current = runtime.appCommit;
    if (!current) throw new ToolError('unavailable', 'The running build has no commit. Try later.');
    if (current === input.until_production || !input.since_commit || current !== input.since_commit)
      return {
        condition_status: 'changed',
        server_commit: current,
        linear_main: linearMain(runtime, input.until_production, current),
      };
    const latest = runtime.db.sqlite
      .prepare('SELECT coalesce(max(seq), 0) AS seq FROM events')
      .get() as {
      seq: number;
    };
    // The running image changes by restart; close releases this wait and the helper reconnects.
    const waited = await runtime.changes.wait({
      cursor: latest.seq,
      types: ['__build_changed__'],
      timeoutMs,
      signal,
    });
    if (waited.status === 'closed' || waited.status === 'aborted')
      return { condition_status: waited.status };
    return {
      condition_status:
        runtime.appCommit === input.until_production || runtime.appCommit !== input.since_commit
          ? 'changed'
          : 'timeout',
      server_commit: runtime.appCommit ?? current,
      linear_main: linearMain(runtime, input.until_production, runtime.appCommit ?? current),
    };
  }
  if (input.since_commit)
    throw new ToolError('validation', 'since_commit requires until_production.');
  const item = input.until_decision!;
  const latest = runtime.db.sqlite
    .prepare('SELECT coalesce(max(seq), 0) AS seq FROM events')
    .get() as {
    seq: number;
  };
  const first = decision(runtime, item, input.decision_ref, latest.seq, actor);
  if (first.done) return { condition_status: 'changed', decision_ref: first.ref };
  // An answer that becomes ready by time writes no event: look again then.
  const untilReady =
    first.recheckAt === undefined
      ? timeoutMs
      : Math.max(1_000, first.recheckAt - runtime.clock().getTime() + 1_000);
  const waited = await runtime.changes.wait({
    cursor: latest.seq,
    item_id: item,
    types: [
      'review.decided',
      'question.answered',
      'question.answers_sent',
      'question.discussion_started',
      // DKT-655: the owner put a question off until a ticket.
      'question.wait_set',
      'packet.discussion_started',
      'packet.withdrawn',
      'question.withdrawn',
    ],
    timeoutMs: Math.min(timeoutMs, untilReady),
    signal,
  });
  if (waited.status === 'closed' || waited.status === 'aborted')
    return { condition_status: waited.status };
  const after = decision(runtime, item, first.ref, latest.seq, actor);
  return { condition_status: after.done ? 'changed' : 'timeout', decision_ref: first.ref };
}
