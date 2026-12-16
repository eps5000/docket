/**
 * Following what Docket has while questions are open (DKT-656, FR-014). Every
 * question event of Docket's live stream refreshes Needs you (`keysForChange`),
 * and this query sits under it, so each one calls `onChange` once; so does
 * coming back online. What to read and what to do with it is the caller's:
 * the window turns it into a read that only updates its stored entries
 * (`windowState.ts`), and the answer dialog into a read of its question. Never
 * a second way to draw or move a step.
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef } from 'react';
import { queryKeys } from '../../lib/api';

/** One per open window or dialog, so each gets its own call. */
const questionSetKey = (itemId: string, mine: string) =>
  [...queryKeys.family('needsYou'), 'question-set', itemId, mine] as const;

export function useQuestionSet(itemId: string, onChange: () => void, enabled = true): void {
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  const calls = useRef(0);
  const mine = useId();
  useQuery({
    queryKey: questionSetKey(itemId, mine),
    queryFn: () => {
      latest.current();
      return ++calls.current;
    },
    enabled,
    // What opened has just been read: only a change reads again.
    initialData: 0,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: 'always',
    retry: false,
  });
}
