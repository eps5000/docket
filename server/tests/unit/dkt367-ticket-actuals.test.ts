/**
 * DKT-367 (FR-004 to FR-007, FR-013, SC-002): seeded histories pin every
 * phase rule, count, band and edge case of the per-ticket actuals engine.
 */
import { describe, expect, it } from 'vitest';
import { accuracyBand } from '@docket/shared';
import {
  computeTicketActuals,
  type PrFact,
  type TicketFacts,
} from '../../src/domain/ticket-actuals.js';

const BASE = Date.UTC(2026, 11, 9, 0, 0);
/** `h` hours after the base time. */
const H = (h: number) => new Date(BASE + h * 3_600_000).toISOString();
const NOW = H(100);

let seq = 0;
const runEvent = (type: string, at: number, data: object) => ({
  seq: ++seq,
  item_id: 'DKT-1',
  at: H(at),
  type,
  data: JSON.stringify(data),
});

function pr(over: Partial<PrFact> & { opened: number; merged?: number | null }): PrFact {
  const { opened, merged, ...rest } = over;
  return {
    opened_at: H(opened),
    merged_at: merged === undefined || merged === null ? null : H(merged),
    open: false,
    additions: 100,
    deletions: 20,
    queue: [],
    ci_heads: null,
    ...rest,
  };
}
const q = (kind: 'entered' | 'left', h: number) => ({ kind, at: H(h) });

/**
 * A finished ticket: Ready at 0, claimed at 1, PR opened at 2, queued at
 * 3.5, merged at 4, deployed (verified) at 4.5, Done at 5.
 */
function facts(over: Partial<TicketFacts> = {}): TicketFacts {
  return {
    item_id: 'DKT-1',
    status: 'done',
    statuses: [
      { at: H(-1), status: 'planning' },
      { at: H(0), status: 'ready' },
      { at: H(1), status: 'progress' },
      { at: H(5), status: 'done' },
    ],
    leads: [{ run_id: 'run_a', at: H(1) }],
    run_events: [],
    prs: [pr({ opened: 2, merged: 4, queue: [q('entered', 3.5), q('left', 4)] })],
    pr_links: 1,
    pushes: [{ sha: 'aaa', at: H(1.9) }],
    deploys: [{ at: H(4.5), state: 'verified' }],
    estimate: { build: 1, review: 1.5, land: 0.5 },
    usage: { enabled: true, turns: 40, usd: 12.5, unpriced_tokens: 0 },
    ...over,
  };
}

describe('DKT-367 phases (FR-004)', () => {
  it('computes wait, build, review, land, release and total from the history', () => {
    const a = computeTicketActuals(facts(), NOW);
    expect(a.ended).toBe('done');
    expect(a.source).toBe('available');
    const hours = Object.fromEntries(Object.entries(a.phases).map(([k, p]) => [k, p.hours]));
    expect(hours).toEqual({ wait: 1, build: 1, review: 1.5, land: 0.5, release: 0.5, total: 4 });
    for (const p of Object.values(a.phases)) {
      expect(p.state).toBe('done');
      expect(p.reason).toBeNull();
    }
    expect(a.phases.build).toMatchObject({ start: H(1), end: H(2) });
    expect(a.phases.land).toMatchObject({ start: H(3.5), end: H(4) });
    expect(a.phases.release).toMatchObject({ start: H(4), end: H(4.5) });
  });

  it('ends release at the first passed or verified deploy after the merge', () => {
    const a = computeTicketActuals(
      facts({
        deploys: [
          { at: H(3), state: 'verified' }, // before the merge: a staging deploy
          { at: H(4.2), state: 'failed' },
          { at: H(4.6), state: 'Passed' },
          { at: H(4.8), state: 'verified' },
        ],
      }),
      NOW,
    );
    expect(a.phases.release).toMatchObject({ state: 'done', end: H(4.6), reason: null });
    expect(a.phases.release.hours).toBeCloseTo(0.6, 10);
  });

  it('falls back to Done only when no passed or verified deploy follows the merge', () => {
    const a = computeTicketActuals(facts({ deploys: [{ at: H(4.2), state: 'pending' }] }), NOW);
    expect(a.phases.release).toMatchObject({
      state: 'done',
      end: H(5),
      hours: 1,
      reason: 'deploy time unknown: ended at Done',
    });
  });

  it('ends review at merge and skips land when the project has no merge queue', () => {
    const a = computeTicketActuals(facts({ prs: [pr({ opened: 2, merged: 4 })] }), NOW);
    expect(a.phases.review).toMatchObject({ state: 'done', end: H(4), hours: 2 });
    expect(a.phases.land).toMatchObject({
      state: 'skipped',
      hours: null,
      reason: 'no merge queue',
    });
    expect(a.dequeues).toEqual({ value: 0, reason: null });
    expect(a.source).toBe('available');
  });

  it('reads an older collector (no changed lines) as queue facts unavailable, never as zero', () => {
    const a = computeTicketActuals(
      facts({ prs: [pr({ opened: 2, merged: 4, additions: null, deletions: null })] }),
      NOW,
    );
    expect(a.phases.review).toMatchObject({
      state: 'unknown',
      hours: null,
      reason: 'queue facts unavailable',
    });
    expect(a.phases.land).toMatchObject({ state: 'unknown', reason: 'queue facts unavailable' });
    expect(a.dequeues).toEqual({ value: null, reason: 'queue facts unavailable' });
    expect(a.changed_lines).toEqual({ value: null, reason: 'changed lines not collected' });
    // Release and total still stand on the merge and Done.
    expect(a.phases.release.hours).toBe(0.5);
    expect(a.phases.total.hours).toBe(4);
    expect(a.source).toBe('partial');
  });

  it('with several PRs ends build at the first opened and land at the last merged', () => {
    const a = computeTicketActuals(
      facts({
        prs: [
          pr({ opened: 2, merged: 3, queue: [q('entered', 2.5), q('left', 3)] }),
          pr({
            opened: 3.2,
            merged: 4.5,
            additions: 30,
            deletions: 5,
            queue: [q('entered', 3.8), q('left', 3.9), q('entered', 4), q('left', 4.5)],
          }),
          // Opened and closed without merging: it still opened the review.
          pr({ opened: 1.8, merged: null, additions: 999, deletions: 999 }),
        ],
        deploys: [{ at: H(4.75), state: 'passed' }],
      }),
      NOW,
    );
    expect(a.phases.build).toMatchObject({ end: H(1.8) });
    expect(a.phases.build.hours).toBeCloseTo(0.8, 10);
    expect(a.phases.review).toMatchObject({ start: H(1.8), end: H(2.5) });
    expect(a.phases.land).toMatchObject({ start: H(2.5), end: H(4.5), hours: 2 });
    expect(a.phases.release).toMatchObject({ start: H(4.5), end: H(4.75), hours: 0.25 });
    // One re-queue on the second PR; its first entry is not a dequeue.
    expect(a.dequeues).toEqual({ value: 1, reason: null });
    // Merged PRs only: 120 + 35.
    expect(a.changed_lines).toEqual({ value: 155, reason: null });
  });

  it('judges queue facts on the merged PRs, not a closed PR an older collector sent', () => {
    const a = computeTicketActuals(
      facts({
        prs: [
          pr({ opened: 1.8, additions: null, deletions: null }),
          pr({ opened: 2, merged: 4, queue: [q('entered', 3.5)] }),
        ],
      }),
      NOW,
    );
    expect(a.phases.review).toMatchObject({ state: 'done', end: H(3.5) });
    const noQueue = computeTicketActuals(
      facts({
        prs: [pr({ opened: 1.8, additions: null, deletions: null }), pr({ opened: 2, merged: 4 })],
      }),
      NOW,
    );
    expect(noQueue.phases.review).toMatchObject({ state: 'done', end: H(4) });
    expect(noQueue.phases.land.state).toBe('skipped');
    expect(noQueue.dequeues).toEqual({ value: 0, reason: null });
  });

  it('keeps land running on an open ticket while another primary PR is still open', () => {
    const a = computeTicketActuals(
      facts({
        status: 'progress',
        statuses: [{ at: H(0), status: 'ready' }],
        prs: [
          pr({ opened: 2, merged: 3, queue: [q('entered', 2.5), q('left', 3)] }),
          pr({ opened: 3.5, open: true }),
        ],
        deploys: [],
      }),
      H(5),
    );
    expect(a.phases.land).toMatchObject({ state: 'running', start: H(2.5), hours: 2.5 });
    expect(a.phases.release.state).toBe('not_started');
    const noQueue = computeTicketActuals(
      facts({
        status: 'progress',
        statuses: [{ at: H(0), status: 'ready' }],
        prs: [pr({ opened: 2, merged: 3 }), pr({ opened: 3.5, open: true })],
        deploys: [],
      }),
      H(5),
    );
    expect(noQueue.phases.review).toMatchObject({ state: 'running', hours: 3 });
    expect(noQueue.phases.land.state).toBe('not_started');
  });

  it('uses the first lead claim and the last Done when a ticket is reopened or reclaimed', () => {
    const a = computeTicketActuals(
      facts({
        statuses: [
          { at: H(0), status: 'ready' },
          { at: H(1), status: 'progress' },
          { at: H(5), status: 'done' },
          { at: H(6), status: 'progress' },
          { at: H(8), status: 'done' },
        ],
        leads: [
          { run_id: 'run_a', at: H(1) },
          { run_id: 'run_b', at: H(6) },
        ],
      }),
      NOW,
    );
    expect(a.phases.wait.hours).toBe(1);
    expect(a.phases.total).toMatchObject({ start: H(1), end: H(8), hours: 7 });
  });

  it('shows a reopened ticket as running again until its next Done', () => {
    const a = computeTicketActuals(
      facts({
        status: 'progress',
        statuses: [
          { at: H(0), status: 'ready' },
          { at: H(5), status: 'done' },
          { at: H(6), status: 'progress' },
        ],
        deploys: [],
      }),
      H(10),
    );
    expect(a.ended).toBeNull();
    expect(a.phases.total).toMatchObject({ state: 'running', hours: 9, end: null });
    expect(a.phases.release).toMatchObject({ state: 'running', hours: 6 });
  });

  it('shows a negative span from clock skew as unknown, not zero', () => {
    const a = computeTicketActuals(
      facts({ prs: [pr({ opened: 0.5, merged: 4, queue: [q('entered', 3.5)] })] }),
      NOW,
    );
    expect(a.phases.build).toMatchObject({
      state: 'unknown',
      hours: null,
      reason: 'clock skew: it ends before it starts',
      band: null,
    });
    expect(a.phases.total.band).toBeNull();
    expect(a.source).toBe('partial');
  });

  it('names a claim before Ready as the reason wait is unknown', () => {
    const a = computeTicketActuals(facts({ leads: [{ run_id: 'run_a', at: H(-0.5) }] }), NOW);
    expect(a.phases.wait).toMatchObject({
      state: 'unknown',
      hours: null,
      reason: 'claimed before Ready',
    });
    expect(a.phases.build.hours).toBe(2.5);
  });

  it('names a claim straight from Planning, with no Ready, as the reason wait is unknown', () => {
    const a = computeTicketActuals(
      facts({
        statuses: [
          { at: H(-1), status: 'planning' },
          { at: H(1), status: 'progress' },
          { at: H(5), status: 'done' },
        ],
      }),
      NOW,
    );
    expect(a.phases.wait).toMatchObject({
      state: 'unknown',
      end: H(1),
      reason: 'claimed without moving to Ready',
    });
    expect(a.phases.total.hours).toBe(4);
  });

  it('keeps a canceled ticket’s partial actuals with total unknown', () => {
    const a = computeTicketActuals(
      facts({
        status: 'canceled',
        statuses: [
          { at: H(0), status: 'ready' },
          { at: H(1), status: 'progress' },
          { at: H(3), status: 'canceled' },
        ],
        prs: [pr({ opened: 2 })],
        deploys: [],
      }),
      NOW,
    );
    expect(a.ended).toBe('canceled');
    expect(a.phases.wait.hours).toBe(1);
    expect(a.phases.build.hours).toBe(1);
    expect(a.phases.review).toMatchObject({
      state: 'unknown',
      reason: 'no merged PR before it was canceled',
    });
    expect(a.phases.release).toMatchObject({ state: 'unknown', reason: 'no merged PR' });
    expect(a.phases.total).toMatchObject({
      state: 'unknown',
      end: H(3),
      reason: 'canceled before Done',
    });
  });

  it('names the missing source when no PR is linked or GitHub has no facts', () => {
    const none = computeTicketActuals(facts({ prs: [], pr_links: 0, deploys: [] }), NOW);
    for (const k of ['build', 'review', 'land', 'release'] as const)
      expect(none.phases[k]).toMatchObject({
        state: 'unknown',
        hours: null,
        reason: 'no PR linked',
      });
    expect(none.phases.total).toMatchObject({ state: 'done', hours: 4 });
    expect(none.changed_lines).toEqual({ value: null, reason: 'no PR linked' });
    expect(none.review_rounds).toEqual({ value: null, reason: 'no PR linked' });
    expect(none.source).toBe('partial');

    const noFacts = computeTicketActuals(facts({ prs: [], pr_links: 1 }), NOW);
    expect(noFacts.phases.build.reason).toBe('no GitHub facts for the linked PR');
    expect(noFacts.phases.review.reason).toBe('no GitHub facts for the linked PR');
  });

  it('reads unavailable when no phase it reached is known', () => {
    const a = computeTicketActuals(
      facts({ statuses: [{ at: H(5), status: 'done' }], leads: [], prs: [], pr_links: 0 }),
      NOW,
    );
    expect(a.source).toBe('unavailable');
    expect(a.phases.wait.reason).toBe('never moved to Ready');
    expect(a.phases.total.reason).toBe('never claimed');
  });
});

describe('DKT-367 before Done (FR-008)', () => {
  it('shows actuals so far with the open phase running and later phases not started', () => {
    const a = computeTicketActuals(
      facts({
        status: 'progress',
        statuses: [
          { at: H(0), status: 'ready' },
          { at: H(1), status: 'progress' },
        ],
        prs: [pr({ opened: 2 })],
        deploys: [],
      }),
      H(3.25),
    );
    expect(a.ended).toBeNull();
    expect(a.phases.build).toMatchObject({ state: 'done', hours: 1, band: 'on' });
    expect(a.phases.review).toMatchObject({ state: 'running', hours: 1.25, band: null });
    expect(a.phases.land.state).toBe('not_started');
    expect(a.phases.release.state).toBe('not_started');
    expect(a.phases.total).toMatchObject({ state: 'running', hours: 2.25 });
    expect(a.changed_lines).toEqual({ value: null, reason: 'not merged yet' });
    expect(a.review_rounds.value).toBe(1);
    expect(a.source).toBe('available');
  });

  it('shows a claimed ticket with no PR yet as building', () => {
    const a = computeTicketActuals(
      facts({
        status: 'progress',
        statuses: [{ at: H(0), status: 'ready' }],
        prs: [],
        pr_links: 0,
        deploys: [],
      }),
      H(1.5),
    );
    expect(a.phases.build).toMatchObject({ state: 'running', hours: 0.5 });
    expect(a.phases.review.state).toBe('not_started');
    expect(a.review_rounds).toEqual({ value: null, reason: 'no PR yet' });
  });

  it('shows an unclaimed Ready ticket as waiting', () => {
    const a = computeTicketActuals(
      facts({
        status: 'ready',
        statuses: [{ at: H(0), status: 'ready' }],
        leads: [],
        prs: [],
        pr_links: 0,
        deploys: [],
      }),
      H(2),
    );
    expect(a.phases.wait).toMatchObject({ state: 'running', hours: 2 });
    expect(a.phases.total.state).toBe('not_started');
    expect(a.parked_hours).toBe(0);
  });
});

describe('DKT-367 counts (FR-005)', () => {
  it('counts review rounds as pushed heads after the PR opened and before the queue, plus one', () => {
    const a = computeTicketActuals(
      facts({
        pushes: [
          { sha: 'aaa', at: H(1.9) }, // before the PR opened
          { sha: 'bbb', at: H(2.5) },
          { sha: 'BBB', at: H(2.6) }, // the same head reported again
          { sha: 'ccc', at: H(3) },
          { sha: 'ddd', at: H(3.8) }, // after queue entry: a conflict fix, not a round
        ],
      }),
      NOW,
    );
    expect(a.review_rounds).toEqual({ value: 3, reason: null });
  });

  it('counts to the merge with a note when queue facts are unavailable', () => {
    const a = computeTicketActuals(
      facts({
        prs: [pr({ opened: 2, merged: 4, additions: null, deletions: null })],
        pushes: [
          { sha: 'bbb', at: H(2.5) },
          { sha: 'ccc', at: H(3.9) },
        ],
      }),
      NOW,
    );
    expect(a.review_rounds).toEqual({
      value: 3,
      reason: 'counted to merge: queue facts unavailable',
    });
  });

  it('falls back to collected PR-head CI heads when no push was reported', () => {
    const a = computeTicketActuals(
      facts({
        pushes: [],
        prs: [
          pr({
            opened: 2,
            merged: 4,
            queue: [q('entered', 3.5)],
            // The head after the queue entry is a conflict fix, not a round.
            ci_heads: [
              { sha: 'h1', at: H(2) },
              { sha: 'h2', at: H(3) },
              { sha: 'H2', at: H(3.1) },
              { sha: 'h3', at: H(3.8) },
            ],
          }),
        ],
      }),
      NOW,
    );
    expect(a.review_rounds).toEqual({ value: 2, reason: 'from CI heads: no push reports' });
    const none = computeTicketActuals(facts({ pushes: [] }), NOW);
    expect(none.review_rounds).toEqual({ value: null, reason: 'no push reports or CI attempts' });
    expect(none.source).toBe('partial');
  });

  it('reports parked and declared-wait time beside elapsed time (FR-013)', () => {
    const a = computeTicketActuals(
      facts({
        leads: [
          { run_id: 'run_a', at: H(1) },
          { run_id: 'run_b', at: H(3) },
        ],
        run_events: [
          runEvent('run.parked', 1.5, { run_id: 'run_a' }),
          runEvent('run.resumed', 2, { run_id: 'run_a' }),
          runEvent('run.parked', 2.5, { run_id: 'run_a' }),
          runEvent('run.ended', 3, { run_id: 'run_a' }),
          // A child run's park is not the ticket's.
          runEvent('run.parked', 3, { run_id: 'run_child' }),
          runEvent('run.activity_declared', 3.5, {
            run_id: 'run_b',
            phase: 'ci',
            due_at: H(3.75),
          }),
          runEvent('run.activity_declared', 3.75, {
            run_id: 'run_b',
            phase: 'implementing',
            due_at: null,
          }),
          // Still parked at Done: counted up to Done.
          runEvent('run.parked', 4.5, { run_id: 'run_b' }),
        ],
      }),
      NOW,
    );
    expect(a.parked_hours).toBe(1.5);
    expect(a.declared_wait_hours).toBe(0.25);
    expect(a.phases.total.hours).toBe(4);
  });

  it('prices cost or names why it is unknown', () => {
    expect(computeTicketActuals(facts(), NOW).cost).toEqual({
      usd: 12.5,
      reason: null,
      unpriced_tokens: 0,
    });
    const off = facts({ usage: { enabled: false, turns: 0, usd: null, unpriced_tokens: 0 } });
    expect(computeTicketActuals(off, NOW).cost).toEqual({
      usd: null,
      reason: 'usage collection is off',
      unpriced_tokens: 0,
    });
    const none = facts({ usage: { enabled: true, turns: 0, usd: null, unpriced_tokens: 0 } });
    expect(computeTicketActuals(none, NOW).cost.reason).toBe('no usage recorded');
    const unpriced = facts({ usage: { enabled: true, turns: 3, usd: null, unpriced_tokens: 900 } });
    expect(computeTicketActuals(unpriced, NOW).cost).toEqual({
      usd: null,
      reason: 'unpriced model',
      unpriced_tokens: 900,
    });
  });
});

describe('DKT-367 bands and size (FR-006, FR-007)', () => {
  it('bands each estimated phase and the total against the estimate', () => {
    const a = computeTicketActuals(facts({ estimate: { build: 2, review: 0.5, land: 0.5 } }), NOW);
    expect(a.phases.build.band).toBe('under'); // 1 of 2: 0.5x
    expect(a.phases.review.band).toBe('over'); // 1.5 of 0.5: 3x
    expect(a.phases.land.band).toBe('on'); // 0.5 of 0.5
    expect(a.phases.total.band).toBe('on'); // 3 of 3
    expect(a.phases.wait.band).toBeNull();
    expect(a.phases.release.band).toBeNull();
  });

  it('puts 0.67 and 1.5 times inside the band', () => {
    expect(accuracyBand(0.67, 1)).toBe('on');
    expect(accuracyBand(0.669, 1)).toBe('under');
    expect(accuracyBand(1.5, 1)).toBe('on');
    expect(accuracyBand(1.501, 1)).toBe('over');
    expect(accuracyBand(0, 0)).toBe('on');
    expect(accuracyBand(0.25, 0)).toBe('over');
    expect(accuracyBand(1, null)).toBe('not_estimated');
  });

  it('reads not estimated on every banded phase without an estimate', () => {
    const a = computeTicketActuals(facts({ estimate: null }), NOW);
    for (const k of ['build', 'review', 'land', 'total'] as const)
      expect(a.phases[k].band).toBe('not_estimated');
    expect(a.bigger_than_intended).toEqual({ flag: false, reasons: [] });
  });

  it('counts a skipped land as zero hours in the total band', () => {
    const a = computeTicketActuals(
      facts({
        prs: [pr({ opened: 2, merged: 4 })],
        estimate: { build: 1, review: 1.5, land: 0.5 },
      }),
      NOW,
    );
    expect(a.phases.land.band).toBeNull();
    expect(a.phases.total.band).toBe('on'); // 1 + 2 of 3
  });

  it('flags bigger than intended over twice the estimate or over 1,500 changed lines', () => {
    const slow = computeTicketActuals(
      facts({ estimate: { build: 0.5, review: 0.5, land: 0.25 } }),
      NOW,
    );
    // 3 h of 1.25 h estimated.
    expect(slow.bigger_than_intended).toEqual({ flag: true, reasons: ['over_twice_estimate'] });
    const exactlyTwice = computeTicketActuals(
      facts({ estimate: { build: 0.5, review: 0.75, land: 0.25 } }),
      NOW,
    );
    expect(exactlyTwice.bigger_than_intended.flag).toBe(false);
    const big = computeTicketActuals(
      facts({
        prs: [
          pr({ opened: 2, merged: 4, queue: [q('entered', 3.5)], additions: 1400, deletions: 101 }),
        ],
      }),
      NOW,
    );
    expect(big.bigger_than_intended).toEqual({ flag: true, reasons: ['over_size_rule'] });
    const atRule = computeTicketActuals(
      facts({
        prs: [
          pr({ opened: 2, merged: 4, queue: [q('entered', 3.5)], additions: 1400, deletions: 100 }),
        ],
      }),
      NOW,
    );
    expect(atRule.bigger_than_intended.flag).toBe(false);
  });

  it('flags a running ticket once its hours so far pass twice the estimate', () => {
    const a = computeTicketActuals(
      facts({
        status: 'progress',
        statuses: [{ at: H(0), status: 'ready' }],
        prs: [],
        pr_links: 0,
        deploys: [],
        estimate: { build: 0.5, review: 0.25, land: 0.25 },
      }),
      H(3.5),
    );
    expect(a.phases.build).toMatchObject({ state: 'running', hours: 2.5 });
    expect(a.bigger_than_intended).toEqual({ flag: true, reasons: ['over_twice_estimate'] });
  });
});
