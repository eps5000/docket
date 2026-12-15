/**
 * Needs you with 20 entries (DKT-659; FR-031). The whole request the page
 * makes, GET /api/needs-you?scope=all, is timed with several questions on and
 * off in alternating rounds of the same run, and judged by the middle ratio
 * (speed-gate.ts `judgeRatio`). Any cost added anywhere in the read
 * counts. The limit is what main allowed when DKT-659 merged, times DKT-659's
 * 10% (see SWITCH_ON_LIMIT). The read with several questions on must also be no
 * larger than today's, and each row stays within NEEDS_YOU_ROW_TEXT_LIMIT.
 * Hosted CI runs it in server integration tests (2/2); on demand:
 * `pnpm --filter @docket/server perf -t "20 entries"`. All
 * content is synthetic.
 */
import { afterEach, expect, it } from 'vitest';
import type { NeedsYouResponse } from '@docket/shared';
import { NEEDS_YOU_ROW_TEXT_LIMIT } from '../../src/domain/needs-you-routing.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { addQuestionEntries, readNeedsYou, setSeveral, timeNeedsYou } from './dkt659-fixture.js';
import { judgeRatio, type RatioSample } from './speed-gate.js';

let d: Domain | undefined;
afterEach(() => d?.cleanup());

const ENTRIES = 20;
const ROUNDS = 9;
const READS = 15;

/**
 * The read with several questions on, as a multiple of the same read with it
 * off. Before DKT-659, main allowed up to MAIN_RATIO, the cost of the earlier
 * tickets' workflow states (DKT-756): 1.22 to 1.25 on a devbox and up to 1.33
 * on a slower PC, so the higher one. DKT-659 may add 10% to that. DKT-756
 * brings the read within 10% of today's, and lowers this limit to 1.10.
 */
const MAIN_RATIO = 1.33;
const SWITCH_ON_LIMIT = +(MAIN_RATIO * 1.1).toFixed(2);

it('reads Needs you with 20 entries within its speed limit, each row within its limit', async () => {
  d = startDomain({ seed: false, env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  const dom = d;
  addQuestionEntries(dom, ENTRIES);

  // Alternate, so neither side has the machine to itself.
  const rounds: RatioSample[] = [];
  for (let r = 0; r < ROUNDS; r++) {
    setSeveral(dom, false);
    const base = await timeNeedsYou(dom, READS);
    setSeveral(dom, true);
    rounds.push({ base, ms: await timeNeedsYou(dom, READS) });
  }
  const verdict = judgeRatio(
    'Needs you, 20 entries, several questions on',
    rounds,
    SWITCH_ON_LIMIT,
  );
  setSeveral(dom, false);
  const today = await readNeedsYou(dom);
  setSeveral(dom, true);
  const body = await readNeedsYou(dom);
  const view = JSON.parse(body) as NeedsYouResponse;
  console.log(
    `DKT-659 ${verdict.line}; today ${Buffer.byteLength(today)} B, switch on ${Buffer.byteLength(body)} B`,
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
  // The response is no larger than today's.
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(Buffer.byteLength(today));
});
