import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { queryKeys } from '../../lib/api';

/** One refresh at the runner's 150-second lease edge; heartbeats invalidate sooner. */
export function useRunnerExpiry(chatId: string, lastSeenAt?: string) {
  const client = useQueryClient();
  useEffect(() => {
    if (!lastSeenAt) return;
    const delay = Date.parse(lastSeenAt) + 150_000 - Date.now() + 100;
    if (!Number.isFinite(delay) || delay <= 0) return;
    const timer = setTimeout(() => {
      void client.invalidateQueries({ queryKey: queryKeys.chatStatus(chatId) });
    }, delay);
    return () => clearTimeout(timer);
  }, [chatId, client, lastSeenAt]);
}
