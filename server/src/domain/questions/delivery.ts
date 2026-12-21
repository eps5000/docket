/**
 * How an answer gets to its agent (DKT-306): when it is ready, telling the
 * agent, handing it over once, the state of the run that waits, and the
 * coordinator's relay. DKT-665 moved today's rules here; DKT-650 added when
 * answers go and the shared relay; DKT-668 a changed answer, which an agent
 * that had the old one gets again, once, with both (`changedFrom`).
 * What one read shows of it is in `shown.ts`.
 *
 * An answer is **ready** (an agent that reads gets it) when the owner sent it,
 * or 2 minutes after the owner's last answer on the epic (`stateOf`). It is
 * **sent** (`answer_ready_at` is set and the agent is told) at *Send*, at once
 * for a single question, or once it is ready and its item has no needed question
 * left. Both are worked out from what is stored, so a restart loses nothing and
 * tells nothing twice.
 *
 * `questions.relay_id` names the relay an answer went with; acknowledging,
 * undoing and the item page go by it, never by its question.
 */
import { ToolError, type QuestionChoice, type QuestionReach } from '@docket/shared';
import type { MessagesService, ReadContext, ReceiptContext, ServiceDeps } from '../contracts.js';
import { withGivenAnswerDecisionVersions } from '../decisions.js';
import { newId } from '../ids.js';
import { getRun, ms, requireItem, type ItemRow } from '../model.js';
import { parseQuestionChoice } from '../question-form.js';
import type { InverseOp, WriteContext } from '../write.js';
import { mayRead, recordedCoordinator, type QuestionCaller } from './rights.js';
import { factsOf, neededNow, stateOf, type StoredQuestion } from './state.js';

/** One answer an agent may have now, complete by itself. */
export interface ReadyAnswer {
  question_id: string;
  item_id: string;
  question: string;
  answer: string;
  /** Null for a free text and for "None of these", which `answer` says. */
  choice: QuestionChoice | null;
  reach: QuestionReach | null;
  answered_at: string;
  /** The answer the agent was given before, when the owner changed it. */
  changed_from: string | null;
}

type Ctx = Pick<ReadContext, 'db' | 'now'>;
type SwitchDeps = Pick<ServiceDeps, 'services'>;

/** The item's answers nobody was given yet, in the order their questions were asked. */
export function unreadAnswers(r: Pick<ReadContext, 'db'>, itemId: string): StoredQuestion[] {
  return r.db.sqlite
    .prepare(
      `SELECT * FROM questions WHERE item_id = ? AND answered_at IS NOT NULL
       AND read_by_agent_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at, id`,
    )
    .all(itemId) as StoredQuestion[];
}

/** How far an answer applies: smaller than the question's reach when the owner chose so. */
export const reachOf = (q: StoredQuestion) => q.answer_reach ?? q.reach;

/**
 * Whether an agent may have this saved answer now (FR-017): it was sent, or 2
 * minutes passed since the owner's last answer on the epic.
 */
export function isReady(r: Ctx, _deps: SwitchDeps, q: StoredQuestion): boolean {
  if (q.answered_at === null || q.withdrawn_at !== null) return false;
  if (alreadySent(r, q)) return true;
  return stateOf(q, factsOf(r as ReadContext, q), r.now).ready;
}

/**
 * Every ready answer on the item that the caller may read and nobody was given
 * yet, the oldest question first.
 */
export function readyAnswers(
  r: ReadContext,
  deps: ServiceDeps,
  itemId: string,
  run: QuestionCaller,
): ReadyAnswer[] {
  return unreadAnswers(r, itemId)
    .filter((q) => isReady(r, deps, q) && mayRead(r, deps, run, q))
    .map((q) => ({
      question_id: q.id,
      item_id: q.item_id,
      question: q.text,
      answer: q.answer!,
      choice: parseQuestionChoice(q.answer_choice),
      reach: reachOf(q),
      answered_at: q.answered_at!,
      changed_from: changedFrom(r, q),
    }));
}

/**
 * The answer the agent had before the owner changed it (DKT-668), while the
 * changed one isn't given yet; null when the agent never had one. Each change
 * after an agent had the answer names it on its `question.answered` event
 * (`changed_from`), and a further change before the next read carries it on, so
 * the newest one that wasn't undone says it.
 */
export function changedFrom(r: Pick<ReadContext, 'db'>, q: StoredQuestion): string | null {
  if (q.answered_at === null || q.read_by_agent_at !== null) return null;
  return latestAnswer(r, q)?.changed_from ?? null;
}

// Before 0079 an unheld owner event was itself the notice. A null send time
// alone cannot distinguish that answer from one still waiting for Send.
// Missing history is not proof of a notice. Keep such answers eligible.
export function alreadySent(r: Pick<ReadContext, 'db'>, q: StoredQuestion): boolean {
  if (q.answer_ready_at !== null) return true;
  const event = latestAnswer(r, q);
  return event?.actor_kind === 'owner' && !event.held;
}

function latestAnswer(r: Pick<ReadContext, 'db'>, q: StoredQuestion) {
  return r.db.sqlite
    .prepare(
      `SELECT e.actor_kind, json_extract(e.data, '$.held') AS held,
              json_extract(e.data, '$.changed_from') AS changed_from FROM events e
       WHERE e.item_id = ? AND e.type = 'question.answered'
         AND json_extract(e.data, '$.question_id') = ?
         AND NOT EXISTS (SELECT 1 FROM events u WHERE u.item_id = e.item_id
           AND u.type = 'question.answered' AND u.seq > e.seq
           AND json_extract(u.data, '$.undo_of') = e.mutation_id)
       ORDER BY e.seq DESC LIMIT 1`,
    )
    .get(q.item_id, q.id) as
    { actor_kind: string; held: number | null; changed_from: string | null } | undefined;
}

/**
 * The answer as an agent is given it: a changed one says so, with the answer
 * it had before, after the new one, so it still starts with "Chose:" (DKT-668).
 */
export function toldAnswer(r: Pick<ReadContext, 'db'>, q: StoredQuestion): string | null {
  const before = changedFrom(r, q);
  return before === null
    ? q.answer
    : `${q.answer ?? ''}\n\nThe owner changed this answer after you had it. Before: ${before}`;
}

/** Mark these answers as given to the caller, each once. Bookkeeping, not an event. */
export function give(
  r: ReceiptContext,
  _deps: ServiceDeps,
  answers: readonly Pick<ReadyAnswer, 'question_id'>[],
  _run: QuestionCaller,
): void {
  const sql = r.db.sqlite;
  for (const { question_id } of answers) {
    const q = sql.prepare('SELECT id, run_id FROM questions WHERE id = ?').get(question_id) as Pick<
      StoredQuestion,
      'id' | 'run_id'
    >;
    withGivenAnswerDecisionVersions(r.db, q.id, () => {
      sql.prepare('UPDATE questions SET read_by_agent_at = ? WHERE id = ?').run(r.now, q.id);
    });
    if (q.run_id && !stillWaits(r, q.run_id)) {
      sql
        .prepare(
          "UPDATE runs SET state = 'open', updated_at = ? WHERE id = ? AND state = 'needs_input'",
        )
        .run(r.now, q.run_id);
    }
  }
}

// ---- When answers go ----

/** The epic of an item, or the item itself without one: what one answer window shows. */
function topOf(r: Pick<ReadContext, 'db'>, itemId: string): ItemRow {
  const item = requireItem(r.db, itemId);
  return item.type !== 'Epic' && item.epic_id ? requireItem(r.db, item.epic_id) : item;
}

/**
 * Saved answers in the window of `topId` that the agent wasn't sent yet, oldest
 * question first. The last page lists them and *Send* sends them (DKT-652).
 */
export function unsent(
  r: Pick<ReadContext, 'db'>,
  topId: string,
  saving?: string,
): StoredQuestion[] {
  const candidates = r.db.sqlite
    .prepare(
      `SELECT q.* FROM questions q JOIN items i ON i.id = q.item_id
       WHERE (i.id = ? OR i.epic_id = ?) AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL
         AND q.read_by_agent_at IS NULL AND q.answer_ready_at IS NULL
       ORDER BY q.created_at, q.id`,
    )
    .all(topId, topId) as StoredQuestion[];
  // The current save has already written its event but still needs its relay.
  return candidates.filter((q) => q.id === saving || !alreadySent(r, q));
}

/**
 * The owner answered `q` alone: nothing else of its window is open or waits to
 * be sent, so the window showed one question and its button sends it.
 */
function alone(r: Pick<ReadContext, 'db'>, q: StoredQuestion): boolean {
  const top = topOf(r, q.item_id);
  const others = r.db.sqlite
    .prepare(
      `SELECT 1 FROM questions x JOIN items i ON i.id = x.item_id
       WHERE (i.id = ? OR i.epic_id = ?) AND x.id <> ? AND x.withdrawn_at IS NULL
         AND x.answered_at IS NULL
       LIMIT 1`,
    )
    .get(top.id, top.id, q.id);
  return others === undefined && !unsent(r, top.id).some((other) => other.id !== q.id);
}

/**
 * Whether saving this answer sends it at once: for a question the owner answers
 * alone. Otherwise it waits for
 * *Send* or the 2 minutes. `answers.save` says so on its event (`held`).
 */
export function sendsAtOnce(
  r: Pick<ReadContext, 'db'>,
  _deps: SwitchDeps,
  q: StoredQuestion,
): boolean {
  return alone(r, q);
}

/**
 * *Send these now* (and *Send*): every saved answer of the epic (or ticket
 * without one) goes to its agent, also while needed questions are left.
 * It can't be undone: the agent may have them.
 */
export function sendNow(w: WriteContext, deps: ServiceDeps, itemId: string): void {
  const answers = unsent(w, topOf(w, itemId).id);
  if (answers.length === 0)
    throw new ToolError('conflict', 'Nothing to send: the agent already has every saved answer.');
  send(w, deps, answers, { undoable: false });
}

/** When the next saved answer of the epic goes by itself; null when none waits. */
export function nextReadyAt(r: ReadContext, _deps: ServiceDeps, epicId: string): string | null {
  return (
    unsent(r, epicId)
      .map((q) => stateOf(q, factsOf(r, q), r.now))
      .filter((status) => !status.ready)
      .map((status) => status.ready_at!)
      .sort()[0] ?? null
  );
}

interface Due {
  nextDeadline: number | null;
  /** Ready answers of items with no needed question left, by item. */
  ready: Map<string, StoredQuestion[]>;
  /** Sent answers whose relay waited for another coordinator's attempt, by item. */
  relays: Map<string, StoredQuestion[]>;
}

const byItem = (answers: StoredQuestion[]) => {
  const items = new Map<string, StoredQuestion[]>();
  for (const q of answers) items.set(q.item_id, [...(items.get(q.item_id) ?? []), q]);
  return items;
};

/** What `sendDue` would do now. */
function due(r: Ctx): Due {
  let nextDeadline: number | null = null;
  const sql = r.db.sqlite;
  const ready = byItem(
    (
      sql
        .prepare(
          `SELECT * FROM questions WHERE answered_at IS NOT NULL AND withdrawn_at IS NULL
           AND read_by_agent_at IS NULL AND answer_ready_at IS NULL ORDER BY created_at, id`,
        )
        .all() as StoredQuestion[]
    ).filter((q) => {
      if (alreadySent(r, q)) return false;
      const status = stateOf(q, factsOf(r as ReadContext, q), r.now);
      if (status.ready) return true;
      if (status.ready_at) {
        const deadline = Date.parse(status.ready_at);
        if (nextDeadline === null || deadline < nextDeadline) nextDeadline = deadline;
      }
      return false;
    }),
  );
  for (const itemId of [...ready.keys()])
    if (neededNow(r as ReadContext, itemId).length > 0) ready.delete(itemId);
  const owed = (
    sql
      .prepare(
        `SELECT * FROM questions WHERE answered_at IS NOT NULL AND withdrawn_at IS NULL
         AND read_by_agent_at IS NULL AND answer_ready_at IS NOT NULL AND relay_id IS NULL
         AND run_id IS NOT NULL ORDER BY created_at, id`,
      )
      .all() as StoredQuestion[]
  ).filter((q) => coordinatorOf(r, q) && !openRelay(r, q.item_id));
  return { ready, relays: byItem(owed), nextDeadline };
}

/**
 * Docket's own clock (the sweeper, as the owner): tell agents about answers
 * whose 2 minutes passed once their item has no needed question left, and
 * write the relays that waited for another coordinator's attempt. Returns how
 * many items it told. Run it as the owner: the installed relay counts only the
 * owner's `question.relayed`.
 */
export function sendDue(w: WriteContext, deps: ServiceDeps): number {
  const { ready, relays } = due(w);
  for (const answers of ready.values()) send(w, deps, answers, { undoable: false });
  for (const [itemId, answers] of relays) relay(w, requireItem(w.db, itemId), answers, null);
  return ready.size + relays.size;
}

/** Whether `sendDue` has anything to do now; a read, so the sweeper writes only when it has. */
export function anythingDue(r: ReadContext, _deps: SwitchDeps): boolean {
  return answerSchedule(r).due;
}

/** One scan for the current sweep and the next future deadline. Already-ready
 * answers held by an open question must never cause a zero-delay retry loop. */
export function answerSchedule(r: ReadContext) {
  const { ready, relays, nextDeadline } = due(r);
  return { due: ready.size + relays.size > 0, nextDeadline };
}

/**
 * Send `answers`: each is ready from now and its agent is told, through one
 * `question.answers_sent` per item and the coordinator's
 * relay. `undoable` only inside the owner's answer, whose Undo takes it back.
 */
function send(
  w: WriteContext,
  _deps: ServiceDeps,
  answers: StoredQuestion[],
  { undoable, saved }: { undoable: boolean; saved?: string },
): void {
  for (const [itemId, mine] of byItem(answers)) {
    const item = requireItem(w.db, itemId);
    // What Undo of the answer restores: not sent. An event needs one to be undone.
    const notSent = new Map(
      mine.map((q) => [q.id, w.update('questions', q.id, { answer_ready_at: w.now })]),
    );
    // The answer just saved says by itself that it went; others that go with it need this.
    if (mine.some((q) => q.id !== saved))
      w.event({
        type: 'question.answers_sent',
        summary:
          mine.length === 1
            ? 'Your answer went to the agent.'
            : `Your ${mine.length} answers went to the agent together.`,
        item_id: item.id,
        project_key: item.project_key,
        data: { question_ids: mine.map((q) => q.id) },
        objects: mine.map((q) => ({ kind: 'question' as const, id: q.id })),
        // Undo of the answer also clears its relay (`answerIn`); Send can't be undone.
        inverse: undoable ? [...notSent.values()] : null,
      });
    relay(
      w,
      item,
      mine.map((q) => w.require('questions', q.id) as StoredQuestion),
      undoable ? notSent : null,
    );
  }
}

// ---- The coordinator's relay ----

/** The asking run's recorded coordinator, who gets the relay. */
function coordinatorOf(r: Pick<ReadContext, 'db'>, q: Pick<StoredQuestion, 'run_id'>) {
  return recordedCoordinator(q.run_id ? getRun(r.db, q.run_id) : undefined);
}

interface RelayRow {
  id: string;
  question_id: string;
  coordinator: string;
  state: 'pending' | 'acknowledged' | 'withdrawn' | 'discarded';
  attempt_count: number;
  acknowledged_at: string | null;
}

/** The relay's answers that still count: answered and not withdrawn. */
function relayAnswers(r: Pick<ReadContext, 'db'>, relayId: string, except?: string): string[] {
  return (
    r.db.sqlite
      .prepare(
        `SELECT id FROM questions WHERE relay_id = ? AND answered_at IS NOT NULL
         AND withdrawn_at IS NULL AND id <> ? ORDER BY created_at, id`,
      )
      .all(relayId, except ?? '') as { id: string }[]
  ).map((q) => q.id);
}

/**
 * The item's relay that nobody has tried to send yet: there is at most one, and
 * every answer for its coordinator joins it.
 */
function openRelay(r: Pick<ReadContext, 'db'>, itemId: string): RelayRow | null {
  const candidates = r.db.sqlite
    .prepare(
      `SELECT qr.* FROM question_relays qr JOIN questions q ON q.id = qr.question_id
       WHERE q.item_id = ? AND qr.state = 'pending' AND qr.attempt_count = 0
       ORDER BY qr.created_at, qr.id`,
    )
    .all(itemId) as RelayRow[];
  return candidates.find((relay) => relayAnswers(r, relay.id).length > 0) ?? null;
}

/**
 * Put sent answers in the coordinator's relay. An answer for the coordinator of
 * the item's relay that wasn't tried yet joins it, with no event: the installed
 * relay stops when one batch names two relays (`multiple_answer_relays`).
 * Without one, a new relay carries it and the item's earlier answers for the
 * same coordinator still waiting for theirs, with one `question.relayed`. An
 * answer for another coordinator waits until that relay was tried (`sendDue`).
 * An answer that already went with a relay keeps it.
 */
function relay(
  w: WriteContext,
  item: ItemRow,
  answers: StoredQuestion[],
  undo: ReadonlyMap<string, InverseOp> | null,
) {
  for (const q of answers) {
    if (q.relay_id !== null) continue;
    const current = w.require('questions', q.id) as StoredQuestion;
    if (current.relay_id !== null) continue; // Joined a relay made for an earlier answer here.
    const coordinator = coordinatorOf(w, q);
    if (!coordinator) continue;
    const open = openRelay(w, item.id);
    if (open) {
      if (open.coordinator === coordinator.name) {
        const joined = w.update('questions', q.id, { relay_id: open.id });
        // The quiet join position distinguishes an answer saved before a skipped
        // cutoff from the later moment it actually joined the old relay.
        w.event({
          type: 'question.relay_joined',
          summary: 'Answer joined an unattempted coordinator relay',
          item_id: item.id,
          project_key: item.project_key,
          data: { question_id: q.id, relay_id: open.id },
          inverse: undo?.has(q.id) ? [joined] : null,
        });
      }
      continue;
    }
    const relayId = newId('qrl', ms(w.now));
    w.insert('question_relays', {
      id: relayId,
      question_id: q.id,
      coordinator: coordinator.name,
      state: 'pending',
      attempt_count: 0,
      acknowledged_at: null,
    });
    const waiting = (
      w.db.sqlite
        .prepare(
          `SELECT * FROM questions WHERE item_id = ? AND answered_at IS NOT NULL
           AND withdrawn_at IS NULL AND read_by_agent_at IS NULL AND answer_ready_at IS NOT NULL
           AND relay_id IS NULL AND run_id IS NOT NULL ORDER BY created_at, id`,
        )
        .all(item.id) as StoredQuestion[]
    ).filter((x) => coordinatorOf(w, x)?.name === coordinator.name);
    for (const x of waiting) w.update('questions', x.id, { relay_id: relayId });
    // The installed relay reads exactly this summary, and only from the owner.
    w.event({
      type: 'question.relayed',
      summary: `Answer relay ${relayId} for asking run ${q.run_id} ready for named coordinator ${coordinator.name}`,
      item_id: item.id,
      project_key: item.project_key,
      data: {
        question_id: q.id,
        relay_id: relayId,
        coordinator: coordinator.name,
        run_id: q.run_id,
      },
      objects: [{ kind: 'question', id: q.id }],
      // Undoing the answer removes the relay in `answerIn`, unless other answers share it.
      inverse: undo?.has(q.id) ? [undo.get(q.id)!] : null,
    });
  }
}

/**
 * Undo took a changed answer back (DKT-668): the answer is as it was, with its
 * relay. A relay this change made that no answer is in any more goes, or is
 * withdrawn once it was tried.
 */
export function changeUndone(w: WriteContext, mutationId: string): void {
  const made = (
    w.db.sqlite
      .prepare(
        `SELECT json_extract(data, '$.relay_id') AS id FROM events
         WHERE mutation_id = ? AND type = 'question.relayed'`,
      )
      .all(mutationId) as { id: string | null }[]
  ).flatMap((e) => (e.id ? [e.id] : []));
  for (const relayId of made) {
    if (relayAnswers(w, relayId).length > 0) continue;
    const relayRow = w.get('question_relays', relayId) as RelayRow | undefined;
    if (relayRow?.attempt_count === 0) w.remove('question_relays', relayId);
    else if (relayRow) w.update('question_relays', relayId, { state: 'withdrawn' });
  }
}

/** Undo took the answer to `q` back: it leaves its relay, and the relay goes when nothing else is in it. */
function leaveRelay(w: WriteContext, q: StoredQuestion): void {
  const set = { answer_ready_at: null, relay_id: null };
  if (q.relay_id === null) {
    if (q.answer_ready_at !== null) w.update('questions', q.id, set);
    return;
  }
  const relayId = q.relay_id;
  const others = relayAnswers(w, relayId, q.id);
  w.update('questions', q.id, set);
  if (others.length > 0) return;
  const relayRow = w.get('question_relays', relayId) as RelayRow | undefined;
  if (relayRow && relayRow.attempt_count === 0) w.remove('question_relays', relayId);
  else if (relayRow) w.update('question_relays', relayId, { state: 'withdrawn' });
}

// ---- The run that waits ----

/** Whether a question holds its asker until the owner answers: it is needed now. */
function needed(r: Ctx, q: StoredQuestion): boolean {
  return stateOf(q, factsOf(r as ReadContext, q), r.now).state === 'needed';
}

/**
 * A question was asked: its run waits for the owner when it is needed now; one
 * that can wait doesn't hold it. Returns what undoing restores: nothing,
 * because an agent's question can't be undone.
 */
export function asked(w: WriteContext, _deps: ServiceDeps, q: StoredQuestion): InverseOp[] {
  const run = q.run_id ? (w.get('runs', q.run_id) as { state: string } | undefined) : undefined;
  if (q.run_id && run?.state === 'open' && needed(w, q))
    w.update('runs', q.run_id, { state: 'needs_input' });
  return [];
}

/**
 * An answer came in, changed or was undone: whether it goes now, the
 * coordinator's relay, and the run. The run stops
 * waiting for the owner when its last needed question is answered, before its
 * agent reads (FR-019), and waits again when that answer is undone.
 *
 * It is called after the answer's own event. What Undo restores goes with the
 * events written here; the relay, the time it was sent and the run's wait are
 * taken back here, when Undo calls it with the question without an answer, so
 * a relay that other answers share stays.
 */
export function answerIn(w: WriteContext, deps: ServiceDeps, q: StoredQuestion): InverseOp[] {
  if (q.answered_at === null) {
    leaveRelay(w, q);
    asked(w, deps, q);
    return [];
  }
  ownerDone(w, q);
  if (!sendsAtOnce(w, deps, q)) return [];
  // *Send answer* on the one question sends everything saved with it.
  const answers = unsent(w, topOf(w, q.item_id).id, q.id);
  send(w, deps, answers, { undoable: true, saved: q.id });
  return [];
}

/** The owner answered `q`: its run no longer waits for them once no needed question of it is open. */
function ownerDone(w: WriteContext, q: StoredQuestion): void {
  const run = q.run_id ? getRun(w.db, q.run_id) : undefined;
  if (run?.state === 'needs_input' && !waitsForOwner(w, run.id))
    w.update('runs', run.id, { state: 'open' });
}

/**
 * Whether a run still waits for the owner: only while a question it asked is
 * needed now. An unread answer is its agent's to read (FR-019).
 */
export function stillWaits(r: Ctx, runId: string): boolean {
  return waitsForOwner(r, runId);
}

/**
 * Whether a run that goes on (from a park, or when a park ends) still waits.
 */
export function resumesWaiting(r: Ctx, _deps: SwitchDeps, runId: string): boolean {
  return stillWaits(r, runId);
}

/** Whether a run has a question that is needed now and not answered: it waits for the owner. */
export function waitsForOwner(r: Ctx, runId: string): boolean {
  return (
    r.db.sqlite
      .prepare(
        'SELECT * FROM questions WHERE run_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL',
      )
      .all(runId) as StoredQuestion[]
  ).some((q) => needed(r, q));
}

/**
 * `q` was withdrawn or dismissed, and is stored so: its run goes on, unless it
 * still waits for something else, by the same rule as reading (`stillWaits`).
 * Returns what undoing restores.
 */
export function withdrawn(w: WriteContext, q: StoredQuestion): InverseOp[] {
  const run = q.run_id ? getRun(w.db, q.run_id) : undefined;
  if (run?.state !== 'needs_input' || stillWaits(w, run.id)) return [];
  return [w.update('runs', run.id, { state: 'open' })];
}

// ---- What an item wait ends on ----

/**
 * An item wait without a named question (`docket-wait --decision ITEM`): it
 * ends when every needed question of the item is answered and ready. `waits`
 * says whether there is anything of the owner's answers to wait for at all.
 */
export function itemAnswers(
  r: ReadContext,
  deps: SwitchDeps,
  itemId: string,
): { waits: boolean; ready: boolean } {
  const neededLeft = neededNow(r, itemId).length > 0;
  const unready = unreadAnswers(r, itemId).some((q) => !isReady(r, deps, q));
  return { waits: neededLeft || unready, ready: !neededLeft && !unready };
}

/** When a saved answer to `q` is ready, or null without one. */
export function readyAt(r: ReadContext, q: StoredQuestion): string | null {
  if (q.answered_at === null || q.withdrawn_at !== null) return null;
  return (
    q.answer_ready_at ??
    (alreadySent(r, q) ? q.answered_at : stateOf(q, factsOf(r, q), r.now).ready_at)
  );
}

// ---- The coordinator's side ----

/** The coordinator read its relay. It covers every answer that went with it. */
export function acknowledgeRelay(
  w: WriteContext,
  _deps: ServiceDeps,
  input: Parameters<MessagesService['acknowledgeRelay']>[1],
): ReturnType<MessagesService['acknowledgeRelay']> {
  if (w.actor.kind !== 'agent' || w.actor.label !== input.coordinator) {
    throw new ToolError('forbidden', 'Only the named coordinator can acknowledge this relay.');
  }
  const q = w.db.sqlite
    .prepare('SELECT item_id, relay_id FROM questions WHERE id = ?')
    .get(input.question_id) as { item_id: string; relay_id: string | null } | undefined;
  const relay = q?.relay_id
    ? (w.get('question_relays', q.relay_id) as RelayRow | undefined)
    : undefined;
  if (
    !q ||
    !relay ||
    relay.state === 'withdrawn' ||
    relay.state === 'discarded' ||
    relay.coordinator !== input.coordinator
  )
    throw new ToolError('not_found', 'No active relay for this coordinator.');
  const item = requireItem(w.db, q.item_id);
  // The relay went to the coordinator of the run its event names.
  const coordinator = coordinatorOf(
    w,
    w.db.sqlite.prepare('SELECT run_id FROM questions WHERE id = ?').get(relay.question_id) as {
      run_id: string | null;
    },
  );
  if (
    coordinator?.name !== input.coordinator ||
    coordinator.dispatch_id !== input.dispatch_id ||
    !w.actor.session_id ||
    coordinator.session_id !== w.actor.session_id
  ) {
    throw new ToolError('forbidden', 'This name is not a registered coordinator for the question.');
  }
  if (relay.acknowledged_at)
    return {
      question_id: input.question_id,
      coordinator: input.coordinator,
      acknowledged_at: relay.acknowledged_at,
    };
  if (relay.attempt_count === 0)
    throw new ToolError('conflict', 'No delivery attempt has been recorded for this relay.');
  w.update('question_relays', relay.id, { state: 'acknowledged', acknowledged_at: w.now });
  w.event({
    type: 'question.relay_acknowledged',
    summary: `${input.coordinator} acknowledged the answer relay`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      question_id: input.question_id,
      relay_id: relay.id,
      coordinator: input.coordinator,
    },
    objects: [{ kind: 'question', id: input.question_id }],
  });
  return {
    question_id: input.question_id,
    coordinator: input.coordinator,
    acknowledged_at: w.now,
  };
}

/** The installed relay tried to send one. After this, the next answer gets a new relay. */
export function recordRelayAttempt(
  w: WriteContext,
  _deps: ServiceDeps,
  input: Parameters<MessagesService['recordRelayAttempt']>[1],
): ReturnType<MessagesService['recordRelayAttempt']> {
  if (w.actor.kind !== 'agent' || w.actor.client !== 'docket-relay') {
    throw new ToolError('forbidden', 'Only the Docket relay client records delivery attempts.');
  }
  const relay = w.get('question_relays', input.relay_id) as RelayRow | undefined;
  if (!relay || relay.state === 'withdrawn' || relay.state === 'discarded')
    throw new ToolError('not_found', 'No active answer relay.');
  // The run its event names; its answers may have come from another run since.
  const q = w.db.sqlite
    .prepare('SELECT item_id, run_id FROM questions WHERE id = ?')
    .get(relay.question_id) as { item_id: string; run_id: string | null } | undefined;
  const orchestrator = q ? coordinatorOf(w, q) : null;
  if (
    !q ||
    relayAnswers(w, relay.id).length === 0 ||
    orchestrator?.name !== relay.coordinator ||
    orchestrator.dispatch_id !== input.dispatch_id
  ) {
    throw new ToolError('conflict', 'Relay target or answered question is no longer current.');
  }
  const seen = w.db.sqlite
    .prepare(
      "SELECT 1 FROM events WHERE type = 'question.relay_attempted' AND json_extract(data, '$.relay_id') = ? AND json_extract(data, '$.attempt_key') = ? LIMIT 1",
    )
    .get(relay.id, input.attempt_key);
  if (seen || relay.state === 'acknowledged') {
    return { relay_id: relay.id, attempt_count: relay.attempt_count, state: relay.state };
  }
  const next = relay.attempt_count + 1;
  w.update('question_relays', relay.id, { attempt_count: next });
  w.event({
    type: 'question.relay_attempted',
    summary: 'Attempted a bounded answer relay',
    item_id: q.item_id,
    project_key: requireItem(w.db, q.item_id).project_key,
    data: { relay_id: relay.id, attempt_key: input.attempt_key, attempt_count: next },
    objects: [{ kind: 'question', id: relay.question_id }],
  });
  return { relay_id: relay.id, attempt_count: next, state: relay.state };
}

/** The host's exact audited boundary closes zero-attempt relays whose events it discarded. */
export function recordRelayDiscard(
  w: WriteContext,
  _deps: ServiceDeps,
  input: Parameters<MessagesService['recordRelayDiscard']>[1],
): ReturnType<MessagesService['recordRelayDiscard']> {
  if (w.actor.kind !== 'agent' || w.actor.client !== 'docket-relay')
    throw new ToolError('forbidden', 'Only the Docket relay client records a discarded feed.');
  if (input.dispatch_id && !input.relay_id)
    throw new ToolError('validation', 'A dispatch needs a named relay.');

  // The event survives the ordinary idempotency cache and gives a restart one result.
  const previous = w.db.sqlite
    .prepare(
      "SELECT data FROM events WHERE type = 'question.relay_discarded' AND json_extract(data, '$.audit_id') = ? LIMIT 1",
    )
    .get(input.audit_id) as { data: string } | undefined;
  if (previous) {
    const saved = JSON.parse(previous.data) as ReturnType<MessagesService['recordRelayDiscard']> & {
      relay_id?: string;
      dispatch_id?: string;
    };
    if (
      saved.through_cursor !== input.through_cursor ||
      saved.anchor_at !== input.anchor_at ||
      saved.relay_id !== input.relay_id ||
      saved.dispatch_id !== input.dispatch_id
    )
      throw new ToolError(
        'validation',
        'This audit ID already names a different discard boundary.',
      );
    return {
      audit_id: saved.audit_id,
      through_cursor: saved.through_cursor,
      anchor_at: saved.anchor_at,
      discarded_count: saved.discarded_count,
      detached_count: saved.detached_count,
    };
  }

  const cutoff = Number(input.through_cursor);
  if (!Number.isSafeInteger(cutoff) || cutoff < 0)
    throw new ToolError('validation', 'The audited feed cursor must be a safe integer.');
  const anchor = cutoff
    ? (w.db.sqlite.prepare('SELECT at FROM events WHERE seq = ?').get(cutoff) as
        { at: string } | undefined)
    : null;
  if ((cutoff === 0 && input.anchor_at !== null) || (cutoff > 0 && anchor?.at !== input.anchor_at))
    throw new ToolError('conflict', 'The audited feed cursor and anchor no longer match Docket.');

  const candidates = w.db.sqlite
    .prepare(
      `SELECT qr.id, qr.question_id, qr.coordinator, e.seq AS source_seq
       FROM question_relays qr JOIN events e ON e.type = 'question.relayed'
         AND json_extract(e.data, '$.relay_id') = qr.id
       WHERE qr.state = 'pending' AND qr.attempt_count = 0 AND e.seq <= ?
         AND (? IS NULL OR qr.id = ?)
       ORDER BY e.seq, qr.id`,
    )
    .all(cutoff, input.relay_id ?? null, input.relay_id ?? null) as {
    id: string;
    question_id: string;
    coordinator: string;
    source_seq: number;
  }[];
  if (input.relay_id && candidates.length !== 1)
    throw new ToolError('conflict', 'The named zero-attempt relay is outside this boundary.');
  let detachedCount = 0;
  for (const relay of candidates) {
    if (input.dispatch_id) {
      const question = w.db.sqlite
        .prepare('SELECT run_id FROM questions WHERE id = ?')
        .get(relay.question_id) as { run_id: string | null } | undefined;
      const coordinator = question ? coordinatorOf(w, question) : null;
      if (coordinator?.name !== relay.coordinator || coordinator.dispatch_id !== input.dispatch_id)
        throw new ToolError('forbidden', 'The relay belongs to another dispatch.');
    }
    w.update('question_relays', relay.id, { state: 'discarded' });
    // A question answered after the original event may have joined the old ID.
    // Leave initial answers attached; the next owner sweep re-relays later joins.
    const joined = w.db.sqlite
      .prepare(
        `SELECT q.id FROM questions q WHERE q.relay_id = ?
           AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL
           AND q.read_by_agent_at IS NULL AND q.answer_ready_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM events a WHERE a.seq > ?
             AND json_extract(a.data, '$.question_id') = q.id
             AND (a.type = 'question.answered' OR
               (a.type = 'question.relay_joined'
                 AND json_extract(a.data, '$.relay_id') = ?)))`,
      )
      .all(relay.id, cutoff, relay.id) as { id: string }[];
    for (const q of joined) {
      w.update('questions', q.id, { relay_id: null });
      detachedCount += 1;
    }
  }
  const result = {
    audit_id: input.audit_id,
    through_cursor: input.through_cursor,
    anchor_at: input.anchor_at,
    discarded_count: candidates.length,
    detached_count: detachedCount,
  };
  w.event({
    type: 'question.relay_discarded',
    summary: 'Audited relay discard boundary recorded',
    data: { ...result, relay_id: input.relay_id, dispatch_id: input.dispatch_id },
  });
  return result;
}
