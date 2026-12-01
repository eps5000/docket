/** A run's explicit activity and separately observed presence. */
export type ActivityPhase =
  'implementing' | 'testing' | 'reviewing' | 'investigating' | 'coordinating' | 'waiting';
export type ActivityOperation = 'ci' | 'tests' | 'review' | 'other';
export type ActivityNextActor = 'worker' | 'coordinator' | 'producer' | 'owner' | 'external';

export interface ActivityAssertion {
  phase: ActivityPhase;
  operation?: ActivityOperation;
  source: 'worker' | 'coordinator';
  actor: string;
  at: string;
  next_actor: ActivityNextActor;
  due_at?: string;
}

export interface ActivityObservation {
  source: 'mcp_session' | 'orca';
  state: 'active' | 'idle';
  at: string;
}

export interface ActivityFacts {
  run_state: 'open' | 'needs_input' | 'parked' | 'finished' | 'failed' | 'interrupted';
  assertion: ActivityAssertion | null;
  observations: ActivityObservation[];
}

export interface CurrentActivity {
  state: 'live' | 'expected_wait' | 'overdue' | 'on_hold' | 'failed' | 'finished' | 'unknown';
  phase: ActivityPhase | null;
  operation: ActivityOperation | null;
  source: ActivityAssertion['source'] | ActivityObservation['source'] | null;
  actor: string | null;
  observed_at: string | null;
  due_at: string | null;
  next_actor: ActivityNextActor | null;
  conflict: boolean;
  last_assertion: ActivityAssertion | null;
}

export function currentActivityOf(
  facts: ActivityFacts,
  windows: { liveWindowMs: number; assertionWindowMs?: number },
  now: string,
): CurrentActivity {
  const nowMs = Date.parse(now);
  const assertion = facts.assertion;
  const base: CurrentActivity = {
    state: 'unknown',
    phase: null,
    operation: null,
    source: null,
    actor: null,
    observed_at: null,
    due_at: null,
    next_actor: null,
    conflict: false,
    last_assertion: assertion,
  };

  if (facts.run_state === 'failed') return { ...base, state: 'failed' };
  if (facts.run_state === 'finished') return { ...base, state: 'finished' };
  if (facts.run_state === 'parked' || facts.run_state === 'needs_input')
    return { ...base, state: 'on_hold' };
  if (facts.run_state === 'interrupted') return base;

  // A claim, report or CI run is never an observation of the worker. Refuse
  // future timestamps too: a clock error cannot create a green live pulse.
  const fresh = facts.observations.filter((o) => {
    const at = Date.parse(o.at);
    return Number.isFinite(at) && at <= nowMs && nowMs - at <= windows.liveWindowMs;
  });
  const active = fresh
    .filter((o) => o.state === 'active')
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const idle = fresh
    .filter((o) => o.state === 'idle')
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (active && idle && Date.parse(idle.at) >= Date.parse(active.at))
    return { ...base, conflict: true };

  if (active) {
    const assertionAge = assertion ? nowMs - Date.parse(assertion.at) : Infinity;
    const compatible =
      assertion &&
      Number.isFinite(assertionAge) &&
      assertionAge >= 0 &&
      assertionAge <= (windows.assertionWindowMs ?? 30 * 60_000) &&
      Date.parse(assertion.at) <= Date.parse(active.at);
    return {
      ...base,
      state: 'live',
      phase: compatible ? assertion.phase : null,
      operation: compatible ? (assertion.operation ?? null) : null,
      source: active.source,
      actor: compatible ? assertion.actor : null,
      observed_at: active.at,
      next_actor: compatible ? assertion.next_actor : null,
      due_at: compatible ? (assertion.due_at ?? null) : null,
    };
  }

  if (assertion?.phase === 'waiting' && assertion.due_at) {
    const at = Date.parse(assertion.at);
    const due = Date.parse(assertion.due_at);
    if (Number.isFinite(at) && Number.isFinite(due) && at <= nowMs && due > at) {
      return {
        ...base,
        state: nowMs > due ? 'overdue' : 'expected_wait',
        phase: assertion.phase,
        operation: assertion.operation ?? null,
        source: assertion.source,
        actor: assertion.actor,
        due_at: assertion.due_at,
        next_actor: assertion.next_actor,
      };
    }
  }

  return base;
}
