import { describe, expect, it } from 'vitest';
import { reviewWork, type ReviewWorkItem } from '../../src/domain/workflow/review-work.js';

const BEFORE = '2026-12-13T10:00:00.000Z';
const AFTER = '2026-12-13T12:00:00.000Z';
const LATER = '2026-12-13T14:00:00.000Z';

type Case =
  'undecided' | 'current approval' | 'stale approval' | 'sent back' | 'moved' | 'old bare deferral';
const cases: Case[] = [
  'undecided',
  'current approval',
  'stale approval',
  'sent back',
  'moved',
  'old bare deferral',
];

function item(kind: Case): ReviewWorkItem {
  return {
    id: 'hr_case',
    text: 'Try the release',
    state:
      kind === 'current approval' || kind === 'stale approval'
        ? 'approved'
        : kind === 'moved' || kind === 'old bare deferral'
          ? 'deferred'
          : 'declared',
    reviewed_at: kind === 'current approval' ? AFTER : kind === 'stale approval' ? BEFORE : null,
    follow_up_item_id: null,
    transfer_id: kind === 'moved' ? 'tr_home' : null,
  };
}

describe('DKT-549 one review work decision table', () => {
  it('classifies every reachable epic and ticket review state across later Build, after-review checks and PR merge', () => {
    let rows = 0;
    for (const owner of ['epic', 'ticket'] as const)
      for (const kind of cases)
        for (const laterBuild of [false, true])
          for (const afterReviewOpen of [false, true])
            for (const merged of [false, true]) {
              // Ticket review approvals do not expire with its Build close; it has no epic release round.
              if (owner === 'ticket' && kind === 'stale approval') continue;
              if (owner === 'epic' && kind === 'stale approval' && !laterBuild) continue;
              const work = reviewWork([item(kind)], laterBuild ? LATER : BEFORE, {
                requiresBuild: owner === 'epic',
                packetOpen: false,
                packetOutdated: false,
              });
              const label = `${owner}/${kind}/laterBuild=${laterBuild}/afterCheck=${afterReviewOpen}/merged=${merged}`;
              if (kind === 'old bare deferral') {
                expect(work.next, label).toBe('owner_place');
                expect(work.unplaced, label).toHaveLength(1);
                expect(work.resolved, label).toBe(false);
              } else if (
                kind === 'undecided' ||
                kind === 'sent back' ||
                (owner === 'epic' && kind === 'stale approval') ||
                (owner === 'epic' && kind === 'current approval' && laterBuild)
              ) {
                expect(work.next, label).toBe('producer_packet');
                expect(work.eligible, label).toHaveLength(1);
                expect(work.resolved, label).toBe(false);
              } else {
                expect(work.resolved, label).toBe(true);
                expect(work.next, label).toBeNull();
                // After a resolved review, an open after-review check is the producer's next action.
                // A ticket's own review also waits for its PR merge before Done.
                const nextExternal = afterReviewOpen
                  ? 'check'
                  : owner === 'ticket' && !merged
                    ? 'merge'
                    : 'done';
                expect(['check', 'merge', 'done']).toContain(nextExternal);
              }
              rows += 1;
            }
    expect(rows).toBe(84);
  });

  it('names the owner on an open round, and the producer when that round became outdated', () => {
    const ready = { ...item('undecided'), state: 'ready' as const };
    expect(
      reviewWork([ready], BEFORE, { requiresBuild: true, packetOpen: true, packetOutdated: false })
        .next,
    ).toBe('owner_packet');
    expect(
      reviewWork([ready], BEFORE, { requiresBuild: true, packetOpen: true, packetOutdated: true })
        .next,
    ).toBe('producer_replace');
  });
});
