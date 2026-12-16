/**
 * What the questions window shows and where the owner is in it. Every read and
 * every save only updates the stored entries; what the step shows is worked
 * out from the entry the owner is on and its proof (DKT-652), never drawn by
 * the read that brought it.
 */
import { withChangeNote, type QuestionEntryItem, type QuestionSet } from '@docket/shared';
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
export const CHANGED_WHILE_WRITING: StepNotice = {
  title: 'This question changed while you were writing',
  text: 'This is the question as it is now. What you wrote is still here.',
};

export interface WindowEntry {
  question: QuestionEntryItem;
  /** Listed under "Can wait". It stays where it was when the owner opened the window. */
  wait: boolean;
  /** The read or save it was last updated from: a later one wins over an earlier one landing late. */
  seq: number;
  /** Why a save of it didn't go, or why a read left what was written: until seen on its step. */
  notice: StepNotice | null;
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
   * saved an answer for, whose failed save is over.
   */
  | {
      type: 'set';
      set: QuestionSet;
      about: readonly string[];
      seq: number;
      typed?: readonly string[];
      saved?: readonly string[];
      fresh?: FreshAnswer;
      notice?: { id: string; notice: StepNotice };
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

/** The owner leaves the step they are on: a notice they have seen there is done. */
const go = (
  state: WindowState,
  to: string | null,
  fresh: FreshAnswer | null = null,
): WindowState => {
  const question = state.entries.find((e) => e.question.id === to)?.question;
  if (question && !mayShow(question, fresh)) return state;
  return {
    ...state,
    entries: state.current !== to ? withNotice(state.entries, state.current, null) : state.entries,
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
 */
function merge(
  state: WindowState,
  set: QuestionSet,
  about: readonly string[],
  seq: number,
  typed: readonly string[] = [],
): WindowState {
  const now = new Map(set.questions.map((q) => [q.id, q]));
  const drafts = { ...state.drafts };
  const entries = state.entries.map((entry) => {
    const before = entry.question;
    const next = now.get(before.id);
    now.delete(before.id);
    if (!next || seq < entry.seq) return entry;
    let notice = entry.notice;
    if (next.version !== before.version) {
      if (before.id === state.current && !about.includes(before.id)) return entry;
      const draft = drafts[before.id];
      // Picking an option counts as writing (`drafts.ts` stores both).
      const written = !!draft && typed.includes(before.id);
      // An answer saved elsewhere can still be changed (DKT-668): it keeps what was written.
      const takes = isOpen(next) || (!!next.answer && next.can?.answer === true);
      // After *Undo* the owner goes on from the answer they took back.
      if (isOpen(next) && before.answer) {
        if (written) notice = TAKEN_BACK_WHILE_WRITING;
        else drafts[before.id] = initialDraft(before);
      } else if (written && takes && isOpen(before) && next.answer && offers(next, draft)) {
        // Answered meanwhile, by *Take the recommendation* say: the owner's choice stays.
        notice = ANSWERED_WHILE_WRITING;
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
    return { ...entry, question: next, seq, notice };
  });
  for (const question of now.values()) {
    const wait = question.state === 'waiting';
    const entry = { question, wait, seq, notice: null };
    const firstWaiting = entries.findIndex((e) => e.wait);
    if (wait || firstWaiting < 0) entries.push(entry);
    else entries.splice(firstWaiting, 0, entry);
  }
  return {
    ...state,
    ...(seq >= state.setSeq ? { set, setSeq: seq } : {}),
    entries,
    drafts,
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
      const merged = merge(state, action.set, action.about, action.seq, action.typed);
      let next = settle(
        state,
        action.saved ? { ...merged, entries: savedNow(merged.entries, action.saved) } : merged,
        action.fresh,
      );
      const { notice } = action;
      if (notice) {
        next = { ...next, entries: withNotice(next.entries, notice.id, notice.notice) };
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
      );
      const next = { ...merged, entries: savedNow(merged.entries, [action.about]) };
      // Finished where the owner still is: on to the next question.
      return state.current === action.about ? go(next, nextOf(next)) : settle(state, next);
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
