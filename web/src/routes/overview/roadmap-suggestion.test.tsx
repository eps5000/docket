// @vitest-environment jsdom
/**
 * Overview's roadmap row (DKT-301, FR-005; UI_SPEC §6.1): the one advisory
 * "next to start" suggestion, linked, or an explicit none. It is advice, not
 * an owner action: it adds no owner-action count, no sidebar badge, no red or
 * alert styling, and appears only when the server sent the field.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NEXT_TO_START_NONE, ownerNeedsYouCount, type NeedsYouResponse } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { appRoutes } from '../../app/router';
import { ShellStateProvider } from '../../app/ShellState';
import { toasts } from '../../lib/undo';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const quiet = (over: Partial<NeedsYouResponse> = {}): NeedsYouResponse => ({
  for_you_now: [],
  problems: [],
  deferred: [],
  planning_queue: [],
  agent_counts: {},
  owner_actions: [],
  handled_by_others: [],
  ...over,
});

const oneAction: NonNullable<NeedsYouResponse['owner_actions']> = [
  {
    id: 'ticket:RCP-1',
    kind: 'review',
    reason: 'Current human review packet',
    action_text: 'Review RCP-1: 2 personal review steps. Approve, request changes, or defer.',
    sources: ['pkt_1'],
    target: '/items/RCP-1',
    item_id: 'RCP-1',
  },
];

let needs: NeedsYouResponse;

beforeEach(() => {
  needs = quiet();
  sessionStorage.clear();
  localStorage.clear();
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const route = String(url).split('?')[0]!;
      if (route === '/api/bootstrap') {
        return json(200, {
          server_version: '0.0.0',
          server_time: '2026-12-08T00:00:00.000Z',
          projects: [
            {
              key: 'RCP',
              name: 'Recipe App',
              short_name: 'Recipe App',
              color: '#336699',
              default_satisfied_when: 'done',
              version: 1,
              created_by: null,
            },
          ],
          labels: [],
          counts: { for_you: 0, problems: 0, planning: 0, runs: {} },
          settings: { live_window_s: 180, stale_after_s: 900, lease_s: 1800, undo_window_s: 30 },
          health: { status: 'ready', checks: {} },
        });
      }
      if (route === '/api/needs-you') return json(200, needs);
      if (route === '/api/agents' || route === '/api/workspaces') return json(200, { rows: [] });
      return json(404, { error: { code: 'not_found', message: `No ${route}` } });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderOverview() {
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/'] });
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <ShellStateProvider>
        <RouterProvider router={router} />
      </ShellStateProvider>
    </QueryClientProvider>,
  );
}

const advice = async () => {
  await screen.findByRole('heading', { level: 2, name: /^Needs you/ });
  return document.querySelector('[data-roadmap-advice]') as HTMLElement | null;
};
const navBadge = () => document.querySelector('[data-nav="overview"] .badge');

describe('Overview roadmap suggestion row', () => {
  it('links the suggested epic, with its global rank and reason', async () => {
    needs = quiet({ next_to_start: { id: 'DKT-3', rank: 5, reason: 'needs a producer' } });
    renderOverview();
    const row = await advice();
    expect(row?.getAttribute('data-roadmap-advice')).toBe('suggestion');
    expect(row?.textContent).toBe('Next to startDKT-3 · rank 5 · needs a producer');
    const link = row!.querySelector('a')!;
    expect(link.textContent).toBe('DKT-3');
    expect(link.getAttribute('href')).toBe('/items/DKT-3');
  });

  it('says none outright when no committed epic needs a producer', async () => {
    needs = quiet({ next_to_start: null });
    renderOverview();
    const row = await advice();
    expect(row?.getAttribute('data-roadmap-advice')).toBe('none');
    expect(row?.textContent).toContain('None.');
    expect(row?.textContent).toContain(NEXT_TO_START_NONE);
    expect(row?.querySelector('a')).toBeNull();
  });

  it('is absent when the server sent no field (an older server)', async () => {
    renderOverview();
    expect(await advice()).toBeNull();
  });

  it('adds no owner-action count, badge or alert styling beside zero actions', async () => {
    needs = quiet({ next_to_start: { id: 'DKT-3', rank: 5, reason: 'needs a producer' } });
    renderOverview();
    const row = (await advice())!;
    expect(ownerNeedsYouCount(needs)).toBe(0);
    expect(document.querySelector('[data-needs-you-count]')).toBeNull();
    expect(navBadge()).toBeNull();
    expect(row.querySelector('.badge, .pill, .chip, [role="alert"], [role="status"]')).toBeNull();
    expect(row.closest('[role="alert"]')).toBeNull();
    expect(row.className).not.toMatch(/red|danger|err|warn|alert/);
    expect(document.getElementById('needs-you')?.textContent).not.toContain('DKT-3');
    expect(screen.getByText('Nothing needs you')).toBeTruthy();
  });

  it('leaves the owner count at the real actions, with the suggestion present', async () => {
    needs = quiet({
      owner_actions: oneAction,
      next_to_start: { id: 'DKT-3', rank: 5, reason: 'needs a producer' },
    });
    renderOverview();
    expect(await advice()).not.toBeNull();
    expect(await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' })).toBeTruthy();
    expect(
      document.querySelector('[data-needs-you-count]')?.getAttribute('data-needs-you-count'),
    ).toBe('1');
    expect(navBadge()?.textContent).toContain('1');
  });
});
