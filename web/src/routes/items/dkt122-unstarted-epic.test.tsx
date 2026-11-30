// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { ItemHeader } from './ItemHeader';

afterEach(cleanup);

it('shows the unstarted active epic warning and links the affected children', () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const data = {
    item: {
      id: 'TST-1',
      type: 'Epic',
      status: 'ready',
      title: 'Synthetic epic',
      project: 'TST',
      version: 1,
      archived: false,
      labels: [],
      priority: 2,
      blocked: false,
      blocked_by: [],
      human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
      lead: null,
      runs: [],
    },
    children: [],
    unstarted_active_epic: { active_children: 2, child_ids: ['TST-2', 'TST-3'] },
  } as unknown as ItemDetailResponse;
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <div className="tl">
          <ItemHeader id="TST-1" data={data} />
        </div>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(
    screen.getByText(/Epic has not started, but 2 child tickets have active or parked work/),
  ).toBeTruthy();
  expect(screen.getByRole('link', { name: 'TST-2' }).getAttribute('href')).toBe('/items/TST-2');
  expect(screen.getByRole('link', { name: 'TST-3' }).getAttribute('href')).toBe('/items/TST-3');
});
