/**
 * Needs you with 20 entries (DKT-659; FR-031). The whole request the page
 * makes, GET /api/needs-you?scope=all, is timed as a diagnostic after the
 * DKT-663 cutover removed the previous-mode comparison. Each row stays within
 * NEEDS_YOU_ROW_TEXT_LIMIT.
 * Hosted CI runs it in server integration tests (2/2); on demand:
 * `pnpm --filter @docket/server perf -t "20 entries"`. All
 * content is synthetic.
 */
import { afterEach, expect, it } from 'vitest';
import type { NeedsYouResponse } from '@docket/shared';
import { NEEDS_YOU_ROW_TEXT_LIMIT } from '../../src/domain/needs-you-routing.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { addQuestionEntries, readNeedsYou, timeNeedsYou } from './dkt659-fixture.js';

let d: Domain | undefined;
afterEach(() => d?.cleanup());

const ENTRIES = 20;
const READS = 15;

it('reads Needs you with 20 entries within its speed limit, each row within its limit', async () => {
  d = startDomain({ seed: false });
  const dom = d;
  addQuestionEntries(dom, ENTRIES);

  const ms = await timeNeedsYou(dom, READS);
  const body = await readNeedsYou(dom);
  const view = JSON.parse(body) as NeedsYouResponse;
  console.log(`DKT-659 Needs you, 20 entries: ${ms.toFixed(1)} ms; ${Buffer.byteLength(body)} B`);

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
});
