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
    show(<EpicListLayout epics={[epic('STR-6'), epic('STR-8')]} noEpic={noEpic} />);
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
  });

  it('shows every epic and the No epic group in Timeline, including undated ones', () => {
    show(<TimelineLayout timeline={null} epics={[epic('STR-6'), epic('STR-8')]} noEpic={noEpic} />);
    const grid = screen.getByRole('table', { name: 'Timeline' });
    expect(within(grid).getAllByRole('row')).toHaveLength(4);
    expect(within(grid).getByRole('link', { name: /No epic/ })).toBeTruthy();
    expect(within(grid).queryByText('STR-2')).toBeNull();
  });
});
