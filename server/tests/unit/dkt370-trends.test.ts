import { describe, expect, it } from 'vitest';
import { computeTicketActuals, type TicketFacts } from '../../src/domain/ticket-actuals.js';
import { summarizeTrends, type TrendTicket } from '../../src/domain/estimate-trends.js';

const iso = (week: number, hours: number) =>
  new Date(Date.UTC(2026, 9, 26 + week * 7, 0, 0) + hours * 3_600_000).toISOString();
const NOW = '2026-12-10T12:00:00.000Z';

function ticket(project: string, week: number, n: number, landHours: number): TrendTicket {
  const done = iso(week, 24 + n);
  const start = Date.parse(done) - (landHours + 2) * 3_600_000;
  const h = (hours: number) => new Date(start + hours * 3_600_000).toISOString();
  const id = `${project}-${week}-${n}`;
  const facts: TicketFacts = {
    item_id: id,
    status: 'done',
    statuses: [
      { at: h(-1), status: 'ready' },
      { at: done, status: 'done' },
    ],
    leads: [{ run_id: `run-${id}`, at: h(0) }],
    run_events: [],
    prs: [
      {
        opened_at: h(1),
        merged_at: h(1 + landHours),
        open: false,
        additions: 100,
        deletions: 25,
        queue: [{ kind: 'entered', at: h(2) }],
        ci_heads: null,
      },
    ],
    pr_links: 1,
    pushes: [{ sha: `head-${id}`, at: h(1.25) }],
    deploys: [],
    estimate: { build: 1, review: 1, land: 1 },
    usage: { enabled: true, turns: 1, usd: 10, unpriced_tokens: 0 },
  };
  return {
    id,
    title: id,
    project,
    epic_id: `${project}-EPIC`,
    epic_title: 'Epic',
    type: 'Implementation',
    done_at: done,
    created_at: h(-24),
    joined_at: h(-24),
    claim_at: h(0),
    estimate: facts.estimate,
    actuals: computeTicketActuals(facts, NOW),
  };
}

function sixWeeks() {
  const rows: TrendTicket[] = [];
  for (let week = 0; week < 6; week++)
    for (let n = 0; n < 5; n++) {
      rows.push(ticket('DKT', week, n, week < 4 ? 2 : 3));
      rows.push(ticket('GF', week, n, week < 4 ? 4 : 2));
    }
  return rows;
}

describe('DKT-370 trends on six full UTC weeks', () => {
  it('returns per-project and all-project week rows with percentiles and ticket links', () => {
    const rows = summarizeTrends(sixWeeks(), { start: iso(0, 0), end: NOW }, NOW);
    expect(rows.weeks).toHaveLength(18);
    const last = rows.weeks.find((r) => r.project === 'DKT' && r.week === iso(5, 0))!;
    expect(last.tickets).toBe(5);
    expect(last.ticket_ids).toHaveLength(5);
    expect(rows.ticket_rows).toHaveLength(60);
    expect(
      rows.ticket_rows.find((t) => t.id === last.ticket_ids[0])?.actuals.phases.build.hours,
    ).toBe(1);
    expect(last.measures.build.p50).toBe(1);
    expect(last.measures.review.p50).toBe(1);
    expect(last.measures.land.p50).toBe(2);
    expect(last.measures.land.p90).toBe(2);
    expect(last.measures.review_rounds.p50).toBe(2);
    expect(last.measures.dequeues.sum).toBe(0);
    expect(last.measures.cost_per_ticket.p50).toBe(10);
    expect(last.measures.on_estimate.share).toBe(1);
    expect(last.measures.actual_over_estimate.p50).toBeCloseTo(4 / 3);
    expect(last.measures.bigger_than_intended.share).toBe(0);
    expect(rows.projects.find((r) => r.project === 'all')?.tickets).toBe(60);
  });

  it('computes epic build span and planned versus mid-flight counts from the record', () => {
    const tickets = [ticket('DKT', 4, 0, 2), ticket('DKT', 5, 0, 2)];
    tickets[1]!.joined_at = iso(5, 0);
    const rows = summarizeTrends(tickets, { start: iso(4, 0), end: NOW }, NOW, [
      { id: 'DKT-EPIC', project: 'DKT', title: 'Epic', started_at: iso(4, 0) },
    ]);
    expect(rows.epics[0]).toMatchObject({
      epic_id: 'DKT-EPIC',
      planned_tickets: 1,
      midflight_tickets: 1,
      tickets: 2,
      estimate_total_hours: 6,
      cost_usd: 20,
    });
    expect(rows.epics[0]?.build_hours).toBe(172);
    expect(rows.epics[0]?.actual_total_hours).not.toBeNull();
  });

  it('uses pooled ticket medians for each verdict and shows insufficient cohorts', () => {
    const rows = summarizeTrends(sixWeeks(), { start: iso(0, 0), end: NOW }, NOW);
    expect(rows.verdicts.find((v) => v.project === 'DKT')?.measures.time_to_land.verdict).toBe(
      'slower',
    );
    expect(rows.verdicts.find((v) => v.project === 'GF')?.measures.time_to_land.verdict).toBe(
      'faster',
    );
    expect(rows.verdicts.find((v) => v.project === 'all')?.measures.time_to_land.verdict).toBe(
      'steady',
    );
    const few = summarizeTrends(sixWeeks().slice(0, 4), { start: iso(0, 0), end: NOW }, NOW);
    expect(few.verdicts[0]?.measures.ticket_time.verdict).toBe('not_enough_data');
    expect(few.verdicts[0]?.measures.ticket_time.label).toMatch(/not enough data \(\d+\)/i);
    const unknown = sixWeeks().filter((t) => t.project === 'DKT');
    unknown[0]!.actuals.cost.usd = null;
    unknown[0]!.actuals.cost.reason = 'no usage recorded';
    const withUnknown = summarizeTrends(unknown, { start: iso(0, 0), end: NOW }, NOW);
    expect(withUnknown.projects[0]?.measures.cost_per_ticket).toMatchObject({
      source: 'partial',
      count: 29,
      excluded: [{ reason: 'no usage recorded', count: 1 }],
    });
  });

  it('carries the Dec 9/10 baseline independently of the chosen window', () => {
    const t = ticket('DKT', 6, 0, 2);
    t.done_at = '2026-12-09T12:00:00.000Z';
    const rows = summarizeTrends([t], { start: iso(0, 0), end: iso(1, 0) }, NOW);
    expect(rows.baseline.find((b) => b.project === 'DKT')?.tickets).toBe(1);
    expect(rows.baseline.find((b) => b.project === 'all')?.measures.time_to_land.p50).toBe(2);
    for (const measure of Object.values(rows.baseline.find((b) => b.project === 'DKT')!.measures))
      expect(measure.source).toBe('available');
  });

  it('excludes unknown measures with their reasons instead of treating them as zero', () => {
    const t = ticket('DKT', 5, 0, 2);
    t.actuals.phases.review = {
      state: 'unknown',
      start: null,
      end: null,
      hours: null,
      reason: 'queue facts unavailable',
      band: null,
    };
    t.actuals.cost = { usd: null, reason: 'no usage recorded', unpriced_tokens: 0 };
    const rows = summarizeTrends([t], { start: iso(5, 0), end: NOW }, NOW);
    const m = rows.weeks.find((w) => w.project === 'DKT')!.measures;
    expect(m.review).toMatchObject({
      source: 'unavailable',
      count: 0,
      p50: null,
      excluded: [{ reason: 'queue facts unavailable', count: 1 }],
    });
    expect(m.time_to_land.p50).toBeNull();
    expect(m.cost_per_ticket.excluded).toEqual([{ reason: 'no usage recorded', count: 1 }]);
  });
});
