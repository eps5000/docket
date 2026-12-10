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

  it('uses nearest-rank percentiles and half-open Monday boundaries', () => {
    const tickets = [1, 2, 3, 4, 9].map((hours, n) => ticket('DKT', 5, n, hours));
    tickets[0]!.done_at = iso(5, 0); // Monday 00:00 belongs to this week.
    const atEnd = ticket('DKT', 6, 0, 100);
    atEnd.done_at = iso(6, 0); // End is exclusive.
    const rows = summarizeTrends([...tickets, atEnd], { start: iso(5, 0), end: iso(6, 0) }, NOW);
    const week = rows.weeks.find((r) => r.project === 'DKT')!;
    expect(week.week).toBe(iso(5, 0));
    expect(week.tickets).toBe(5);
    expect(week.measures.land).toMatchObject({ p50: 2, p90: 8, count: 5 });
    expect(rows.ticket_rows.map((r) => r.id)).not.toContain(atEnd.id);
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

  it('omits split and archived tickets from the epic join count', () => {
    const tickets = [0, 1, 2, 3].map((n) => ticket('DKT', 5, n, 2));
    for (const t of tickets) t.joined_at = iso(5, 1);
    tickets[2]!.split_from = 'DKT-ORIGIN';
    tickets[3]!.archived_at = iso(5, 2);
    const rows = summarizeTrends(tickets, { start: iso(5, 0), end: NOW }, NOW, [
      { id: 'DKT-EPIC', project: 'DKT', title: 'Epic', started_at: iso(5, 0) },
    ]);
    expect(rows.epics[0]).toMatchObject({
      tickets: 4,
      planned_tickets: 0,
      midflight_tickets: 2,
      unknown_join_count: 0,
    });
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

  it('treats exactly 25 percent as a change, 24 percent as steady, and requires five usable tickets per period', () => {
    const cohort = (recentCost: number) => {
      const tickets = sixWeeks().filter((t) => t.project === 'DKT');
      for (const t of tickets)
        t.actuals.cost.usd = Number(t.id.split('-')[1]) < 4 ? 100 : recentCost;
      return tickets;
    };
    const query = { start: iso(0, 0), end: NOW };
    const atThreshold = summarizeTrends(cohort(125), query, NOW);
    expect(atThreshold.verdicts[0]?.measures.cost_per_ticket).toMatchObject({
      before: 100,
      recent: 125,
      change_fraction: 0.25,
      verdict: 'slower',
    });
    expect(
      summarizeTrends(cohort(124), query, NOW).verdicts[0]?.measures.cost_per_ticket.verdict,
    ).toBe('steady');
    expect(
      summarizeTrends(cohort(75), query, NOW).verdicts[0]?.measures.cost_per_ticket.verdict,
    ).toBe('faster');
    expect(
      summarizeTrends(cohort(76), query, NOW).verdicts[0]?.measures.cost_per_ticket.verdict,
    ).toBe('steady');
    const limited = cohort(125).filter(
      (t) => (t.id.startsWith('DKT-0-') && t.id !== 'DKT-0-0') || t.id === 'DKT-4-0',
    );
    // Five closed in the before period and one in recent; the count is ticket-level.
    limited.push(ticket('DKT', 1, 0, 2));
    const result = summarizeTrends(limited, query, NOW).verdicts[0]!.measures.cost_per_ticket;
    expect(result).toMatchObject({ before_count: 5, recent_count: 1, verdict: 'not_enough_data' });
    expect(result.label).toBe('not enough data (1)');
    const fiveEach = [
      ...cohort(125)
        .filter((t) => t.id.startsWith('DKT-0-'))
        .slice(0, 5),
      ...cohort(125)
        .filter((t) => t.id.startsWith('DKT-4-'))
        .slice(0, 5),
    ];
    expect(
      summarizeTrends(fiveEach, query, NOW).verdicts[0]?.measures.cost_per_ticket.verdict,
    ).toBe('slower');
    fiveEach[9]!.actuals.cost.usd = null;
    fiveEach[9]!.actuals.cost.reason = 'no usage recorded';
    expect(
      summarizeTrends(fiveEach, query, NOW).verdicts[0]?.measures.cost_per_ticket,
    ).toMatchObject({ before_count: 5, recent_count: 4, verdict: 'not_enough_data' });
  });

  it('calls a 25 percent drop in on-estimate share slower', () => {
    const tickets = [0, 1, 2, 3, 4].flatMap((n) => [
      ticket('DKT', 0, n, 2),
      ticket('DKT', 4, n, 2),
    ]);
    for (const t of tickets) {
      const recent = t.id.startsWith('DKT-4-');
      const n = Number(t.id.split('-')[2]);
      t.actuals.phases.total.band = n < (recent ? 3 : 4) ? 'on' : 'over';
    }
    expect(
      summarizeTrends(tickets, { start: iso(0, 0), end: NOW }, NOW).verdicts[0]?.measures
        .estimate_accuracy,
    ).toMatchObject({
      before: 0.8,
      recent: 0.6,
      verdict: 'slower',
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
