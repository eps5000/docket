/**
 * Opening the questions window (DKT-306). The shell shows it
 * (`QuestionWindowHost`), not the row or banner with the *Answer* button:
 * that row disappears as soon as its own question is answered, and the window
 * must stay open for the rest.
 */
import { useSyncExternalStore } from 'react';
import type { QuestionEntryItem, QuestionSet } from '@docket/shared';
import { apiClient } from '../../app/queryClient';
import { forgetClosed, textSoFar } from './drafts';

/** Waiting longer than this for the questions is worse than opening today's dialog. */
const READ_LIMIT_MS = 5000;

/**
 * The questions of the item's epic, also `openOn` when it is answered already.
 * Null when they can't be read: Docket can't be reached. What was typed for a question that is no longer open is cleared.
 */
export async function readQuestionSet(
  itemId: string,
  openOn?: string,
): Promise<QuestionSet | null> {
  const asOf = textSoFar();
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), READ_LIMIT_MS);
  try {
    const { set } = await apiClient['questions.set'](
      { params: { id: itemId }, query: openOn ? { open: openOn } : {} },
      { signal: limit.signal },
    );
    if (!set) return null;
    forgetClosed(set, asOf);
    return set;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

declare const read: unique symbol;
/**
 * Proof that an answered question was just read again (DKT-652). Only
 * `readAnswered` makes one, so an answered step can't open from what the
 * window had: the agent may have got the answer since, and the step must say
 * so before a change (DKT-668).
 */
export interface FreshAnswer {
  readonly [read]: true;
  readonly id: string;
  /** The version read, and its answer's time: a proof for an older one opens no newer one. */
  readonly version: number;
  readonly answered_at: string | null;
}
const proofs = new WeakSet<FreshAnswer>();

/**
 * The one way into an answered step, whatever opens it: the item's questions
 * read again with `id`, and the proof for it. Null when they can't be read.
 */
export async function readAnswered(
  itemId: string,
  id: string,
): Promise<{ set: QuestionSet; fresh: FreshAnswer } | null> {
  const set = await readQuestionSet(itemId, id);
  const question = set?.questions.find((q) => q.id === id);
  if (!set || !question) return null;
  const fresh = {
    id,
    version: question.version,
    answered_at: question.answer?.answered_at ?? null,
  } as FreshAnswer;
  proofs.add(fresh);
  return { set, fresh };
}

/** `question` may show as a step: it has no answer, or `fresh` is its proof. */
export const mayShow = (question: QuestionEntryItem, fresh: FreshAnswer | null): boolean =>
  !question.answer ||
  (!!fresh &&
    proofs.has(fresh) &&
    fresh.id === question.id &&
    fresh.version === question.version &&
    fresh.answered_at === question.answer.answered_at);

let saving: Promise<unknown> | null = null;
/** The window says that a save runs; it goes on when the window closes. */
export function saveRuns(save: Promise<unknown>): void {
  saving = save;
  void save.finally(() => {
    if (saving === save) saving = null;
  });
}
/**
 * For *Answer* after the window was closed during a save: what opens next shows
 * how that ended, so nothing is typed for a question that is being answered.
 * Null when no save runs. It doesn't wait longer than for the questions.
 */
export function afterSave(): Promise<unknown> | null {
  if (!saving) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, READ_LIMIT_MS);
  });
  return Promise.race([saving, limit]).finally(() => clearTimeout(timer));
}

/**
 * Whether this set needs the window. One question keeps today's dialog, except
 * a rule, which always has its own step (none can be asked before DKT-647).
 */
export const showsWindow = (set: QuestionSet): boolean =>
  set.can.several && (set.questions.length > 1 || set.questions[0]?.kind === 'rule');

interface OpenWindow {
  /** Another one for each window, so each starts fresh. */
  key: number;
  set: QuestionSet;
  /** Open on this question; without it, on the first that needs an answer. */
  openOn?: string;
  /** `openOn` is answered and was just read again (`readAnswered`). */
  fresh?: FreshAnswer;
}

let open: OpenWindow | null = null;
let windows = 0;
const listeners = new Set<() => void>();
const setOpen = (next: OpenWindow | null) => {
  open = next;
  for (const listener of listeners) listener();
};

/** Opens the window. One that is open stays as it is, with what is typed in it. */
export const openQuestionWindow = (
  set: QuestionSet,
  openOn?: string,
  fresh?: FreshAnswer,
): void => {
  if (!open) setOpen({ key: ++windows, set, openOn, fresh });
};
export const closeQuestionWindow = (): void => setOpen(null);

/**
 * *Change* on an answer of an item, or on a decision that came from an answer
 * (DKT-668): the window opens on that question, with or without the switch.
 * False when it couldn't: another window or dialog is open, the questions
 * can't be read, or the question is no longer in them.
 */
export async function openToChange(itemId: string, questionId: string): Promise<boolean> {
  const opening = startOpening(() => {});
  if (!opening) return false;
  try {
    const save = afterSave();
    if (save) await save;
    if (!opening.isCurrent()) return false;
    const got = await readAnswered(itemId, questionId);
    if (!opening.isCurrent() || !got) return false;
    openQuestionWindow(got.set, questionId, got.fresh);
    return true;
  } finally {
    opening.end();
  }
}

/** From pressing *Answer* until the window opens, or until today's dialog closes. */
export interface Opening {
  /** False once another button was pressed: what was read is thrown away. */
  isCurrent: () => boolean;
  /** Today's dialog shows. Nothing replaces it, so nothing typed in it is lost. */
  showed: () => void;
  end: () => void;
}

let opening: { cancel: () => void; shows: boolean } | null = null;

/**
 * One opening at a time, for every *Answer* button of the page: the last one
 * pressed wins, and `cancel` tells the one before it. Null while a window or a
 * dialog is open.
 */
export function startOpening(cancel: () => void): Opening | null {
  if (open || opening?.shows) return null;
  const before = opening;
  const mine = { cancel, shows: false };
  opening = mine;
  before?.cancel();
  return {
    isCurrent: () => opening === mine,
    showed: () => {
      mine.shows = true;
    },
    end: () => {
      if (opening === mine) opening = null;
    },
  };
}

export function useQuestionWindow(): OpenWindow | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
    () => null,
  );
}
