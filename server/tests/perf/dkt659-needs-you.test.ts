/**
 * Needs you with 20 entries (DKT-659; FR-031). The whole request the page
 * makes, GET /api/needs-you?scope=all, is timed with several questions on and
 * off in alternating rounds of the same run, and judged by the middle ratio
 * (speed-gate.ts `judgeRatio`). Any cost added anywhere in the read
 * counts. The limit is the epic's: at most 10% slower than with the switch off
 * (FR-031; see SWITCH_ON_LIMIT). The read with several questions on must also be no
 * larger than today's, and each row stays within NEEDS_YOU_ROW_TEXT_LIMIT.
 * DKT-663 adds a calibrated current-path latency and payload ceiling while
 * the off-mode ratio remains available.
 * Hosted CI runs it in server integration tests (2/2); on demand:
 * `pnpm --filter @docket/server perf -t "20 entries"`. All
 * content is synthetic.
 */
import { afterEach, expect, it } from 'vitest';
import type { NeedsYouResponse } from '@docket/shared';
import { NEEDS_YOU_ROW_TEXT_LIMIT } from '../../src/domain/needs-you-routing.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { createCalibration } from './calibration.js';
import { addQuestionEntries, readNeedsYou, setSeveral, timeNeedsYou } from './dkt659-fixture.js';
import { judgeRatio, judgeSpeed, type RatioSample, type SpeedSample } from './speed-gate.js';

let d: Domain | undefined;
afterEach(() => d?.cleanup());

const ENTRIES = 20;
const ROUNDS = 9;
const READS = 15;

/**
 * The read with several questions on, as a multiple of the same read with it
 * off: at most 10% slower (FR-031). DKT-659 allowed 1.46, what main allowed
 * before it (1.33, the earlier tickets' workflow states) plus its own 10%.
 * DKT-756 works out each question's facts once per read, which brought the read
 * within the epic's limit.
 */
const SWITCH_ON_LIMIT = 1.1;
const CURRENT_LATENCY_LIMIT_MS = 35;
const CURRENT_PAYLOAD_LIMIT_BYTES = 80_000;

it('reads Needs you with 20 entries within its speed limit, each row within its limit', async () => {
  d = startDomain({ seed: false, env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  const dom = d;
  addQuestionEntries(dom, ENTRIES);

  // Alternate, so neither side has the machine to itself.
  const rounds: RatioSample[] = [];
  const current: SpeedSample[] = [];
  const calibration = createCalibration();
  try {
    for (let r = 0; r < ROUNDS; r++) {
      const reference = calibration.pass();
      setSeveral(dom, false);
      const base = await timeNeedsYou(dom, READS);
      setSeveral(dom, true);
      const ms = await timeNeedsYou(dom, READS);
      rounds.push({ base, ms });
      current.push({ calibration: reference, ms });
    }
  } finally {
    calibration.close();
  }
  const verdict = judgeRatio(
    'Needs you, 20 entries, several questions on',
    rounds,
    SWITCH_ON_LIMIT,
  );
  const currentVerdict = judgeSpeed(
    'Needs you, 20 entries, current path',
    current,
    CURRENT_LATENCY_LIMIT_MS,
  );
  setSeveral(dom, false);
  const today = await readNeedsYou(dom);
  setSeveral(dom, true);
  const body = await readNeedsYou(dom);
  const view = JSON.parse(body) as NeedsYouResponse;
  console.log(
    `DKT-659 ${verdict.line}; ${currentVerdict.line}; today ${Buffer.byteLength(today)} B, switch on ${Buffer.byteLength(body)} B`,
  );

  // 20 entries of two needed questions each; what waits and what is discussed apart.
  expect(view.question_groups).toHaveLength(ENTRIES);
  for (const group of view.question_groups ?? []) {
    expect(group.needed).toHaveLength(2);
    expect(group.waiting).toHaveLength(1);
    expect(group.discussion).toHaveLength(1);
  }
  const counted = (view.owner_actions ?? []).filter((a) => a.id.startsWith('questions:'));
  expect(counted).toHaveLength(ENTRIES);
  expect(counted.every((a) => a.count === 2)).toBe(true);
  for (const action of view.owner_actions ?? [])
    expect(action.action_text.length + action.reason.length).toBeLessThanOrEqual(
      NEEDS_YOU_ROW_TEXT_LIMIT,
    );
  expect(verdict.ok, verdict.line).toBe(true);
  expect(currentVerdict.ok, currentVerdict.line).toBe(true);
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(CURRENT_PAYLOAD_LIMIT_BYTES);
  // The response is no larger than today's.
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(Buffer.byteLength(today));
});
