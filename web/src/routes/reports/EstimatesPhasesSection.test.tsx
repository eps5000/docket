// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EstimateTrendsResponse, TicketActuals, TrendMeasures } from '@docket/shared';
import { EstimatesPhasesSection, trendsWindow } from './EstimatesPhasesSection';
import { fetchGf538Postmortem, parseGf538Postmortem, type Gf538Baseline } from './gf538Baseline';
import type { apiClient } from '../../app/queryClient';
import postmortemV4 from './fixtures/gf538-postmortem-v4.txt?raw';

afterEach(cleanup);

const measure = (
  p50: number | null,
  p90 = p50,
  excluded: { reason: string; count: number }[] = [],
) => ({
  source:
    p50 === null
      ? ('unavailable' as const)
      : excluded.length
        ? ('partial' as const)
        : ('available' as const),
  count: p50 === null ? 0 : 2,
  excluded,
  p50,
  p90,
  sum: p50 === null ? null : p50 * 2,
});
const share = (value: number | null, excluded: { reason: string; count: number }[] = []) => ({
  source:
    value === null
      ? ('unavailable' as const)
      : excluded.length
        ? ('partial' as const)
        : ('available' as const),
  count: value === null ? 0 : 2,
  excluded,
  share: value,
});
const measures = (): TrendMeasures => ({
  ticket_time: measure(9),
  time_to_land: measure(4),
  build: measure(1.5, 2.5),
  review: measure(2, 3),
  land: measure(0.5, 1),
  review_rounds: measure(3, 4),
  dequeues: measure(1, 2),
  cost_per_ticket: measure(13, 18),
  actual_over_estimate: measure(1.25, 1.5),
  on_estimate: share(0.5),
  bigger_than_intended: share(0.25),
});
const actuals = (): TicketActuals => {
  const phase = (hours: number) => ({
    state: 'done' as const,
    start: '2026-12-09T00:00:00Z',
    end: '2026-12-09T01:00:00Z',
    hours,
    reason: null,
    band: 'on' as const,
  });
  return {
    source: 'available',
    ended: 'done',
    phases: {
      wait: phase(0.25),
      build: phase(1.5),
      review: phase(2),
      land: phase(0.5),
      release: phase(1),
      total: phase(5.25),
    },
    review_rounds: { value: 3, reason: null },
    dequeues: { value: 1, reason: null },
    changed_lines: { value: 1200, reason: null },
    parked_hours: 0,
    declared_wait_hours: 0,
    cost: { usd: 13, reason: null, unpriced_tokens: 0 },
    bigger_than_intended: { flag: true, reasons: ['over_twice_estimate'] },
  };
};
function response(project = 'DKT'): EstimateTrendsResponse {
  const common = {
    project,
    tickets: 2,
    ticket_ids: [`${project}-1`, `${project}-2`],
    source: 'available' as const,
    excluded_count: 0,
    excluded: [],
    measures: measures(),
  };
  return {
    project,
    start: '2026-12-07T00:00:00Z',
    end: '2026-12-14T00:00:00Z',
    generated_at: '2026-12-10T12:00:00Z',
    weeks: [
      { ...common, week: '2026-12-07' },
      { ...common, week: '2026-11-30', ticket_ids: [], tickets: 0 },
    ],
    projects: [
      {
        ...common,
        measures: { ...measures(), build: measure(4, 6), cost_per_ticket: measure(21, 34) },
      },
    ],
    epics: [
      {
        ...common,
        epic_id: `${project}-99`,
        epic_title: 'Example epic',
        build_hours: 10,
        build_source: 'available',
        build_reason: null,
        planned_tickets: 1,
        midflight_tickets: 1,
        unknown_join_count: 0,
        join_source: 'available',
        estimate_total_hours: 5,
        estimate_source: 'available',
        estimate_excluded: [],
        actual_total_hours: 8,
        actual_source: 'available',
        actual_excluded: [],
        cost_usd: 26,
        cost_source: 'available',
        cost_excluded: [],
      },
    ],
    ticket_rows: [`${project}-1`, `${project}-2`].map((id) => ({
      id,
      title: `Ticket ${id}`,
      project,
      epic_id: `${project}-99`,
      done_at: '2026-12-09T12:00:00Z',
      estimate: { build: 1, review: 1, land: 0.5 },
      actuals: actuals(),
    })),
    baseline: [],
    verdicts: [],
  } as EstimateTrendsResponse;
}
function show(data: EstimateTrendsResponse, gf538?: Gf538Baseline) {
  render(
    <MemoryRouter>
      <EstimatesPhasesSection data={data} gf538={gf538} />
    </MemoryRouter>,
  );
}

describe('Estimates and phases report', () => {
  it('renders every weekly and project measure from the route, including p50/p90 and excluded counts', async () => {
    show(response());
    const week = screen.getByRole('row', { name: /Dec 7.*baseline 12-09\/10/i });
    const project = screen.getByRole('row', { name: /^DKT / });
    for (const value of [
      '2 tickets',
      '1.5 h / 2.5 h',
      '2 h / 3 h',
      '0.5 h / 1 h',
      '3 / 4',
      '1 / 2',
      '$13 / $18',
      '50%',
      '1.25×',
      '25%',
      '0 excluded',
    ]) {
      expect(week.textContent).toContain(value);
    }
    expect(project.textContent).toContain('4 h / 6 h');
    expect(project.textContent).toContain('$21 / $34');
    expect(project.textContent).not.toContain('1.5 h / 2.5 h');
    expect(screen.getByRole('row', { name: /Nov 30/i }).textContent).not.toContain(
      'baseline 12-09/10',
    );
    expect(screen.getAllByText(/p50 \/ p90/).length).toBeGreaterThan(1);
    await userEvent.click(within(week).getByRole('button', { name: /show tickets/i }));
    const tickets = screen.getByRole('region', { name: /Dec 7 tickets/i });
    expect(within(tickets).getByRole('link', { name: 'DKT-1' })).toBeTruthy();
    for (const value of [
      '1 h / 1.5 h',
      '1 h / 2 h',
      '0.5 h / 0.5 h',
      '3',
      '1',
      '1,200',
      '$13',
      'Bigger than intended',
    ]) {
      expect(tickets.textContent).toContain(value);
    }
  });

  it('renders epic totals, planned and mid-flight share, then expands to its tickets', async () => {
    show(response());
    const epic = screen.getByRole('row', { name: /DKT-99 Example epic/ });
    for (const value of ['10 h', '1 planned + 1 mid-flight (50%)', '5 h', '8 h', '$26']) {
      expect(epic.textContent).toContain(value);
    }
    await userEvent.click(within(epic).getByRole('button', { name: /show tickets/i }));
    expect(screen.getByRole('region', { name: /DKT-99 tickets/i }).textContent).toContain('DKT-2');
  });

  it('shows the recorded GF-538 postmortem measures as a baseline row only when in scope', () => {
    const gf = response('GF');
    const parsed = parseGf538Postmortem(postmortemV4);
    expect(parsed).not.toBeNull();
    show(gf, { state: 'available', measures: parsed!, version_no: 4, sha256: 'fixture' });
    const row = screen.getByRole('row', { name: /GF-538.*postmortem baseline/i });
    for (const value of [
      '23.25 h',
      '14.5 h',
      '4 planned + 9 mid-flight (69%)',
      '$354–$621',
      'unknown',
    ]) {
      expect(row.textContent).toContain(value);
    }
    expect(row.textContent).toContain('12 exact-head reviews + 1 delta');
    expect(row.textContent).toContain('2 High, 10 Medium, 35 Low');
    expect(row.textContent).toContain('postmortem-draft.md v4');
    cleanup();
    show(response());
    expect(screen.queryByRole('row', { name: /GF-538.*postmortem baseline/i })).toBeNull();
    cleanup();
    show({ ...gf, start: '2027-01-01T00:00:00Z', end: '2027-01-08T00:00:00Z' });
    expect(screen.queryByRole('row', { name: /GF-538.*postmortem baseline/i })).toBeNull();
  });

  it('keeps the GF-538 row unknown if its recorded postmortem is missing or unparseable', () => {
    const gf = response('GF');
    show(gf, { state: 'unavailable', reason: 'postmortem not recorded' });
    const missing = screen.getByRole('row', { name: /GF-538.*postmortem baseline/i });
    expect(missing.textContent).toContain('unknown (postmortem not recorded)');
    expect(missing.textContent).not.toContain('23.25 h');
    cleanup();
    show(gf, { state: 'unavailable', reason: 'postmortem measures unparseable' });
    expect(screen.getByRole('row', { name: /GF-538.*postmortem baseline/i }).textContent).toContain(
      'unknown (postmortem measures unparseable)',
    );
    expect(
      parseGf538Postmortem(
        '## Measures\n| Measure | Target | GF-538 | Notes |\n| --- | --- | --- | --- |',
      ),
    ).toBeNull();
  });

  it('reads the latest GF-538 document content and handles missing or changed records', async () => {
    const document = {
      name: 'postmortem-draft.md',
      latest: { document_version_id: 'v4', version_no: 4, sha256: 'fixture' },
    };
    const get = vi.fn(async () => ({ item: { documents: [document] } }));
    const content = vi.fn(async () => new Response(postmortemV4));
    const client = {
      'items.get': get,
      'documents.content': content,
    } as unknown as typeof apiClient;
    const available = await fetchGf538Postmortem(client);
    expect(available.state).toBe('available');
    if (available.state === 'available') expect(available.measures.total_tickets).toBe(13);
    expect(content).toHaveBeenCalledWith({ params: { versionId: 'v4' } });
    get.mockResolvedValueOnce({ item: { documents: [] } });
    expect(await fetchGf538Postmortem(client)).toEqual({
      state: 'unavailable',
      reason: 'postmortem not recorded',
    });
    content.mockResolvedValueOnce(new Response('A revised table with no recognizable measures'));
    expect(await fetchGf538Postmortem(client)).toEqual({
      state: 'unavailable',
      reason: 'postmortem measures unparseable',
    });
    content.mockRejectedValueOnce(new Error('network unavailable'));
    expect(await fetchGf538Postmortem(client)).toEqual({
      state: 'unavailable',
      reason: 'postmortem could not load',
    });
  });

  it('shows unknown with join counts when an epic has no known join denominator', () => {
    const data = response();
    data.epics[0]!.planned_tickets = 0;
    data.epics[0]!.midflight_tickets = 0;
    data.epics[0]!.unknown_join_count = 2;
    data.epics[0]!.join_source = 'partial';
    show(data);
    const row = screen.getByRole('row', { name: /DKT-99 Example epic/i });
    expect(row.textContent).toContain('unknown; 2 unknown joins');
    expect(row.textContent).not.toContain('(0%)');
  });

  it('says no closed tickets for an empty result', () => {
    const data = response();
    data.weeks = [];
    data.projects[0]!.tickets = 0;
    data.projects[0]!.ticket_ids = [];
    data.epics = [];
    data.ticket_rows = [];
    show(data);
    expect(screen.getByText(/No closed tickets yet/)).toBeTruthy();
  });

  it('names partial and unavailable measures with their counts and reasons, without substituting zero', () => {
    const data = response();
    data.weeks[0]!.source = 'partial';
    data.weeks[0]!.excluded_count = 1;
    data.weeks[0]!.excluded = [{ reason: 'no PR linked', count: 1 }];
    data.weeks[0]!.measures.build = measure(null, null, [{ reason: 'no PR linked', count: 2 }]);
    data.weeks[0]!.measures.cost_per_ticket = measure(13, 18, [
      { reason: 'usage unavailable', count: 1 },
    ]);
    data.epics[0]!.actual_total_hours = null;
    data.epics[0]!.actual_source = 'unavailable';
    data.epics[0]!.actual_excluded = [{ reason: 'no PR linked', count: 2 }];
    show(data);
    const week = screen.getByRole('row', { name: /Dec 7.*baseline/i });
    expect(week.textContent).toContain('unknown (0 measured; 2 excluded: no PR linked)');
    expect(week.textContent).toContain('partial · 2 measured; 1 excluded: usage unavailable');
    expect(week.textContent).toContain('1 excluded: no PR linked');
    const epic = screen.getByRole('row', { name: /DKT-99 Example epic/i });
    expect(epic.textContent).toContain('unknown (2 excluded: no PR linked)');
  });

  it('clamps the existing window to 26 weeks and now without requesting future time', () => {
    const result = trendsWindow('2025-01-01', '2027-01-01', Date.parse('2026-12-10T12:00:00Z'));
    expect(result.query?.end).toBe('2026-12-10T12:00:00.000Z');
    expect(Date.parse(result.query!.end) - Date.parse(result.query!.start)).toBe(
      26 * 7 * 86_400_000,
    );
    expect(result.note).toMatch(/26 weeks/);
    expect(
      trendsWindow('2027-01-01', '2027-01-02', Date.parse('2026-12-10T12:00:00Z')).query,
    ).toBeNull();
  });
});
