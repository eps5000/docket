// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { ItemDetailResponse, PhaseActual, TicketActuals } from '@docket/shared';
import { DatesSection } from './DatesSection';

type Item = ItemDetailResponse['item'];

afterEach(cleanup);

function renderWith(fields: Partial<Item>) {
  const data = {
    item: { id: 'TST-1', planned_start: null, planned_end: null, effort: null, ...fields },
  } as unknown as ItemDetailResponse;
  render(
    <MemoryRouter>
      <DatesSection data={data} />
    </MemoryRouter>,
  );
}

describe('Dates and effort estimate line (DKT-365)', () => {
  it('shows no estimate row when none is set', () => {
    renderWith({});
    expect(screen.queryByText('Estimate')).toBeNull();
  });

  it('shows the estimate in one line with who set it', () => {
    renderWith({
      estimate: {
        build: 0.75,
        review: 0.5,
        land: 0.25,
        set_by: 'dkt-359-planner',
        set_at: '2026-12-10T04:00:00.000Z',
        baseline: null,
      },
    });
    expect(screen.getByText('Estimate')).toBeTruthy();
    expect(screen.getByText('build 0.75 h · review 0.5 h · land 0.25 h')).toBeTruthy();
    expect(screen.getByText(/^set by dkt-359-planner, /)).toBeTruthy();
  });

  it('keeps the baseline and shows the re-estimate beside it', () => {
    renderWith({
      estimate: {
        build: 0.75,
        review: 1,
        land: 0.25,
        set_by: 'dkt-359-producer',
        set_at: '2026-12-11T04:00:00.000Z',
        baseline: { build: 0.75, review: 0.5, land: 0.25 },
      },
    });
    expect(screen.getByText('build 0.75 h · review 0.5 h · land 0.25 h')).toBeTruthy();
    expect(screen.getByText(/^re-estimated by dkt-359-producer, .*: review 1 h$/)).toBeTruthy();
  });
});

const done = (start: string, end: string, hours: number, band: PhaseActual['band'] = null) => ({
  state: 'done' as const,
  start,
  end,
  hours,
  reason: null,
  band,
});
const idle = {
  state: 'not_started' as const,
  start: null,
  end: null,
  hours: null,
  reason: null,
  band: null,
};
const T = '2026-12-10T04:00:00.000Z';

function actuals(over: Partial<TicketActuals> = {}): TicketActuals {
  return {
    source: 'available',
    ended: 'done',
    phases: {
      wait: done(T, T, 0.5),
      build: done(T, T, 0.7, 'on'),
      review: done(T, T, 0.6, 'on'),
      land: done(T, T, 0.3, 'on'),
      release: done(T, T, 0.2),
      total: done(T, T, 1.8, 'on'),
    },
    review_rounds: { value: 2, reason: null },
    dequeues: { value: 0, reason: null },
    changed_lines: { value: 480, reason: null },
    parked_hours: 0,
    declared_wait_hours: 0.25,
    cost: { usd: 14.48, reason: null, unpriced_tokens: 0 },
    bigger_than_intended: { flag: false, reasons: [] },
    ...over,
  };
}

function renderActuals(a: TicketActuals | undefined) {
  const data = {
    item: { id: 'TST-1', planned_start: null, planned_end: null, effort: null },
    actuals: a,
  } as unknown as ItemDetailResponse;
  render(
    <MemoryRouter>
      <DatesSection data={data} />
    </MemoryRouter>,
  );
}

describe('Dates and effort actual line (DKT-367)', () => {
  it('shows each phase with its band, counts, size, cost and waits', () => {
    renderActuals(actuals());
    expect(screen.getByText('Actual')).toBeTruthy();
    expect(
      screen.getByText(
        'wait 0.5 h · build 0.7 h (on) · review 0.6 h (on, 2 rounds) · land 0.3 h (on, 0 dequeues)',
      ),
    ).toBeTruthy();
    expect(screen.getByText('release 0.2 h · total 1.8 h (on) · 480 lines · $14.48')).toBeTruthy();
    expect(screen.getByText('Parked 0 h · declared waits 0.3 h')).toBeTruthy();
  });

  it('names each unknown with its reason and never shows it as zero', () => {
    renderActuals(
      actuals({
        source: 'partial',
        phases: {
          ...actuals().phases,
          review: { ...idle, state: 'unknown', reason: 'queue facts unavailable' },
          land: { ...idle, state: 'unknown', reason: 'queue facts unavailable' },
          release: { ...done(T, T, 0.2), reason: 'deploy time unknown: ended at Done' },
        },
        review_rounds: { value: 3, reason: 'counted to merge: queue facts unavailable' },
        dequeues: { value: null, reason: 'queue facts unavailable' },
        changed_lines: { value: null, reason: 'changed lines not collected' },
        cost: { usd: null, reason: 'usage collection is off', unpriced_tokens: 0 },
      }),
    );
    expect(
      screen.getByText(
        'wait 0.5 h · build 0.7 h (on) · review unknown (queue facts unavailable) · land unknown (queue facts unavailable)',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'release 0.2 h (deploy time unknown: ended at Done) · total 1.8 h (on) · lines unknown (changed lines not collected) · cost unknown (usage collection is off)',
      ),
    ).toBeTruthy();
  });

  it('shows actuals so far before Done, with the open phase running', () => {
    renderActuals(
      actuals({
        ended: null,
        phases: {
          wait: done(T, T, 0.5),
          build: done(T, T, 0.7, 'on'),
          review: { ...idle, state: 'running', start: T, hours: 1.25 },
          land: idle,
          release: idle,
          total: { ...idle, state: 'running', start: T, hours: 1.95 },
        },
        review_rounds: { value: 1, reason: null },
        dequeues: { value: null, reason: null },
        changed_lines: { value: null, reason: 'not merged yet' },
        bigger_than_intended: { flag: true, reasons: ['over_twice_estimate'] },
      }),
    );
    expect(
      screen.getByText('wait 0.5 h · build 0.7 h (on) · review 1.3 h (running, 1 round)'),
    ).toBeTruthy();
    expect(screen.getByText('total 2 h (running) · $14.48')).toBeTruthy();
    expect(
      screen.getByText(
        'Parked 0 h · declared waits 0.3 h · Bigger than intended (over twice the estimate)',
      ),
    ).toBeTruthy();
  });

  it('reads not estimated once, and shows no row before any phase starts', () => {
    renderActuals(
      actuals({
        phases: {
          ...actuals().phases,
          build: done(T, T, 0.7, 'not_estimated'),
          total: done(T, T, 1.8, 'not_estimated'),
        },
      }),
    );
    expect(screen.getByText(/total 1\.8 h \(not estimated\)/)).toBeTruthy();
    expect(screen.getByText(/build 0\.7 h · review/)).toBeTruthy();
    cleanup();
    const none = actuals();
    for (const k of Object.keys(none.phases) as (keyof TicketActuals['phases'])[])
      none.phases[k] = idle;
    renderActuals(none);
    expect(screen.queryByText('Actual')).toBeNull();
  });
});
