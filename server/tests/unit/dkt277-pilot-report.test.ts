import { describe, expect, it } from 'vitest';
import {
  comparePilotCohorts,
  postMergeOutcomes,
  revealPilot,
  scoreBlindPilot,
  type PilotBlindArm,
  type PilotCohort,
} from '../../src/domain/delivery-metrics.js';

const frozen = {
  contract_version: 'slice-v1',
  starting_sha: 'a'.repeat(40),
  acceptance_sha: 'b'.repeat(40),
  fixtures_sha: 'c'.repeat(40),
};
const arm = (packet_id: string): PilotBlindArm => ({
  packet_id,
  ...frozen,
  required_checks: 'pass',
  premerge_journey: 'pass',
  correctness: 5,
  maintainability: 5,
  issues: [],
});

describe('DKT-277 paired pilot scorecard', () => {
  it('requires one frozen contract, head, acceptance and fixtures across anonymous packets', () => {
    expect(
      scoreBlindPilot([arm('X'), { ...arm('Y'), fixtures_sha: 'd'.repeat(40) }]),
    ).toMatchObject({
      state: 'inconclusive',
      reason: 'Arms do not share frozen inputs',
    });
    expect(scoreBlindPilot([arm('X'), arm('X')])).toMatchObject({ state: 'inconclusive' });
  });

  it('scores severity and boundary attribution before reveal', () => {
    const blind = scoreBlindPilot([
      {
        ...arm('X'),
        issues: [
          { kind: 'integration', severity: 'medium', attribution: 'handoff', corrected: true },
          { kind: 'review', severity: 'low', attribution: 'unknown', corrected: true },
        ],
      },
      arm('Y'),
    ]);
    expect(blind).toMatchObject({ state: 'winner', winner_packet_id: 'Y' });
    expect(blind.packets[0]).toMatchObject({
      integration: { high: 0, medium: 1, low: 0 },
      review: { high: 0, medium: 0, low: 1 },
      boundary: { handoff: 1, unknown: 1 },
    });
    expect(JSON.stringify(blind)).not.toMatch(/model|tokens|cost|elapsed/i);
    const revealed = revealPilot(blind, [
      { packet_id: 'X', model: 'cheap', elapsed_ms: 10, usage: { state: 'complete', tokens: 20 } },
      {
        packet_id: 'Y',
        model: 'quality',
        elapsed_ms: 20,
        usage: { state: 'complete', tokens: 40 },
      },
    ]);
    expect(revealed).toMatchObject({ winner_packet_id: 'Y', basis: 'blind_quality' });
  });

  it('does not treat failed journeys, high defects or unknown evidence as passing quality', () => {
    expect(
      scoreBlindPilot([
        {
          ...arm('X'),
          issues: [
            { kind: 'integration', severity: 'high', attribution: 'interface', corrected: false },
          ],
        },
        arm('Y'),
      ]),
    ).toMatchObject({ state: 'winner', winner_packet_id: 'Y' });
    expect(scoreBlindPilot([{ ...arm('X'), premerge_journey: 'unknown' }, arm('Y')])).toMatchObject(
      {
        state: 'inconclusive',
      },
    );
    expect(scoreBlindPilot([{ ...arm('X'), required_checks: 'fail' }, arm('Y')])).toMatchObject({
      state: 'winner',
      winner_packet_id: 'Y',
    });
  });

  it('uses elapsed time only on a blind quality tie and complete usage only on a time tie', () => {
    const blind = scoreBlindPilot([arm('X'), arm('Y')]);
    expect(blind.state).toBe('tie');
    expect(
      revealPilot(blind, [
        {
          packet_id: 'X',
          model: 'm1',
          elapsed_ms: 10,
          usage: { state: 'unavailable', tokens: null },
        },
        { packet_id: 'Y', model: 'm2', elapsed_ms: 20, usage: { state: 'complete', tokens: 100 } },
      ]),
    ).toMatchObject({ winner_packet_id: 'X', basis: 'elapsed_time', usage_target: 'unverifiable' });
    expect(
      revealPilot(blind, [
        {
          packet_id: 'X',
          model: 'm1',
          elapsed_ms: 10,
          usage: { state: 'unavailable', tokens: null },
        },
        { packet_id: 'Y', model: 'm2', elapsed_ms: 10, usage: { state: 'complete', tokens: 100 } },
      ]),
    ).toMatchObject({ winner_packet_id: null, basis: 'insufficient_coverage' });
    expect(
      revealPilot(blind, [
        { packet_id: 'X', model: 'm1', elapsed_ms: 10, usage: { state: 'complete', tokens: 10 } },
        { packet_id: 'Y', model: 'm2', elapsed_ms: 10, usage: { state: 'complete', tokens: 20 } },
      ]),
    ).toMatchObject({ winner_packet_id: 'X', basis: 'complete_usage' });
  });

  it('keeps known zero, missing weekly coverage and failed journeys distinct', () => {
    const tokens = (n: number) => ({ fresh_input: n, cached_input: 0, cache_write: 0, output: 0 });
    const cohort: PilotCohort = {
      first_claim_to_last_done_hours: 12,
      release_wait_hours: 1,
      coordinator_hours: 2,
      usage: {
        week: '2026-W49 UTC',
        source: 'complete',
        epic: tokens(0),
        whole_week: tokens(100),
        turns: 0,
      },
      ci: { passed: 2, failed: 0, canceled: 0, skipped: 0 },
      completeness: { required_journeys: 'pass', source_gaps: [] },
    };
    expect(comparePilotCohorts(cohort, cohort)).toMatchObject({
      weekly_share: 0,
      time_target: 'pass',
      usage_target: 'pass',
    });
    expect(
      comparePilotCohorts(cohort, {
        ...cohort,
        usage: { ...cohort.usage, source: 'unavailable', whole_week: null },
      }),
    ).toMatchObject({ weekly_share: null, usage_target: 'unverifiable' });
    expect(
      comparePilotCohorts(cohort, {
        ...cohort,
        completeness: { required_journeys: 'fail', source_gaps: [] },
      }),
    ).toMatchObject({ time_target: 'unverifiable', usage_target: 'unverifiable' });
  });

  it('marks only the merged winner observed after the merge', () => {
    expect(postMergeOutcomes(['X', 'Y'], 'Y', 'unknown')).toEqual([
      { packet_id: 'X', journey: 'not_observed' },
      { packet_id: 'Y', journey: 'unknown' },
    ]);
    expect(() => postMergeOutcomes(['X', 'Y'], 'Z', 'pass')).toThrow(/Winner/);
  });
});
