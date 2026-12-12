// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it } from 'vitest';
import type { EpicCard, WorkResponse } from '@docket/shared';
import { MapLayout } from './MapLayout';

afterEach(cleanup);

const epics = Array.from({ length: 61 }, (_, index) => ({
  id: `GF-${index + 1}`,
  project: 'GF',
  title: `Epic ${index + 1}`,
  type: 'Epic',
  status: 'ready',
  priority: 2,
  epic: null,
  epic_title: null,
  labels: [],
  blocked: false,
  blocked_by: [],
  unblocks: 0,
  archived: false,
  planned_start: null,
  planned_end: null,
  effort: null,
  jira_key: null,
  version: 1,
  updated_at: '2026-12-12T00:00:00.000Z',
  human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
  lead: null,
  children: { total: 0, done: 0, by_status: {}, for_you: 0, queued: 0, blocked: 0 },
})) satisfies EpicCard[];

it('shows a Gameflow-sized epic graph with direct and grouped ticket links', () => {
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
  expect(container.querySelector('[data-pid="GF-1"]')?.getAttribute('data-map-target')).toBe(
    '/items/GF-1?tab=map',
  );
  expect(screen.getByText(/GF-400.*GF-500/)).toBeTruthy();
  expect(screen.getByText(/GF-401.*GF-501/)).toBeTruthy();
  expect(container.querySelectorAll('[data-epic-edge="direct"]')).toHaveLength(22);
  expect(container.querySelectorAll('[data-epic-edge="derived"]')).toHaveLength(1);
});

it('draws the No epic group when an API edge names it', () => {
  const data = {
    epics: [epics[0]],
    items: [],
    epic_links: [
      {
        from: 'no-epic:GF',
        to: 'GF-1',
        derived: true,
        cleared: false,
        ticket_pairs: [{ link_id: 'loose-1', from: 'GF-90', to: 'GF-91', cleared: false }],
      },
    ],
    no_epic: [{ project: 'GF', count: 1 }],
  } as unknown as WorkResponse;
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MapLayout data={data} scoped={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(container.querySelector('[data-pid="no-epic:GF"]')?.getAttribute('data-map-target')).toBe(
    '/projects/GF/no-epic',
  );
});

it('keeps cleared direct links solid and derived links dashed', () => {
  const data = {
    epics: epics.slice(0, 3),
    items: [],
    epic_links: [
      {
        link_id: 'direct-ok',
        from: 'GF-1',
        to: 'GF-2',
        derived: false,
        cleared: true,
        ticket_pairs: [],
      },
      { from: 'GF-2', to: 'GF-3', derived: true, cleared: true, ticket_pairs: [] },
    ],
    no_epic: [],
  } as unknown as WorkResponse;
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MapLayout data={data} scoped={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const direct = container.querySelector<SVGPathElement>('.pm-edge[data-from="GF-1"]');
  const derived = container.querySelector<SVGPathElement>('.pm-edge[data-from="GF-2"]');
  expect(direct?.classList.contains('ok')).toBe(true);
  expect(direct?.classList.contains('derived')).toBe(false);
  expect(derived?.classList.contains('derived')).toBe(true);
});

it('routes cross-project blockers through an out-of-view epic without guessing its status', () => {
  const data = {
    epics: [epics[0]],
    items: [],
    epic_links: [
      {
        from: 'DKT-9',
        to: 'GF-1',
        derived: false,
        cleared: false,
        link_id: 'cross-in',
        ticket_pairs: [],
      },
      {
        from: 'GF-1',
        to: 'DKT-10',
        derived: false,
        cleared: false,
        link_id: 'cross-out',
        ticket_pairs: [],
      },
    ],
    no_epic: [],
  } as unknown as WorkResponse;
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MapLayout data={data} scoped={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(container.querySelectorAll('[data-pid]')).toHaveLength(3);
  expect(container.querySelector('[data-pid="DKT-9"]')?.textContent).toContain(
    'Status outside this view',
  );
  expect(container.querySelector('[data-pid="DKT-10"]')?.textContent).toContain(
    'Status outside this view',
  );
  expect(container.querySelectorAll('[data-epic-edge="direct"]')).toHaveLength(2);
});
