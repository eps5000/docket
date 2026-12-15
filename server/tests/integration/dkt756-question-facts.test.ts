/**
 * DKT-756 regression: with several questions on, one Needs you read works out
 * each waiting question's facts once. Before the fix every workflow read that
 * asked which questions hold an epic (its facts, its planning steps, its owner
 * waits and its next action) and the question entries worked them out again:
 * five times per question, which made Needs you about a third slower than with
 * the switch off. A question's facts read whether each blocker of the ticket it
 * waits for is cleared, so that count is the number of times its facts were
 * worked out. It is deterministic, so it fails before the fix on any machine.
 * The facts are kept for one read only: the next read and a read after a write
 * work them out afresh. All content is synthetic.
 */
import { afterEach, expect, it, vi } from 'vitest';
import type { NeedsYouResponse } from '@docket/shared';
import { BlockIndex } from '../../src/domain/model.js';
import { addQuestionEntries, readNeedsYou, setSeveral } from '../perf/dkt659-fixture.js';
import { forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  d?.cleanup();
});

const ENTRIES = 3;

/** How often one Needs you read worked out the blockers of each ticket a question waits for. */
async function workedOut(dom: Domain): Promise<{
  view: NeedsYouResponse;
  counts: number[];
}> {
  const tickets = (
    dom.sql
      .prepare(
        `SELECT DISTINCT waits_for FROM questions
         WHERE waits_for IS NOT NULL AND answered_at IS NULL AND withdrawn_at IS NULL
         ORDER BY waits_for`,
      )
      .all() as { waits_for: string }[]
  ).map((row) => row.waits_for);
  const cleared = vi.spyOn(BlockIndex.prototype, 'cleared');
  const view = JSON.parse(await readNeedsYou(dom)) as NeedsYouResponse;
  const asked = cleared.mock.calls.map(([link]) => (link as { to_id: string }).to_id);
  cleared.mockRestore();
  return { view, counts: tickets.map((id) => asked.filter((to) => to === id).length) };
}

it('works out each waiting question’s facts once per Needs you read, and afresh in the next read', async () => {
  d = startDomain({ seed: false, env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  addQuestionEntries(d, ENTRIES);
  setSeveral(d, true);

  const first = await workedOut(d);
  expect(first.counts).toEqual(Array(ENTRIES).fill(1));
  for (const group of first.view.question_groups ?? []) expect(group.waiting).toHaveLength(1);

  // Not kept for the next read.
  expect((await workedOut(d)).counts).toEqual(Array(ENTRIES).fill(1));

  // A write between reads is seen: the ticket that comes first is being built, so
  // the question that waited for the ticket after it is needed now.
  const before = d.sql
    .prepare("SELECT id FROM items WHERE title = 'Ticket 0 that comes first'")
    .get() as { id: string };
  forceStatus(d, before.id, 'progress');
  const after = await workedOut(d);
  expect(after.counts).toEqual(Array(ENTRIES).fill(1));
  const groups = after.view.question_groups ?? [];
  expect(groups.map((group) => group.waiting.length).sort()).toEqual([0, 1, 1]);
  expect(groups.map((group) => group.needed.length).sort()).toEqual([2, 2, 3]);
});
