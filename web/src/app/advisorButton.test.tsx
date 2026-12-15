// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createAppQueryClient } from './queryClient';
import { appRoutes } from './router';
import { ShellStateProvider } from './ShellState';

const projects = [
  { key: 'RCP', name: 'Recipes', short_name: 'Recipes', color: '#305b81' },
  { key: 'DOC', name: 'Docket', short_name: 'Docket', color: '#806134' },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  delete document.body.dataset.theme;
});

it('offers projects from the Advisor button on All projects Overview', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      const body =
        path === '/api/bootstrap'
          ? {
              server_version: '0.0.0',
              web_bundle_id: 'bundle-a',
              api_compatibility_version: 1,
              server_time: '2026-12-14T00:00:00Z',
              projects,
              labels: [],
              counts: { for_you: 0, problems: 0, planning: 0, runs: {} },
              settings: { live_window_s: 180, stale_after_s: 900, lease_s: 1800 },
              health: { status: 'ready', checks: {} },
            }
          : { error: { code: 'unavailable', message: 'Not available' } };
      return new Response(JSON.stringify(body), {
        status: path === '/api/bootstrap' ? 200 : 501,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/'] });
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <ShellStateProvider>
        <RouterProvider router={router} />
      </ShellStateProvider>
    </QueryClientProvider>,
  );

  const advisor = await screen.findByRole('button', { name: 'Advisor' });
  await userEvent.setup().click(advisor);
  expect(screen.getByRole('menu', { name: 'Choose a project for Advisor' })).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'Recipes' })).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'Docket' })).toBeTruthy();
});
