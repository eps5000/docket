/** What the questions window shows and where the owner is in it. */
import type { QuestionEntryItem, QuestionSet } from '@docket/shared';
import { keptStepDraft } from './drafts';
import { mayShow, type FreshAnswer } from './openQuestions';
import { draftAfterChange, initialDraft, type StepDraft } from './stepDraft';

export interface WindowEntry {
  question: QuestionEntryItem;
  /** Listed under "Can wait". It stays where it was when the owner opened the window. */
  wait: boolean;
}

export interface WindowState {
  set: QuestionSet;
  /** Needed now first, then those that can wait. */
  entries: WindowEntry[];
  /** The question the owner is on; null on the last page. */
  current: string | null;
  /** Counts every step, so that each one moves the focus. */
  visit: number;
  skipped: ReadonlySet<string>;
  /** What the owner picked and wrote and didn't save, for each question (kept by `drafts.ts`). */
  drafts: Readonly<Record<string, StepDraft>>;
  /** The proof that the answered question on screen was just read again (DKT-652). */
  fresh: FreshAnswer | null;
  /** The window opened on an answered question without that read: it reads it first. */
  wants: string | null;
}

export type WindowAction =
  /** To an answered question only with `fresh`, its proof (`readAnswered`); else nothing moves. */
  | { type: 'go'; to: string | null; fresh?: FreshAnswer }
  | { type: 'next' }
  | { type: 'skip' }
  | { type: 'draft'; id: string; draft: StepDraft }
  /** The questions as Docket has them now; `about` is the one it was read for. */
  | { type: 'set'; set: QuestionSet; about: string }
  /** The same, after the owner finished `about`: go on, unless they already did. */
  | { type: 'done'; set: QuestionSet; about: string };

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

const go = (
  state: WindowState,
  to: string | null,
  fresh: FreshAnswer | null = null,
): WindowState => {
  const question = state.entries.find((e) => e.question.id === to)?.question;
  if (question && !mayShow(question, fresh)) return state;
  return { ...state, current: to, visit: state.visit + 1, fresh, wants: null };
};

/**
 * Nothing moves under the owner: known questions keep their place, new ones go
 * to the end of their group. The question on screen only changes when the set
 * was read for it, so an answer always names the version the owner read.
 */
function merge(state: WindowState, set: QuestionSet, about: string): WindowState {
  const now = new Map(set.questions.map((q) => [q.id, q]));
  const drafts = { ...state.drafts };
  const entries = state.entries.map((entry) => {
    const before = entry.question;
    const next = now.get(before.id);
    now.delete(before.id);
    if (!next) return entry;
    if (next.version !== before.version) {
      if (before.id === state.current && before.id !== about) return entry;
      const draft = drafts[before.id];
      // An answer saved elsewhere can still be changed (DKT-668): it keeps what was written.
      const takes = isOpen(next) || (!!next.answer && next.can?.answer === true);
      // After *Undo* the owner goes on from the answer they took back.
      if (isOpen(next) && before.answer) drafts[before.id] = initialDraft(before);
      else if (takes && draft) drafts[before.id] = draftAfterChange(next, draft);
      else if (!takes) delete drafts[before.id];
    }
    return { ...entry, question: next };
  });
  for (const question of now.values()) {
    const wait = question.state === 'waiting';
    const firstWaiting = entries.findIndex((e) => e.wait);
    if (wait || firstWaiting < 0) entries.push({ question, wait });
    else entries.splice(firstWaiting, 0, { question, wait });
  }
  return { ...state, set, entries, drafts };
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
    case 'set':
      return merge(state, action.set, action.about);
    case 'done': {
      const drafts = { ...state.drafts };
      // Put off or being discussed, it is still open and keeps what was written.
      if (!action.set.questions.some((q) => q.id === action.about && isOpen(q)))
        delete drafts[action.about];
      const skipped = new Set(state.skipped);
      skipped.delete(action.about);
      const next = merge({ ...state, drafts, skipped }, action.set, action.about);
      return state.current === action.about ? go(next, nextOf(next)) : next;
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
    entries: [...entries.filter((e) => !e.wait), ...entries.filter((e) => e.wait)],
    current: shows ? (first?.question.id ?? null) : null,
    visit: 0,
    skipped: new Set(),
    drafts,
    fresh: (shows && fresh) || null,
    wants: shows ? null : first.question.id,
  };
}

/** The questions that still need an answer, or could have one. */
export const openEntries = (state: WindowState): WindowEntry[] =>
  state.entries.filter((e) => isOpen(e.question));
