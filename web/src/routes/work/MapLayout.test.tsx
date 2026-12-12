// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it } from 'vitest';
import type { EpicCard, WorkResponse } from '@docket/shared';
import { MapLayout } from './MapLayout';

afterEach(cleanup);

it('shows a Gameflow-sized epic graph with direct and grouped ticket links', () => {
  const epics = Array.from({ length: 61 }, (_, index) => ({
    id: `GF-${index + 1}`,
    project: 'GF',
    title: `Epic ${index + 1}`,
    type: 'Epic',
    status: 'ready',
    blocked: false,
    blocked_by: [],
    human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
    lead: null,
  })) as EpicCard[];
  const direct = Array.from({ length: 22 }, (_, index) => ({
    from: `GF-${index + 1}`,
    to: `GF-${index + 2}`,
    derived: false,
    cleared: false,
    link_id: `direct-${index}`,
    ticket_pairs: [],
  }));
  const derived = {
    from: 'GF-40',
    to: 'GF-50',
    derived: true,
    cleared: false,
    ticket_pairs: [
      { link_id: 'ticket-1', from: 'GF-400', to: 'GF-500', cleared: false },
      { link_id: 'ticket-2', from: 'GF-401', to: 'GF-501', cleared: false },
    ],
  };
  const data = {
    epics,
    items: [
      {
        id: 'GF-400',
        type: 'Implementation',
        title: 'A ticket',
        status: 'done',
        human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
        lead: null,
        blocked: false,
        blocked_by: [],
      },
    ],
    links: [],
    outside: [],
    epic_links: [...direct, derived],
    no_epic: [],
  } as unknown as WorkResponse;
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MapLayout data={data} scoped={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(container.querySelectorAll('[data-pid]')).toHaveLength(61);
  expect(container.querySelector('[data-pid="GF-400"]')).toBeNull();
  expect(container.querySelector('[data-pid="GF-1"]')).toHaveAttribute(
    'data-map-target',
    '/items/GF-1?tab=map',
  );
  expect(screen.getByText(/GF-400.*GF-500/)).toBeTruthy();
  expect(screen.getByText(/GF-401.*GF-501/)).toBeTruthy();
  expect(container.querySelectorAll('[data-epic-edge="direct"]')).toHaveLength(22);
  expect(container.querySelectorAll('[data-epic-edge="derived"]')).toHaveLength(1);
});
