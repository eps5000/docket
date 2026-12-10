// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { EstimateTrendsResponse } from '@docket/shared';
import { DeliverySpeedView, fullWeekWindow } from './DeliverySpeedCard';

type Verdict = EstimateTrendsResponse['verdicts'][number];
type Measure = Verdict['measures']['ticket_time'];

const measure = (
  recent: number | null,
  before: number | null,
  baseline: number | null,
  verdict: Measure['verdict'],
  label: string,
  recentCount = 8,
  beforeCount = 12,
): Measure => ({
  recent,
  before,
  baseline,
  recent_count: recentCount,
  before_count: beforeCount,
  change_fraction: null,
  verdict,
  label,
});

const verdict = (project: string, sparse = false): Verdict => ({
  project,
  recent_start: '2026-11-23T00:00:00.000Z',
  before_start: '2026-10-26T00:00:00.000Z',
  end: '2026-12-07T00:00:00.000Z',
  measures: {
    ticket_time:
      project === 'all'
        ? measure(4.25, 3, 1.5, 'slower', 'slower (+42%)')
        : project === 'GF'
          ? measure(2.8, 2.2, null, 'slower', 'slower (+27%)')
          : measure(1.6, 1.3, 1.5, 'steady', 'steady (+23%)'),
    time_to_land: measure(1.4, 0.9, 0.9, 'slower', 'slower (+56%)'),
    review_rounds: measure(2.5, 2, 2.6, 'slower', 'slower (+25%)'),
    cost_per_ticket: measure(13, 14, 13, 'steady', 'steady'),
    estimate_accuracy: sparse
      ? measure(0.58, null, null, 'not_enough_data', 'not enough data (3)', 3, 0)
      : measure(0.9, 0.6, null, 'faster', 'faster', 8, 12),
  },
});

afterEach(cleanup);

describe('Overview delivery speed', () => {
  it.each(['DKT', 'all'])('shows all five server verdicts and values for %s scope', (scope) => {
    const data = { verdicts: [verdict('DKT'), verdict('all')] } as EstimateTrendsResponse;
    render(
      <MemoryRouter>
        <DeliverySpeedView data={data} scope={scope} />
      </MemoryRouter>,
    );
    const card = screen.getByTestId('delivery-speed');
    expect(within(card).getByText(/baseline: DKT only/)).toBeTruthy();
    expect(
      within(card).getByRole('heading', {
        name: `Delivery speed · ${scope === 'all' ? 'All projects' : 'DKT'}`,
      }),
    ).toBeTruthy();
    const rows = within(card).getAllByRole('row');
    expect(rows).toHaveLength(6);
    expect(within(rows[1]!).getByText(scope === 'all' ? '4.25 h' : '1.6 h')).toBeTruthy();
    expect(within(rows[1]!).getByText(scope === 'all' ? '3 h' : '1.3 h')).toBeTruthy();
    expect(within(rows[1]!).getByText('1.5 h')).toBeTruthy();
    expect(
      within(rows[1]!).getByText(scope === 'all' ? 'slower (+42%)' : 'steady (+23%)'),
    ).toBeTruthy();
    expect(within(rows[2]!).getByText('slower (+56%)')).toBeTruthy();
    expect(within(rows[3]!).getByText('2.5')).toBeTruthy();
    expect(within(rows[4]!).getAllByText('$13')).toHaveLength(2);
    expect(within(rows[5]!).getByText('90%')).toBeTruthy();
    expect(within(rows[5]!).getByText('not estimated')).toBeTruthy();
    expect(within(rows[5]!).getByText('faster')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Open report' }).getAttribute('href')).toBe(
      scope === 'all' ? '/reports/delivery' : '/reports/delivery?project=DKT',
    );
  });

  it('uses the server not-enough-data label and count below five', () => {
    render(
      <MemoryRouter>
        <DeliverySpeedView
          data={{ verdicts: [verdict('DKT', true)] } as EstimateTrendsResponse}
          scope="DKT"
        />
      </MemoryRouter>,
    );
    const row = screen.getByRole('row', { name: /On estimate/ });
    expect(within(row).getByText('not enough data (3)')).toBeTruthy();
    expect(within(row).getByText('3 tickets')).toBeTruthy();
    expect(within(row).getByText('—')).toBeTruthy();
    expect(within(row).getByText('not estimated')).toBeTruthy();
  });

  it('shows no DKT baseline in another project scope', () => {
    render(
      <MemoryRouter>
        <DeliverySpeedView
          data={{ verdicts: [verdict('GF')] } as EstimateTrendsResponse}
          scope="GF"
        />
      </MemoryRouter>,
    );
    const row = screen.getByRole('row', { name: /On estimate/ });
    expect(within(row).getByText('—')).toBeTruthy();
    expect(within(row).queryByText('not estimated')).toBeNull();
  });

  it('offers project ticket-time and time-to-land comparisons in all-project scope', () => {
    render(
      <MemoryRouter>
        <DeliverySpeedView
          data={
            { verdicts: [verdict('all'), verdict('DKT'), verdict('GF')] } as EstimateTrendsResponse
          }
          scope="all"
        />
      </MemoryRouter>,
    );
    const group = screen.getByText('Ticket time and time to land by project · 2');
    expect(group.closest('details')?.querySelectorAll('li')).toHaveLength(2);
    expect(group.closest('details')?.textContent).toContain('DKT · Ticket time 1.6 h');
    expect(group.closest('details')?.textContent).toContain('GF · Ticket time 2.8 h');
  });

  it('keeps small non-zero times and fractional rounds visible', () => {
    const small = verdict('DKT');
    small.measures.ticket_time.recent = 0.04;
    small.measures.review_rounds.recent = 3.25;
    small.measures.cost_per_ticket.recent = 0.004;
    small.measures.estimate_accuracy.recent = 0.5833;
    render(
      <MemoryRouter>
        <DeliverySpeedView data={{ verdicts: [small] } as EstimateTrendsResponse} scope="DKT" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('row', { name: /Ticket time/ }).textContent).toContain('0.04 h');
    expect(screen.getByRole('row', { name: /Review rounds/ }).textContent).toContain('3.25');
    expect(screen.getByRole('row', { name: /Cost per ticket/ }).textContent).toContain('<$0.01');
    expect(screen.getByRole('row', { name: /On estimate/ }).textContent).toContain('58%');
  });

  it('uses the last six full UTC weeks', () => {
    expect(fullWeekWindow(new Date('2026-12-10T10:00:00.000Z'))).toEqual({
      start: '2026-10-26T00:00:00.000Z',
      end: '2026-12-07T00:00:00.000Z',
    });
  });
});
