/**
 * Opening the questions window (DKT-306). The shell shows it
 * (`QuestionWindowHost`), not the row or banner with the *Answer* button:
 * that row disappears as soon as its own question is answered, and the window
 * must stay open for the rest.
 */
import { useSyncExternalStore } from 'react';
import type { QuestionSet } from '@docket/shared';
import { apiClient } from '../../app/queryClient';

/** Waiting longer than this for the questions is worse than opening today's dialog. */
const READ_LIMIT_MS = 5000;

/**
 * The questions of the item's epic, also `openOn` when it is answered already.
 * Null when they can't be read: several questions are switched off, or Docket
 * can't be reached.
 */
export async function readQuestionSet(
  itemId: string,
  openOn?: string,
): Promise<QuestionSet | null> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), READ_LIMIT_MS);
  try {
    const { set } = await apiClient['questions.set'](
      { params: { id: itemId }, query: openOn ? { open: openOn } : {} },
      { signal: limit.signal },
    );
    return set ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether this set needs the window. One question keeps today's dialog, except
 * a rule, which always has its own step (none can be asked before DKT-647).
 */
export const showsWindow = (set: QuestionSet): boolean =>
  set.can.several && (set.questions.length > 1 || set.questions[0]?.kind === 'rule');

interface OpenWindow {
  set: QuestionSet;
  /** Open on this question; without it, on the first that needs an answer. */
  openOn?: string;
}

let open: OpenWindow | null = null;
const listeners = new Set<() => void>();
const setOpen = (next: OpenWindow | null) => {
  open = next;
  for (const listener of listeners) listener();
};

export const openQuestionWindow = (set: QuestionSet, openOn?: string): void =>
  setOpen({ set, openOn });
export const closeQuestionWindow = (): void => setOpen(null);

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
