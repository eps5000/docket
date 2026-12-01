/**
 * DKT-134 (BUILD_SPEC §5.51): a run's current activity. One pure reading over
 * what Docket stores, kept apart from liveness: a declaration (a worker's
 * heartbeat `phase`, or a coordinator's `update_run_status`) says what the
 * run is doing and when it will next check in; only a fresh observation (a
 * same-session MCP signal or a matched Orca presence) shows it live. A claim,
 * a report from another session, a coordinator's words and a pending CI run
 * never do. Missing or conflicting evidence reads as `unknown`.
 *
 * Work, Map, item detail and agent reads all take this one reading (FR-010);
 * BUILD_SPEC §5.40's `wait.kind` (dependency waits) is separate and unchanged.
 */
import {
  ACTIVITY_WAIT_PHASES,
  type ActivityDeclaration,
  type CurrentActivity,
} from '@docket/shared';
import type { RunRow, RunWindows } from './model.js';

/** One piece of observed evidence about the agent behind a run. */
export interface ActivityObservation {
  source: 'session' | 'orca';
  /** `idle`: the coordinator reported its Orca dispatch failed or exited. */
  state: 'active' | 'idle';
  at: string;
}

const t = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);

/** The stored declaration, if it parses. */
export function storedDeclaration(
  run: Pick<RunRow, 'activity_assertion'>,
): ActivityDeclaration | null {
  if (!run.activity_assertion) return null;
  try {
    const value = JSON.parse(run.activity_assertion) as ActivityDeclaration;
    return value && typeof value.phase === 'string' && typeof value.at === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** What Docket has observed about the run's agent, newest evidence of each kind. */
export function observationsOf(
  run: Pick<
    RunRow,
    'last_signal_at' | 'last_signal_kind' | 'orca_presence_at' | 'dispatch_observation'
  >,
): ActivityObservation[] {
  const out: ActivityObservation[] = [];
  if (run.last_signal_kind === 'session')
    out.push({ source: 'session', state: 'active', at: run.last_signal_at });
  if (run.orca_presence_at) out.push({ source: 'orca', state: 'active', at: run.orca_presence_at });
  try {
    const dispatch = run.dispatch_observation
      ? (JSON.parse(run.dispatch_observation) as { state?: string; at?: string })
      : null;
    // A verified failed or exited dispatch is evidence the agent stopped. A
    // `live` dispatch proves the process, not activity; supervisor states prove nothing.
    if (dispatch?.at && (dispatch.state === 'failed' || dispatch.state === 'exited'))
      out.push({ source: 'orca', state: 'idle', at: dispatch.at });
  } catch {
    // Unreadable evidence is no evidence.
  }
  return out;
}

/**
 * A declaration holds until its check-in time, or without one for
 * `STALE_AFTER` (the window a report stays recent, §5.4).
 */
function declarationHolds(d: ActivityDeclaration, windows: RunWindows, nowMs: number): boolean {
  const at = t(d.at);
  if (!Number.isFinite(at) || at > nowMs) return false;
  return d.due_at ? nowMs <= t(d.due_at) : nowMs - at <= windows.staleAfterMs;
}

export function currentActivityOf(
  run: Pick<
    RunRow,
    | 'state'
    | 'last_signal_at'
    | 'last_signal_kind'
    | 'orca_presence_at'
    | 'dispatch_observation'
    | 'activity_assertion'
  >,
  windows: RunWindows,
  now: string,
): CurrentActivity {
  const nowMs = t(now);
  const declared = storedDeclaration(run);
  const base: CurrentActivity = {
    state: 'unknown',
    phase: null,
    source: null,
    at: null,
    due_at: null,
    next_actor: null,
    conflict: false,
    declared,
  };
  // A deliberate stop or an open question: the wait card says who moves it.
  if (run.state === 'parked' || run.state === 'needs_input') return { ...base, state: 'on_hold' };

  // Observations from the future (a clock error) never count.
  const seen = observationsOf(run).filter((o) => {
    const at = t(o.at);
    return Number.isFinite(at) && at <= nowMs;
  });
  const newest = (list: ActivityObservation[], state: ActivityObservation['state']) =>
    list.filter((o) => o.state === state).sort((a, b) => t(b.at) - t(a.at))[0];
  const active = newest(
    seen.filter((o) => nowMs - t(o.at) <= windows.liveWindowMs),
    'active',
  );
  // A verified failed or exited dispatch counts at any age: it says the agent stopped.
  const stopped = newest(seen, 'idle');
  if (active && stopped && t(stopped.at) >= t(active.at)) return { ...base, conflict: true };
  // Stopped after it declared: the declaration no longer describes anyone working or waiting.
  if (!active && stopped && declared && t(stopped.at) >= t(declared.at)) {
    return { ...base, conflict: true };
  }

  const holds = declared !== null && declarationHolds(declared, windows, nowMs);
  if (active) {
    return {
      ...base,
      state: 'live',
      phase: holds ? declared.phase : null,
      source: active.source,
      at: active.at,
      due_at: holds ? declared.due_at : null,
      next_actor: holds ? declared.next_actor : null,
    };
  }
  if (!declared?.due_at) return base;

  const due = t(declared.due_at);
  if (holds) {
    // A declared wait is named through its quiet interval; quiet work is not.
    const wait = (ACTIVITY_WAIT_PHASES as readonly string[]).includes(declared.phase);
    return {
      ...base,
      state: wait ? 'expected_wait' : 'unknown',
      phase: wait ? declared.phase : null,
      source: declared.source,
      at: declared.at,
      due_at: declared.due_at,
      next_actor: declared.next_actor,
    };
  }
  // Past the check-in: the run's own signal or Orca presence since then resolves it.
  const lastSeen = Math.max(t(run.last_signal_at) || 0, t(run.orca_presence_at) || 0);
  if (Number.isFinite(due) && t(declared.at) <= nowMs && lastSeen <= due) {
    return {
      ...base,
      state: 'overdue',
      phase: declared.phase,
      source: declared.source,
      at: declared.at,
      due_at: declared.due_at,
      next_actor: declared.next_actor,
    };
  }
  return base;
}
