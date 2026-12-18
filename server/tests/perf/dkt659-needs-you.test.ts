/**
 * Needs you with 20 entries (DKT-659; FR-031). The whole request the page
 * makes, GET /api/needs-you?scope=all, has a calibrated latency and payload
 * limit after the DKT-663 cutover removed the previous-mode comparison. Each
 * row stays within NEEDS_YOU_ROW_TEXT_LIMIT.
 * Hosted CI runs it in server integration tests (2/2); on demand:
 * `pnpm --filter @docket/server perf -t "20 entries"`. All
 * content is synthetic.
 */
import { afterEach, expect, it } from 'vitest';
import type { NeedsYouResponse } from '@docket/shared';
import { NEEDS_YOU_ROW_TEXT_LIMIT } from '../../src/domain/needs-you-routing.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { createCalibration } from './calibration.js';
import { addQuestionEntries, readNeedsYou, timeNeedsYou } from './dkt659-fixture.js';
import { judgeSpeed, type SpeedSample } from './speed-gate.js';

let d: Domain | undefined;
afterEach(() => d?.cleanup());

const ENTRIES = 20;
const READS = 15;
const ROUNDS = 9;
const LATENCY_LIMIT_MS = 35;
const PAYLOAD_LIMIT_BYTES = 80_000;

it('reads Needs you with 20 entries within its speed limit, each row within its limit', async () => {
  d = startDomain({ seed: false });
  const dom = d;
  addQuestionEntries(dom, ENTRIES);

  const calibration = createCalibration();
  const rounds: SpeedSample[] = [];
  try {
    for (let r = 0; r < ROUNDS; r++)
      rounds.push({ calibration: calibration.pass(), ms: await timeNeedsYou(dom, READS) });
  } finally {
    calibration.close();
  }
  const verdict = judgeSpeed('Needs you, 20 entries', rounds, LATENCY_LIMIT_MS);
  const body = await readNeedsYou(dom);
  const view = JSON.parse(body) as NeedsYouResponse;
  console.log(
    `DKT-659 ${verdict.line}; ${Buffer.byteLength(body)} B; raw ${rounds.map((sample) => sample.ms.toFixed(2)).join(' ')} ms`,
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
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(PAYLOAD_LIMIT_BYTES);
  expect(verdict.ok, verdict.line).toBe(true);
});
