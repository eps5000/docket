import { describe, expect, it } from 'vitest';
import { currentActivityOf, type ActivityFacts } from '../../src/domain/current-activity.js';

const NOW = '2026-12-01T04:00:00.000Z';
const windows = { liveWindowMs: 120_000 };

function facts(patch: Partial<ActivityFacts> = {}): ActivityFacts {
  return { run_state: 'open', observations: [], assertion: null, ...patch };
}

describe('current activity is sourced, not inferred from a claim or report', () => {
  it('says unknown with no current evidence', () => {
    expect(currentActivityOf(facts(), windows, NOW)).toMatchObject({
      state: 'unknown',
      phase: null,
      source: null,
      observed_at: null,
    });
  });

  it('keeps a worker assertion visible without treating it as observed liveness', () => {
    const assertion = {
      phase: 'implementing' as const,
      source: 'worker' as const,
      actor: 'codex',
      at: '2026-12-01T03:59:30.000Z',
      next_actor: 'worker' as const,
      due_at: '2026-12-01T04:10:00.000Z',
    };
    expect(currentActivityOf(facts({ assertion }), windows, NOW)).toMatchObject({
      state: 'unknown',
      phase: null,
      last_assertion: assertion,
    });
  });

  it('shows Live only with a fresh positive agent observation', () => {
    const assertion = {
      phase: 'testing' as const,
      source: 'worker' as const,
      actor: 'codex',
      at: '2026-12-01T03:59:00.000Z',
      next_actor: 'worker' as const,
    };
    const observations = [{ source: 'mcp_session' as const, state: 'active' as const, at: NOW }];
    expect(currentActivityOf(facts({ assertion, observations }), windows, NOW)).toMatchObject({
      state: 'live',
      phase: 'testing',
      source: 'mcp_session',
      actor: 'codex',
      observed_at: NOW,
    });
    expect(
      currentActivityOf(facts({ assertion, observations }), windows, '2026-12-01T04:02:00.001Z'),
    ).toMatchObject({ state: 'unknown', phase: null, source: null });
  });

  it('preserves an expected CI wait through silence, then marks only the check-in overdue', () => {
    const assertion = {
      phase: 'waiting' as const,
      operation: 'ci' as const,
      source: 'worker' as const,
      actor: 'codex',
      at: '2026-12-01T03:40:00.000Z',
      next_actor: 'worker' as const,
      due_at: '2026-12-01T04:00:00.000Z',
    };
    expect(currentActivityOf(facts({ assertion }), windows, NOW)).toMatchObject({
      state: 'expected_wait',
      phase: 'waiting',
      operation: 'ci',
      source: 'worker',
      due_at: assertion.due_at,
      observed_at: null,
    });
    expect(
      currentActivityOf(facts({ assertion }), windows, '2026-12-01T04:00:00.001Z'),
    ).toMatchObject({ state: 'overdue', phase: 'waiting', due_at: assertion.due_at });
  });

  it('does not show Live when positive and negative observations conflict', () => {
    const observations = [
      { source: 'mcp_session' as const, state: 'active' as const, at: NOW },
      { source: 'orca' as const, state: 'idle' as const, at: NOW },
    ];
    expect(currentActivityOf(facts({ observations }), windows, NOW)).toMatchObject({
      state: 'unknown',
      phase: null,
      conflict: true,
    });
  });

  it('keeps parked and terminal states distinct from old declarations', () => {
    const assertion = {
      phase: 'waiting' as const,
      operation: 'ci' as const,
      source: 'worker' as const,
      actor: 'codex',
      at: NOW,
      next_actor: 'worker' as const,
      due_at: '2026-12-01T04:20:00.000Z',
    };
    expect(
      currentActivityOf(facts({ run_state: 'parked', assertion }), windows, NOW),
    ).toMatchObject({
      state: 'on_hold',
    });
    expect(
      currentActivityOf(facts({ run_state: 'failed', assertion }), windows, NOW),
    ).toMatchObject({
      state: 'failed',
    });
  });
});
