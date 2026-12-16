/**
 * What the questions window shows and where the owner is in it. Every read and
 * every save only updates the stored entries; what the step shows is worked
 * out from the entry the owner is on and its proof (DKT-652), never drawn by
 * the read that brought it.
 */
import { withChangeNote, type QuestionEntryItem, type QuestionSet } from '@docket/shared';
import { changeOf, newestReplacement, type QuestionChange } from './ChangedNotice';
import type { StepError } from './QuestionStep';
import { keptStepDraft } from './drafts';
import { mayShow, type FreshAnswer } from './openQuestions';
import { NONE, draftAfterChange, initialDraft, type StepDraft } from './stepDraft';
import { OTHER } from '../shared/QuestionFields';
import { PICK_DROPPED, changedOutcomes, unavailableOption } from './outcomesChanged';

/**
 * Shown on a question's step. `failed`: a save of it didn't go, with the
 * question as the owner saw it then, which a toast names if the window closes
 * before they see the notice. `answeredThen`: when the answer stored with it
 * was given (null: none), set as it is stored; a later answer ends the failure.
 */
export type StepNotice = StepError & { failed?: string; answeredThen?: string | null };

/** A read took an answer back, or changed the question, while the owner wrote in it (DKT-667). */
export const TAKEN_BACK_WHILE_WRITING: StepNotice = {
  title: 'Your answer was taken back while you were writing',
  text: 'What you wrote is still here. Check it, then save to answer again.',
};
export const ANSWERED_WHILE_WRITING: StepNotice = {
  title: 'This question was answered while you were writing',
  text: 'What you picked and wrote is still here. Save it to change the answer to this.',
};
/** The answer on screen was changed in another window (DKT-656): the step shows it as it is now. */
export const ANSWERED_ELSEWHERE: StepNotice = {
  title: 'This was answered in another window',
  text: 'This is the answer as it is now. Pick something else below to change it.',
};
export const ANSWERED_ELSEWHERE_WHILE_WRITING: StepNotice = {
  title: 'This was answered in another window',
  text: 'What you picked and wrote is still here. Save it to change the answer to this.',
};
export const CHANGED_WHILE_WRITING: StepNotice = {
  title: 'This question changed while you were writing',
  text: 'This is the question as it is now. What you wrote is still here.',
};

export interface WindowEntry {
  question: QuestionEntryItem;
  /**
   * Listed under "Can wait". It stays where it was when the owner opened the
   * window, unless the owner moves it: *Answer later* and its *Undo* (DKT-655).
   */
  wait: boolean;
  /** The read or save it was last updated from: a later one wins over an earlier one landing late. */
  seq: number;
  /** Why a save of it didn't go, or why a read left what was written: until seen on its step. */
  notice: StepNotice | null;
  /** What changed while the window was open (DKT-656): until the owner leaves its step. */
  change: QuestionChange | null;
  /** The questions this one took the place of, each time the agent asked again. */
  was?: readonly string[];
}

export interface WindowState {
  set: QuestionSet;
  /** The read or save `set` came from. */
  setSeq: number;
  /** Needed now first, then those that can wait. */
  entries: WindowEntry[];
  /** The question the owner is on; null on the last page. */
  current: string | null;
  /** Counts every step, so that each one moves the focus. */
  visit: number;
  skipped: ReadonlySet<string>;
  /** What the owner picked and wrote and didn't save, for each question (kept by `drafts.ts`). */
  drafts: Readonly<Record<string, StepDraft>>;
  /** The proof that the answered question on screen was read again (`readAnswered`). */
  fresh: FreshAnswer | null;
  /** The owner came to this step from the last page. */
  fromLast: boolean;
  /** The window opened on an answered question without that read: it reads it first. */
  wants: string | null;
}

export type WindowAction =
  /** To an answered question only with `fresh`, its proof; else nothing moves. */
  | { type: 'go'; to: string | null; fresh?: FreshAnswer }
  | { type: 'next' }
  | { type: 'skip' }
  | { type: 'draft'; id: string; draft: StepDraft }
  /**
   * What Docket has now, from the read or save numbered `seq`. `about`: the
   * questions it was read for, the only ones whose step on screen it updates.
   * `fresh`: the proof it brought; `notice`: why a save of one didn't go.
   * `typed`: the questions the owner wrote in or chose for since it began,
   * whose drafts it leaves as they are (DKT-667). `saved`: the questions it
   * saved an answer for, whose failed save is over. `own`: the questions
   * whose save this window has on its way, whose answer isn't news from
   * elsewhere (DKT-656).
   */
  | {
      type: 'set';
      set: QuestionSet;
      about: readonly string[];
      seq: number;
      typed?: readonly string[];
      saved?: readonly string[];
      own?: readonly string[];
      fresh?: FreshAnswer;
      notice?: { id: string; notice: StepNotice };
      /** The owner's own *Undo*: these go back to the group their state says (DKT-655). */
      regroup?: readonly string[];
    }
  /** The same, after the owner finished `about`: go on, unless they already did. */
  | { type: 'done'; set: QuestionSet; about: string; seq: number; typed?: readonly string[] }
  /** Why a save of `id` didn't go, or null as a new one starts. */
  | { type: 'notice'; id: string; notice: StepNotice | null };

const isOpen = (q: QuestionEntryItem) => !q.answer && !q.closed;

/** The next question without an answer, from `current` on and then from the top. */
function nextOf(state: WindowState): string | null {
  const at = state.entries.findIndex((e) => e.question.id === state.current);
  const wait = state.entries[at]?.wait ?? false;
  const turn = [...state.entries.slice(at + 1), ...state.entries.slice(0, Math.max(0, at))];
  return (
    turn.find(
      ({ question, wait: waits }) =>
        waits === wait &&
        isOpen(question) &&
        (question.state === 'needed' || (wait && question.state === 'waiting')) &&
        !state.skipped.has(question.id),
    )?.question.id ?? null
  );
}

const answeredAt = (q: QuestionEntryItem) => q.answer?.answered_at ?? null;

/** A failed save's notice is stored with the answer the question had then. */
const withNotice = (
  entries: WindowEntry[],
  id: string | null,
  notice: StepNotice | null,
): WindowEntry[] =>
  entries.map((entry) =>
    entry.question.id !== id
      ? entry
      : {
          ...entry,
          notice: notice?.failed ? { ...notice, answeredThen: answeredAt(entry.question) } : notice,
        },
  );

/** A save that went for these questions: an earlier failure of theirs is over. */
const savedNow = (entries: WindowEntry[], ids: readonly string[]): WindowEntry[] =>
  entries.map((entry) =>
    entry.notice?.failed && ids.includes(entry.question.id) ? { ...entry, notice: null } : entry,
  );

/**
 * The questions whose save failed and whose notice the owner hasn't seen, as
 * they saw them: a toast names them when the window closes. A question whose
 * answer was given after the failure is left out.
 */
export const unseenFailures = (state: WindowState): string[] =>
  state.entries.flatMap(({ question, notice }) =>
    notice?.failed &&
    question.id !== state.current &&
    answeredAt(question) === (notice.answeredThen ?? null)
      ? [notice.failed]
      : [],
  );

/**
 * DKT-655: the owner moved these questions themselves (*Answer later*, or its
 * *Undo*): each open one goes to the end of the group its state says. Nothing
 * else moves an entry between groups, so nothing moves under the owner.
 */
function regroup(state: WindowState, ids: readonly string[]): WindowState {
  let entries = state.entries;
  for (const id of ids) {
    const at = entries.findIndex((e) => e.question.id === id);
    const entry = entries[at];
    if (!entry || !isOpen(entry.question)) continue;
    const wait = entry.question.state === 'waiting';
    if (entry.wait === wait) continue;
    const rest = entries.filter((_, i) => i !== at);
    const firstWaiting = rest.findIndex((e) => e.wait);
    const to = wait || firstWaiting < 0 ? rest.length : firstWaiting;
    entries = [...rest.slice(0, to), { ...entry, wait }, ...rest.slice(to)];
  }
  return entries === state.entries ? state : { ...state, entries };
}

/** The owner leaves the step they are on: a notice they have seen there is done. */
const go = (
  state: WindowState,
  to: string | null,
  fresh: FreshAnswer | null = null,
): WindowState => {
  const question = state.entries.find((e) => e.question.id === to)?.question;
  if (question && !mayShow(question, fresh)) return state;
  const entries =
    state.current !== to ? withNotice(state.entries, state.current, null) : state.entries;
  return {
    ...state,
    // What changed is said on its step until the owner leaves it; that one joined, until they move.
    entries: entries.map((entry) =>
      entry.change &&
      (entry.change === 'joined' || (entry.question.id === state.current && state.current !== to))
        ? { ...entry, change: null }
        : entry,
    ),
    current: to,
    visit: state.visit + 1,
    fresh: question?.answer ? fresh : null,
    fromLast: to !== null && (state.current === null || (state.current === to && state.fromLast)),
    wants: null,
  };
};

/** What the owner picked is still an option of the question as it is now. */
const offers = (q: QuestionEntryItem, draft: StepDraft) =>
  !q.form ||
  draft.picked === null ||
  draft.picked === NONE ||
  draft.picked === OTHER ||
  q.form.options.some((o) => o.label === draft.picked);

/**
 * The entries as Docket has them in `set`, read or saved as `seq`. A read that
 * lands after a later one leaves what that one stored. Nothing moves under the
 * owner: known questions keep their place, new ones go to the end of their
 * group, and the question on screen only changes from a read for it, so an
 * answer always names the version the owner read. What the owner wrote in a
 * question since the read began stays as it is, and its step says why (DKT-667).
 *
 * DKT-656: what changed while the window was open is stored on its entry
 * (`changeOf`), so its step says it. A question the agent asked again takes the
 * place of the one it replaced, with the owner's note and without their choice;
 * a read that still has the old one never brings it back. `own`: answers this
 * window is saving, which aren't news from elsewhere.
 */
function merge(
  state: WindowState,
  set: QuestionSet,
  about: readonly string[],
  seq: number,
  typed: readonly string[] = [],
  own: readonly string[] = [],
): WindowState {
  const now = new Map(set.questions.map((q) => [q.id, q]));
  const drafts = { ...state.drafts };
  let current = state.current;
  let moved = false;
  const entries = state.entries.map((entry): WindowEntry => {
    const before = entry.question;
    const next = now.get(before.id);
    const successor = newestReplacement(before.id, set.questions);
    now.delete(before.id);
    // The question that replaced it belongs to this place, whenever it comes.
    if (successor) now.delete(successor.id);
    if (seq < entry.seq || (before.id === state.current && !about.includes(before.id)))
      return entry;
    const change = changeOf(before, next, successor);
    if (change === 'replaced' && successor) {
      const draft = drafts[before.id];
      delete drafts[before.id];
      // Its note is kept; its choice isn't, because the choices may be others now.
      if (isOpen(successor))
        drafts[successor.id] = draftAfterChange(successor, draft ?? initialDraft(successor));
      if (before.id === current) {
        current = successor.id;
        moved = true;
      }
      return { ...entry, question: successor, seq, change, was: [...(entry.was ?? []), before.id] };
    }
    if (!next) return entry;
    let notice = entry.notice;
    const written = !!drafts[before.id] && typed.includes(before.id);
    if (next.version !== before.version) {
      const draft = drafts[before.id];
      // An answer saved elsewhere can still be changed (DKT-668): it keeps what was written.
      const takes = isOpen(next) || (!!next.answer && next.can?.answer === true);
      // After *Undo* the owner goes on from the answer they took back.
      if (isOpen(next) && before.answer) {
        if (written) notice = TAKEN_BACK_WHILE_WRITING;
        else drafts[before.id] = initialDraft(before);
      } else if (
        written &&
        draft &&
        takes &&
        isOpen(before) &&
        next.answer &&
        offers(next, draft)
      ) {
        // Answered meanwhile, by *Take the recommendation* say: the owner's choice stays.
        notice = ANSWERED_WHILE_WRITING;
      } else if (written && draft && takes && before.answer && next.answer && offers(next, draft)) {
        // Its answer changed elsewhere while the owner wrote a change: their draft stays (DKT-656).
      } else if (takes && draft) drafts[before.id] = draftAfterChange(next, draft);
      else if (!takes) {
        if (written) notice = CHANGED_WHILE_WRITING;
        else delete drafts[before.id];
      }
    } else if (
      drafts[before.id] &&
      (before.id !== state.current || about.includes(before.id)) &&
      JSON.stringify(next.form) !== JSON.stringify(before.form)
    ) {
      // DKT-648: the same version reads differently when an outcome changed since. A pick
      // that can't be taken now is dropped, and its step says why; any other pick stays,
      // as what the owner picked wins (DKT-652). The words stay, after what changed.
      const draft = drafts[before.id]!;
      if (draft.picked === unavailableOption(next.form)) {
        notice = PICK_DROPPED;
        drafts[before.id] = draftAfterChange(next, draft);
      } else {
        drafts[before.id] = {
          ...draft,
          note: withChangeNote(changedOutcomes(next.form), draft.note),
        };
      }
    }
    // The answer on screen, changed in another window: shown as it is now, and said (DKT-656).
    if (
      before.id === state.current &&
      before.answer &&
      next.answer &&
      !next.closed &&
      next.version !== before.version &&
      !own.includes(before.id)
    )
      notice = written ? ANSWERED_ELSEWHERE_WHILE_WRITING : ANSWERED_ELSEWHERE;
    // Said once: by the notice of what was written, or here; never for the window's own answer.
    const said =
      change === 'withdrawn' ||
      (change === 'answered' && !own.includes(before.id) && notice === entry.notice);
    if (said && before.id === current) moved ||= change === 'withdrawn' || !written;
    return { ...entry, question: next, seq, notice, change: said ? change : entry.change };
  });
  // Asked again, its old question is gone for good, also from a read that lands late.
  const gone = new Set(
    entries.flatMap((e) => [
      ...(e.question.replaces ? [e.question.replaces] : []),
      ...(e.was ?? []),
    ]),
  );
  for (const question of now.values()) {
    if (gone.has(question.id) || question.closed) continue;
    const wait = question.state === 'waiting';
    // Asked while the window was open: said until the owner moves (FR-008).
    const entry: WindowEntry = {
      question,
      wait,
      seq,
      notice: null,
      change: seq > 0 ? 'joined' : null,
    };
    const firstWaiting = entries.findIndex((e) => e.wait);
    if (wait || firstWaiting < 0) entries.push(entry);
    else entries.splice(firstWaiting, 0, entry);
  }
  const skipped = new Set(
    [...state.skipped].filter((id) => entries.some((e) => e.question.id === id)),
  );
  return {
    ...state,
    ...(seq >= state.setSeq ? { set, setSeq: seq } : {}),
    entries,
    drafts,
    skipped,
    current,
    // On screen now: the step starts at the question as it is, so a key meant for the old one goes nowhere.
    ...(moved
      ? { visit: state.visit + 1, fresh: current === state.current ? state.fresh : null }
      : {}),
  };
}

/**
 * The step follows the stored entry of the question it is on. An answered one
 * shows with a proof of that version; when its answer is gone it shows the
 * question unanswered, or the owner goes back to the last page they came
 * from; an answer that changed without a proof sends them to the last page.
 */
function settle(before: WindowState, state: WindowState, fresh?: FreshAnswer): WindowState {
  const id = state.current;
  const was = before.entries.find((e) => e.question.id === id)?.question;
  const now = state.entries.find((e) => e.question.id === id)?.question;
  if (!id || !now || now === was) return state;
  const back = { ...state, current: null, fresh: null, fromLast: false, visit: state.visit + 1 };
  if (!now.answer) return was?.answer && state.fromLast ? back : { ...state, fresh: null };
  const proof = fresh?.id === id ? fresh : state.fresh;
  return mayShow(now, proof) ? { ...state, fresh: proof } : back;
}

export function windowReducer(state: WindowState, action: WindowAction): WindowState {
  switch (action.type) {
    case 'go':
      return go(state, action.to, action.fresh);
    case 'next':
      return go(state, nextOf(state));
    case 'skip': {
      const skipped = new Set(state.skipped);
      if (state.current) skipped.add(state.current);
      const next = { ...state, skipped };
      return go(next, nextOf(next));
    }
    case 'draft':
      return { ...state, drafts: { ...state.drafts, [action.id]: action.draft } };
    case 'set': {
      const merged = merge(state, action.set, action.about, action.seq, action.typed, [
        ...(action.own ?? []),
        ...(action.saved ?? []),
      ]);
      let next = settle(
        state,
        regroup(
          action.saved ? { ...merged, entries: savedNow(merged.entries, action.saved) } : merged,
          action.regroup ?? [],
        ),
        action.fresh,
      );
      const { notice } = action;
      if (notice) {
        // The notice says why the save didn't go, so the change isn't said twice.
        next = {
          ...next,
          entries: withNotice(next.entries, notice.id, notice.notice).map((entry) =>
            entry.question.id === notice.id ? { ...entry, change: null } : entry,
          ),
        };
        // On screen now: the step starts at its question again, as it is now.
        if (next.current === notice.id) next = { ...next, visit: next.visit + 1 };
      }
      return next;
    }
    case 'notice':
      return { ...state, entries: withNotice(state.entries, action.id, action.notice) };
    case 'done': {
      const drafts = { ...state.drafts };
      // Put off or being discussed, it is still open and keeps what was written.
      if (!action.set.questions.some((q) => q.id === action.about && isOpen(q)))
        delete drafts[action.about];
      const skipped = new Set(state.skipped);
      skipped.delete(action.about);
      const merged = merge(
        { ...state, drafts, skipped },
        action.set,
        [action.about],
        action.seq,
        action.typed,
        [action.about],
      );
      const next = { ...merged, entries: savedNow(merged.entries, [action.about]) };
      // Put off (DKT-655): it goes under *Can wait*, once the next one is found in its old group.
      // Finished where the owner still is: on to the next question.
      return state.current === action.about
        ? go(regroup(next, [action.about]), nextOf(next))
        : settle(state, regroup(next, [action.about]));
    }
  }
}

/**
 * Opens on `openOn`, else on the first question that needs an answer, with what
 * the owner picked and wrote before and didn't save.
 */
export function openWindow({
  set,
  openOn,
  fresh,
}: {
  set: QuestionSet;
  openOn?: string;
  fresh?: FreshAnswer;
}): WindowState {
  const entries = set.questions.map((question) => ({
    question,
    wait: question.state === 'waiting',
    seq: 0,
    notice: null,
    change: null,
  }));
  const drafts: Record<string, StepDraft> = {};
  for (const question of set.questions) {
    const kept = keptStepDraft(question);
    if (kept) drafts[question.id] = kept;
  }
  const first =
    entries.find((e) => e.question.id === openOn) ??
    entries.find((e) => e.question.state === 'needed') ??
    entries.find((e) => isOpen(e.question)) ??
    entries[0];
  // An answered question opens only once it is read again: until then, the last page.
  const shows = !first || mayShow(first.question, fresh ?? null);
  return {
    set,
    setSeq: 0,
    entries: [...entries.filter((e) => !e.wait), ...entries.filter((e) => e.wait)],
    current: shows ? (first?.question.id ?? null) : null,
    visit: 0,
    skipped: new Set(),
    drafts,
    fresh: (shows && first?.question.answer && fresh) || null,
    fromLast: false,
    wants: shows ? null : first.question.id,
  };
}

/** The questions that still need an answer, or could have one. */
export const openEntries = (state: WindowState): WindowEntry[] =>
  state.entries.filter((e) => isOpen(e.question));
