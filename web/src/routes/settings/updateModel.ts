/**
 * Updating Docket from its UI (DKT-100; UI_SPEC §6.7f): what the notice, the
 * Updates card, the confirm dialog and the progress view share. Everything
 * reads one query, `GET /api/updater`, refreshed by the `update.*` events and
 * polled every 2 s while a request waits or an attempt runs (stage reports
 * raise no event).
 */
import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import type {
  UpdateAttempt,
  UpdateOutcome,
  UpdateStage,
  UpdateStageReport,
  UpdateStageState,
  UpdaterStatusResponse,
} from '@docket/shared';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';

/** The poll while a request waits or an attempt runs (UI_SPEC §6.7f). */
export const UPDATE_POLL_MS = 2_000;
/** Presence and the release check are bookkeeping, with no event: a slow poll otherwise. */
export const UPDATE_IDLE_POLL_MS = 60_000;

/** The deploy stages in the order they run (BUILD_SPEC §5.50). */
const STAGE_ORDER: readonly UpdateStage[] = [
  'wait_quiet',
  'verify',
  'gates',
  'backup',
  'dev_copy',
  'pull',
  'swap',
  'readback',
  'rollback',
];

/** Each stage's name in the progress view. */
export const STAGE_TEXT: Record<UpdateStage, string> = {
  wait_quiet: 'Wait for quiet',
  verify: 'Check the release',
  gates: 'Check this computer',
  backup: 'Back up',
  dev_copy: 'Prove it on a copy',
  pull: 'Download the release',
  swap: 'Swap',
  readback: 'Check it’s healthy',
  rollback: 'Roll back',
};

export type StageView = UpdateStageState | 'waiting';

/** Each stage state in words (never colour or icon alone). */
export const STAGE_STATE_TEXT: Record<StageView, string> = {
  waiting: 'Waiting',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  skipped: 'Skipped',
  held: 'Held',
};

/** The outcome chips: text, with a tone. */
export const OUTCOME_CHIP: Record<UpdateOutcome, { kind: 'ok' | 'warn' | 'bad'; label: string }> = {
  updated: { kind: 'ok', label: 'Updated' },
  held: { kind: 'warn', label: 'Held' },
  rolled_back: { kind: 'bad', label: 'Rolled back' },
  rollback_failed: { kind: 'bad', label: 'Rollback failed' },
};

/** True while the attempt runs: no outcome yet and not stalled. */
export function attemptRunning(a: UpdateAttempt | null | undefined): a is UpdateAttempt {
  return !!a && a.outcome === null && !a.stalled;
}

/** A finished attempt that didn't update and the owner hasn't acknowledged (FR-026). */
export function attemptNeedsAck(a: UpdateAttempt | null | undefined): a is UpdateAttempt {
  return !!a && a.outcome !== null && a.outcome !== 'updated' && a.acknowledged_at === null;
}

/** Something is in flight: a request waits for the updater, or an attempt runs. */
export function updateBusy(d: UpdaterStatusResponse | undefined): boolean {
  return !!d && (d.request?.state === 'pending' || attemptRunning(d.attempt));
}

export interface StageRow {
  stage: UpdateStage;
  state: StageView;
  detail: string | null;
}

/**
 * One row per stage: the last report wins, keeping the last detail given.
 * While the attempt runs, the stages still to come show as Waiting; once it
 * has finished, only the stages that ran are listed. Waiting for quiet and
 * rolling back appear only when reported.
 */
export function stageRows(a: UpdateAttempt): StageRow[] {
  const last = new Map<UpdateStage, UpdateStageReport>();
  const detail = new Map<UpdateStage, string>();
  for (const s of a.stages) {
    last.set(s.stage, s);
    if (s.detail) detail.set(s.stage, s.detail);
  }
  const running = attemptRunning(a);
  return STAGE_ORDER.filter(
    (st) => last.has(st) || (running && st !== 'wait_quiet' && st !== 'rollback'),
  ).map((st) => ({
    stage: st,
    state: last.get(st)?.state ?? 'waiting',
    detail: detail.get(st) ?? null,
  }));
}

/** The stage a running attempt is on: the last report that's still running. */
export function currentStage(a: UpdateAttempt): UpdateStage | null {
  for (let i = a.stages.length - 1; i >= 0; i--) {
    const s = a.stages[i]!;
    if (s.state === 'running') {
      // A later report for the same stage that isn't running means it moved on.
      const later = a.stages.slice(i + 1).some((x) => x.stage === s.stage);
      return later ? null : s.stage;
    }
  }
  return null;
}

/** During the swap and the health check Docket restarts: never an error state (FR-025). */
export function isRestarting(a: UpdateAttempt | null | undefined, unreachable: boolean): boolean {
  if (!attemptRunning(a)) return false;
  const st = currentStage(a);
  if (st === 'swap' || st === 'readback') return true;
  // Reports stop reaching a Docket that's down: an unreachable Docket mid-attempt is a restart.
  return unreachable && a.stages.some((s) => s.stage === 'swap');
}

/** The stage the update failed at (not the rollback itself). */
export function failedStage(a: UpdateAttempt): UpdateStageReport | null {
  for (let i = a.stages.length - 1; i >= 0; i--) {
    const s = a.stages[i]!;
    if (s.stage !== 'rollback' && (s.state === 'failed' || s.state === 'held')) return s;
  }
  return null;
}

/** The query every Update surface reads; it polls quickly only while something is in flight. */
export function useUpdater(enabled = true) {
  return useQuery({
    queryKey: queryKeys.updater(),
    queryFn: () => apiClient['updater.get']({}),
    enabled,
    // While Docket restarts the GET fails: keep the last answer and keep polling.
    retry: false,
    refetchInterval: (q) => (updateBusy(q.state.data) ? UPDATE_POLL_MS : UPDATE_IDLE_POLL_MS),
    refetchIntervalInBackground: false,
  });
}

// ---- Which Update dialog is open (one at a time, for the whole shell) ----

export type UpdateDialogKind = 'confirm' | 'progress';

let open: UpdateDialogKind | null = null;
const listeners = new Set<() => void>();

/** Open the confirm dialog or the progress view from the notice or the card; null closes. */
export function setUpdateDialog(kind: UpdateDialogKind | null): void {
  open = kind;
  for (const l of listeners) l();
}

export function useUpdateDialog(): UpdateDialogKind | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open,
    () => null,
  );
}

/**
 * The progress view reopens after a reload while an attempt runs (FR-025),
 * unless the owner closed it for that attempt in this tab.
 */
const CLOSED_KEY = 'docket.update.progressClosed';

export function progressClosedFor(): string | null {
  try {
    return sessionStorage.getItem(CLOSED_KEY);
  } catch {
    return null;
  }
}

export function rememberProgressClosed(id: string | null): void {
  try {
    if (id) sessionStorage.setItem(CLOSED_KEY, id);
    else sessionStorage.removeItem(CLOSED_KEY);
  } catch {
    // Storage blocked: the view just reopens after a reload.
  }
}
