/**
 * The live stream (contracts/events.md; UI_SPEC §7 "Data from agents
 * arrives"): one `EventSource` on `/api/stream`. Each `event: change`
 * invalidates exactly the query keys `keysForChange` (lib/api.ts) names;
 * there is no second invalidation map here. Lists refetch in place.
 *
 * The connection status is exposed for the reconnecting and unreachable
 * banners, which T086 (lib/live.ts) builds on top.
 */
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { keysForChange, queryKeys, type StreamChange } from '../lib/api';

export type StreamStatus = 'idle' | 'connecting' | 'open' | 'error';

const GROUP_MS = 800;
const pending = new Map<Pick<QueryClient, 'invalidateQueries'>, number>();
/**
 * DKT-452: busy workers send many changes a minute, and the Workers list is one large read. Their
 * changes share one read, and a hidden tab reads once when it is seen again.
 */
function invalidateWorkers(client: Pick<QueryClient, 'invalidateQueries'>) {
  if (pending.has(client)) return;
  const read = () => {
    if (document.hidden) return document.addEventListener('visibilitychange', read, { once: true });
    pending.delete(client);
    void client.invalidateQueries({ queryKey: queryKeys.workers() });
  };
  pending.set(client, window.setTimeout(read, GROUP_MS));
}

/** Apply one stream message: invalidate its keys. Returns the keys, for tests. */
export function applyChange(queryClient: Pick<QueryClient, 'invalidateQueries'>, data: string) {
  let change: StreamChange;
  try {
    change = JSON.parse(data) as StreamChange;
  } catch {
    return [];
  }
  if (!change || typeof change.type !== 'string' || !Array.isArray(change.objects)) return [];
  const keys = keysForChange(change);
  const workers = JSON.stringify(queryKeys.workers());
  for (const queryKey of keys)
    if (JSON.stringify(queryKey) === workers) invalidateWorkers(queryClient);
    else void queryClient.invalidateQueries({ queryKey });
  return keys;
}

export interface StreamHandlers {
  /** Every change message, after invalidation (T085 notifications listen here). */
  onChange?: (change: StreamChange) => void;
}

/**
 * EventSource has no first-message cursor: without Last-Event-ID the server starts
 * at its current end. Revalidate an early Work response once after its first
 * layout, using fetchWork's ETag (usually a 304), to close that gap.
 */
export function syncEarlyWorkOnOpen(queryClient: QueryClient): void {
  if (!window.__docketEarlyWorkNeedsSync || location.pathname !== '/work') return;
  delete window.__docketEarlyWorkNeedsSync;
  const cache = queryClient.getQueryCache();
  let unsubscribe = () => {};
  const stop = () => {
    unsubscribe();
    window.clearTimeout(deadline);
  };
  const check = () => {
    if (location.pathname !== '/work') return stop();
    const active = cache
      .findAll({ queryKey: queryKeys.work() })
      .filter((query) => query.getObserversCount() > 0);
    if (!active.length || active.some((query) => query.state.fetchStatus === 'fetching')) return;
    stop();
    if (!active.some((query) => query.state.status === 'success')) return;
    // The query is settled, then two frames let React paint the first result.
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        if (location.pathname === '/work')
          void queryClient.invalidateQueries({ queryKey: queryKeys.work(), refetchType: 'active' });
      }),
    );
  };
  unsubscribe = cache.subscribe(check);
  const deadline = window.setTimeout(stop, 10_000);
  check();
}

/**
 * Keep one stream open while `enabled` (the owner session is unlocked).
 * `EventSource` reconnects on its own and resumes with `Last-Event-ID`.
 */
export function useLiveStream(
  queryClient: QueryClient,
  enabled: boolean,
  handlers: StreamHandlers = {},
): StreamStatus {
  const [status, setStatus] = useState<StreamStatus>('idle');
  const { onChange } = handlers;
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const source = new EventSource('/api/stream');
    const onOpen = () => {
      setStatus('open');
      syncEarlyWorkOnOpen(queryClient);
    };
    const onError = () => setStatus('error');
    const onMessage = (e: MessageEvent<string>) => {
      applyChange(queryClient, e.data);
      if (onChange) {
        try {
          onChange(JSON.parse(e.data) as StreamChange);
        } catch {
          // ignore malformed messages
        }
      }
    };
    source.addEventListener('open', onOpen);
    source.addEventListener('error', onError);
    source.addEventListener('change', onMessage as EventListener);
    return () => {
      source.removeEventListener('open', onOpen);
      source.removeEventListener('error', onError);
      source.removeEventListener('change', onMessage as EventListener);
      source.close();
      setStatus('idle');
    };
  }, [queryClient, enabled, onChange]);
  return status;
}
