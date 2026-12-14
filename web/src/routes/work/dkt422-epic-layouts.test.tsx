// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpicCard, WorkResponse } from '@docket/shared';
import { EpicListLayout } from './ListLayout';
import { TimelineLayout } from './TimelineLayout';

afterEach(cleanup);
vi.mock('./BurndownCard', () => ({ BurndownCard: () => null }));

const show = (element: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{element}</MemoryRouter>
    </QueryClientProvider>,
  );

const epic = (id: string): EpicCard =>
  ({
    id,
    title: `Epic ${id}`,
    type: 'Epic',
    status: 'progress',
    project: 'STR',
    children: { total: 3, done: 1, by_status: { progress: 2, done: 1 } },
    rollup: { counts: {}, rows: [] },
  }) as unknown as EpicCard;
const noEpic = [
  {
    project: 'STR',
    group: 'no-epic',
    title: 'No epic',
    count: 2,
    rollup: { counts: {}, rows: [] },
  },
] as unknown as WorkResponse['no_epic'];

describe('DKT-422 epic Work layouts', () => {
  it('lists one row per epic and one No epic group without ticket rows', () => {
    const signalEpic = {
      ...epic('STR-6'),
      rollup: {
        counts: {
          question: 1,
          packet: 1,
          owner_step: 0,
          known_gap: 0,
          problem: 1,
          outside_blocker: 0,
          partial_exit: 0,
        },
        rows: [],
      },
      waits_on: [{ epic: 'STR-4', title: 'Dependency', tickets: 1 }],
      headline: {
        verdict: 'waiting',
        verdict_word: 'Waiting',
        text: 'An earlier epic is being built.',
        at_epic: 'STR-4',
      },
    } as EpicCard;
    show(<EpicListLayout epics={[signalEpic, epic('STR-8')]} noEpic={noEpic} />);
    const table = screen.getByRole('table', { name: 'Epics' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByRole('link', { name: /STR-6/ }).getAttribute('href')).toBe(
      '/items/STR-6?tab=map',
    );
    expect(
      within(table)
        .getByRole('link', { name: /No epic/ })
        .getAttribute('href'),
    ).toBe('/projects/STR/no-epic');
    expect(within(table).queryByText('STR-2')).toBeNull();
    const row = within(table).getByRole('row', { name: /STR-6/ });
    expect(within(row).getByText('An earlier epic is being built.')).toBeTruthy();
    expect(within(row).getByText('Waiting')).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: 'Where it stands' })).toBeTruthy();
    expect(within(table).getByRole('row', { name: /No epic/ }).textContent).toContain(
      'Nothing for you',
    );
  });

  it('shows every epic and the No epic group in Timeline, including undated ones', () => {
    show(<TimelineLayout timeline={null} epics={[epic('STR-6'), epic('STR-8')]} noEpic={noEpic} />);
    const grid = screen.getByRole('table', { name: 'Timeline' });
    expect(within(grid).getAllByRole('row')).toHaveLength(4);
    expect(within(grid).getByRole('link', { name: /No epic/ })).toBeTruthy();
    expect(within(grid).queryByText('STR-2')).toBeNull();
  });

  it('announces actual dates when an epic has no planned dates', () => {
    const active = epic('STR-6');
    show(
      <TimelineLayout
        timeline={{
          from: '2026-12-01',
          to: '2026-12-31',
          rows: [
            {
              id: active.id,
              title: active.title,
              type: 'Epic',
              project: 'STR',
              status: 'progress',
              blocked: false,
              planned_start: null,
              planned_end: null,
              dates_set_by: null,
              actual_start: '2026-12-03',
              actual_end: null,
              overdue: false,
              blockers: [],
            },
          ],
          undated: [active.id],
          forecasts: [],
          time_zone: 'UTC',
        }}
        epics={[active]}
      />,
    );
    expect(screen.getByRole('rowheader', { name: /STR-6/ }).parentElement?.textContent).toContain(
      'No planned dates. Actual Dec 3 → now.',
    );
  });
});
