/**
 * DKT-134 (BUILD_SPEC §5.51): the current-activity reading is sourced, never
 * inferred from a claim, a report or a declaration. Pure function tests; the
 * write path and its events are in dkt134-activity.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { ActivityDeclaration } from '@docket/shared';
import { currentActivityOf } from '../../src/domain/current-activity.js';
import type { RunRow } from '../../src/domain/model.js';

const NOW = '2026-12-01T04:00:00.000Z';
const windows = { liveWindowMs: 120_000, staleAfterMs: 30 * 60_000 };
const at = (min: number) => new Date(Date.parse(NOW) + min * 60_000).toISOString();

type Facts = Parameters<typeof currentActivityOf>[0];
function run(patch: Partial<RunRow> = {}, declared?: Partial<ActivityDeclaration>): Facts {
  return {
    state: 'open',
    last_signal_at: at(-10),
    last_signal_kind: 'report',
    orca_presence_at: null,
    dispatch_observation: null,
    activity_assertion: declared
      ? JSON.stringify({
          phase: 'implementing',
          source: 'worker',
          by: 'codex · w1',
          client: 'codex',
          at: at(-10),
          due_at: null,
          next_actor: 'worker',
          ...declared,
        })
      : null,
    ...patch,
  };
}
const read = (facts: Facts, now = NOW) => currentActivityOf(facts, windows, now);

describe('current activity', () => {
  it('says unknown with no current evidence, and never live from a report', () => {
    expect(read(run({ last_signal_at: at(-1), last_signal_kind: 'report' }))).toMatchObject({
      state: 'unknown',
      phase: null,
      source: null,
      at: null,
      declared: null,
    });
  });

  it('shows live only with a fresh observation, carrying the declared phase', () => {
    const facts = run(
      { last_signal_at: at(-1), last_signal_kind: 'session' },
      { phase: 'checks', at: at(-1) },
    );
    expect(read(facts)).toMatchObject({
      state: 'live',
      phase: 'checks',
      source: 'session',
      at: at(-1),
      next_actor: 'worker',
    });
    // The live window passes: the quiet work is unknown, but the declaration stays as history.
    expect(read(facts, at(1.01))).toMatchObject({
      state: 'unknown',
      phase: null,
      declared: { phase: 'checks', source: 'worker' },
    });
  });

  it('counts a matched Orca presence as an observation', () => {
    expect(read(run({ orca_presence_at: at(-0.5) }))).toMatchObject({
      state: 'live',
      source: 'orca',
      phase: null,
    });
  });

  it('names a declared CI wait through its quiet interval, then only the check-in is overdue', () => {
    const facts = run(
      { last_signal_at: at(-10), last_signal_kind: 'session' },
      { phase: 'ci', at: at(-10), due_at: at(10) },
    );
    expect(read(facts)).toMatchObject({
      state: 'expected_wait',
      phase: 'ci',
      source: 'worker',
      at: at(-10),
      due_at: at(10),
      next_actor: 'worker',
    });
    expect(read(facts, at(10))).toMatchObject({ state: 'expected_wait' });
    expect(read(facts, at(10.001))).toMatchObject({
      state: 'overdue',
      phase: 'ci',
      due_at: at(10),
    });
  });

  it('a signal after the check-in resolves the overdue reading', () => {
    const facts = run(
      { last_signal_at: at(11), last_signal_kind: 'report' },
      { phase: 'ci', at: at(-10), due_at: at(10) },
    );
    expect(read(facts, at(20))).toMatchObject({ state: 'unknown', due_at: null });
  });

  it('does not name quiet work as a wait, but keeps its check-in visible', () => {
    const facts = run({}, { phase: 'implementing', at: at(-5), due_at: at(15) });
    expect(read(facts)).toMatchObject({
      state: 'unknown',
      phase: null,
      source: 'worker',
      due_at: at(15),
    });
  });

  it('drops a declaration without a check-in after STALE_AFTER', () => {
    const facts = (signal: number) =>
      run(
        { last_signal_at: at(signal), last_signal_kind: 'session' },
        { phase: 'implementing', at: at(0) },
      );
    expect(read(facts(30), at(30))).toMatchObject({ state: 'live', phase: 'implementing' });
    expect(read(facts(31), at(31.5))).toMatchObject({ state: 'live', phase: null });
  });

  it('reads unknown when a newer failed dispatch conflicts with a fresh signal', () => {
    const facts = run({
      last_signal_at: at(-1),
      last_signal_kind: 'session',
      dispatch_observation: JSON.stringify({ dispatch_id: 'ctx_1', state: 'exited', at: at(-0.5) }),
    });
    expect(read(facts)).toMatchObject({ state: 'unknown', conflict: true, phase: null });
    // A `live` dispatch proves the process, not activity: no conflict and no live mark.
    expect(
      read(
        run({
          dispatch_observation: JSON.stringify({ dispatch_id: 'ctx_1', state: 'live', at: at(0) }),
        }),
      ),
    ).toMatchObject({ state: 'unknown', conflict: false });
  });

  it('reads unknown when the dispatch failed or exited after the declaration, at any age', () => {
    for (const [state, when] of [
      ['exited', -1],
      ['failed', -5],
    ] as const) {
      const facts = run(
        {
          last_signal_at: at(-10),
          dispatch_observation: JSON.stringify({ dispatch_id: 'ctx_1', state, at: at(when) }),
        },
        { phase: 'ci', at: at(-10), due_at: at(20) },
      );
      expect(read(facts)).toMatchObject({ state: 'unknown', conflict: true, phase: null });
      expect(read(facts, at(25))).toMatchObject({ state: 'unknown', conflict: true });
    }
    // A dispatch that stopped before the declaration doesn't override it.
    const earlier = run(
      {
        dispatch_observation: JSON.stringify({
          dispatch_id: 'ctx_1',
          state: 'exited',
          at: at(-20),
        }),
      },
      { phase: 'ci', at: at(-10), due_at: at(20) },
    );
    expect(read(earlier)).toMatchObject({ state: 'expected_wait', conflict: false });
  });

  it('refuses future timestamps: a clock error cannot make a run live', () => {
    expect(read(run({ last_signal_at: at(1), last_signal_kind: 'session' }))).toMatchObject({
      state: 'unknown',
    });
  });

  it('a coordinator declaration is never an observation', () => {
    const facts = run(
      {},
      { phase: 'ci', source: 'coordinator', by: 'orca', at: at(0), due_at: at(20) },
    );
    expect(read(facts)).toMatchObject({ state: 'expected_wait', source: 'coordinator' });
    expect(read(facts).state).not.toBe('live');
  });

  it('parked and asking runs are on hold, whatever they declared', () => {
    const declared = { phase: 'ci' as const, at: at(0), due_at: at(20) };
    expect(read(run({ state: 'parked' }, declared)).state).toBe('on_hold');
    expect(read(run({ state: 'needs_input' }, declared)).state).toBe('on_hold');
  });

  it('ignores an unreadable stored declaration', () => {
    expect(read(run({ activity_assertion: '{not json' }))).toMatchObject({
      state: 'unknown',
      declared: null,
    });
  });
});
