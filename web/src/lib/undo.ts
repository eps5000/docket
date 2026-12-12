/**
 * Toasts, Undo and conflict handling for owner mutations (tasks.md T060;
 * UI_SPEC §4 Toast, §7; BUILD_SPEC §5.11).
 *
 * - `toasts`: a tiny store the shell renders in its `ToastRegion`
 *   (`role=status`). Info toasts last 3.2 s; toasts with Undo last 6 s;
 *   error toasts stay until dismissed (the kit's Toast owns the timing).
 * - The app's API client reports every owner mutation's `mutation_id`
 *   (`onMutation` → `recordMutation`). `toastSuccess(message, mutation_id)`
 *   then offers *Undo* when that route is undoable, and *Undo* calls
 *   `POST /api/mutations/:id/undo` with the captured `mutation_id`.
 * - A `409` (`ConflictError`) on a mutation refetches the affected queries and
 *   toasts "Changed by codex just now. Showing the latest."; a `409` on an
 *   undo (too late, already undone, changed since) toasts the server's reason.
 *
 * Slices call `runOwnerMutation` (or `toastSuccess` and `handleMutationError`
 * directly) and never build their own toasts. Write-check warnings on a
 * result ("RCP-99 doesn't exist") are added to the success toast.
 */
import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import type { ToastData } from '../components/kit';
import { isConflict, queryKeys, type ApiClient, type MutationRecord, type QueryKey } from './api';

// ---- The toast store ----

type Listener = () => void;
let toastList: readonly ToastData[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l();
}

export const toasts = {
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot(): readonly ToastData[] {
    return toastList;
  },
  /** Show a toast; returns its id. Keep errors until dismissed and at most 3 other toasts. */
  show(message: string, opts: { onUndo?: () => void; tone?: 'error' } = {}): number {
    const id = nextId++;
    const toast: ToastData = { id, message, ...opts };
    const next = [...toastList, toast];
    const recentInfo = next.filter((t) => t.tone !== 'error').slice(-3);
    toastList = next.filter((t) => t.tone === 'error' || recentInfo.includes(t));
    emit();
    return id;
  },
  dismiss(id: number): void {
    const next = toastList.filter((t) => t.id !== id);
    if (next.length === toastList.length) return;
    toastList = next;
    emit();
  },
  /** Tests only. */
  reset(): void {
    toastList = [];
    emit();
  },
};

export function useToasts(): readonly ToastData[] {
  return useSyncExternalStore(toasts.subscribe, toasts.snapshot, toasts.snapshot);
}

/** An info toast (3.2 s). */
export function showToast(message: string, opts: { tone?: 'error' } = {}): number {
  return toasts.show(message, opts);
}

/** Show an error toast from the original error object so its API code is not lost. */
export function showErrorToast(
  error: unknown,
  fallback = 'Something went wrong. Try again.',
): number {
  const value =
    error && typeof error === 'object' ? (error as { message?: unknown; code?: unknown }) : null;
  const message =
    typeof error === 'string' && error.trim()
      ? error
      : typeof value?.message === 'string' && value.message.trim()
        ? value.message
        : fallback;
  const code = typeof value?.code === 'string' && value.code.trim() ? value.code : null;
  return toasts.show(code && !message.includes(code) ? `${message} (${code})` : message, {
    tone: 'error',
  });
}

// ---- Copy (UI_SPEC §7) ----

/** "Changed by codex just now. Showing the latest." */
export function conflictMessage(actor?: string | null): string {
  return `Changed by ${actor && actor.trim() ? actor : 'an agent'} just now. Showing the latest.`;
}

export const UNDONE_MESSAGE = 'Undone.';

// ---- Wiring ----

interface UndoDeps {
  client: Pick<ApiClient, 'mutations.undo'>;
  queryClient: Pick<QueryClient, 'invalidateQueries'>;
}

let deps: UndoDeps | null = null;
const recorded = new Map<string, MutationRecord>();

/** Called once by the app with its API client and query client. */
export function configureUndo(next: UndoDeps | null): void {
  deps = next;
  recorded.clear();
}

/** The API client's `onMutation` hook: remember each owner mutation for its Undo toast. */
export function recordMutation(m: MutationRecord): void {
  recorded.set(m.mutation_id, m);
  // Keep the map small: undo is only accepted for 60 s anyway.
  if (recorded.size > 50) recorded.delete(recorded.keys().next().value as string);
}

/**
 * Undo a mutation through `POST /api/mutations/:id/undo`, then refetch everything.
 * By default it resolves once every active query has refetched. With
 * `background: true` it invalidates them without waiting, so a caller that
 * refreshes its own query (the Roadmap) answers as soon as the undo succeeds.
 */
export async function undoMutation(
  mutationId: string,
  opts: { background?: boolean } = {},
): Promise<boolean> {
  if (!deps) throw new Error('configureUndo() has not been called');
  const { queryClient } = deps;
  const refetchAll = async () => {
    const done = queryClient.invalidateQueries({ queryKey: queryKeys.all });
    if (opts.background) void done.catch(() => {});
    else await done;
  };
  try {
    await deps.client['mutations.undo']({ params: { id: mutationId } });
    recorded.delete(mutationId);
    await refetchAll();
    toasts.show(UNDONE_MESSAGE);
    return true;
  } catch (err) {
    // 409: too late, already undone, or changed since. The server's message says which.
    if (isConflict(err)) {
      await refetchAll();
      showErrorToast(err);
      return false;
    }
    showErrorToast(err, 'Undo failed. Try again.');
    return false;
  }
}

/**
 * The success toast for an owner mutation: a past-tense summary, plus *Undo*
 * (6 s) when the route is undoable (UI_SPEC §7).
 */
export function toastSuccess(message: string, mutationId?: string): number {
  const m = mutationId ? recorded.get(mutationId) : undefined;
  if (m && m.undoable) {
    return toasts.show(message, { onUndo: () => void undoMutation(m.mutation_id) });
  }
  return toasts.show(message);
}

/**
 * The success message plus the write's warnings (MCP_SPEC §3.4), as the
 * compact text shows them: "Saved. ! RCP-99 doesn't exist".
 */
export function withWarnings(message: string, warnings?: readonly string[]): string {
  return warnings && warnings.length > 0
    ? `${message} ${warnings.map((w) => `! ${w}`).join(' ')}`
    : message;
}

/**
 * Handle a failed owner mutation. A `409` refetches `refetch` (default: every
 * query) and toasts the conflict message; returns true when it handled the
 * error. Other errors are left to the caller (inline callout or field error).
 */
export async function handleMutationError(
  err: unknown,
  opts: { actor?: string | null; refetch?: QueryKey[] } = {},
): Promise<boolean> {
  if (!isConflict(err)) return false;
  if (deps) {
    const keys = opts.refetch ?? [queryKeys.all];
    await Promise.all(keys.map((queryKey) => deps!.queryClient.invalidateQueries({ queryKey })));
  }
  showErrorToast({ message: conflictMessage(opts.actor), code: err.code });
  return true;
}

/**
 * Run an owner mutation with the standard toasts: success (with Undo when
 * undoable) or the conflict toast. Returns the result, or null when it
 * failed with a conflict. Other errors are rethrown.
 */
export async function runOwnerMutation<T extends { mutation_id: string; warnings?: string[] }>(
  fn: () => Promise<T>,
  opts: {
    success: string | ((result: T) => string);
    actor?: string | null;
    refetch?: QueryKey[];
    /** Roll back an optimistic update. */
    rollback?: () => void;
  },
): Promise<T | null> {
  try {
    const result = await fn();
    const message = typeof opts.success === 'function' ? opts.success(result) : opts.success;
    toastSuccess(withWarnings(message, result.warnings), result.mutation_id);
    return result;
  } catch (err) {
    opts.rollback?.();
    if (await handleMutationError(err, opts)) return null;
    throw err;
  }
}
