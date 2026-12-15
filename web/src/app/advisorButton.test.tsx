// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { queryKeys } from '../lib/api';
import { createAppQueryClient } from './queryClient';
import { appRoutes } from './router';
import { ShellStateProvider } from './ShellState';

const projects = [
  { key: 'RCP', name: 'Recipes', short_name: 'Recipes', color: '#305b81' },
  { key: 'DOC', name: 'Docket', short_name: 'Docket', color: '#806134' },
];
const calls: string[] = [];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  delete document.body.dataset.theme;
  calls.length = 0;
});

function renderAt(
  path: string,
  availableProjects: typeof projects | (() => typeof projects) = projects,
  unread: string[] = [],
  bootstrapGate?: Promise<void>,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      calls.push(path);
      const isBootstrap = path === '/api/bootstrap';
      if (isBootstrap) await bootstrapGate;
      const chatKey = /^\/api\/chats\/ch_a_([A-Z]+)\/status$/.exec(path)?.[1];
      const body = isBootstrap
        ? {
            server_version: '0.0.0',
            web_bundle_id: 'bundle-a',
            api_compatibility_version: 1,
            server_time: '2026-12-14T00:00:00Z',
            projects:
              typeof availableProjects === 'function' ? availableProjects() : availableProjects,
            labels: [],
            counts: { for_you: 0, problems: 0, planning: 0, runs: {} },
            settings: { live_window_s: 180, stale_after_s: 900, lease_s: 1800 },
            health: { status: 'ready', checks: {} },
          }
        : chatKey
          ? { unread_count: unread.includes(chatKey) ? 1 : 0 }
          : { error: { code: 'unavailable', message: 'Not available' } };
      return new Response(JSON.stringify(body), {
        status: isBootstrap || chatKey ? 200 : 501,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const queryClient = createAppQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <ShellStateProvider>
        <RouterProvider router={router} />
      </ShellStateProvider>
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

it('offers projects from the Advisor button on All projects Overview', async () => {
  renderAt('/');

  const advisor = await screen.findByRole('button', { name: 'Advisor' });
  await userEvent.setup().click(advisor);
  expect(screen.getByRole('menu', { name: 'Choose a project for Advisor' })).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'Recipes' })).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'Docket' })).toBeTruthy();
});

it.each(['/review/RCP-1', '/labels/RCP/urgent', '/work'])(
  'offers the projects on %s when All projects is selected',
  async (path) => {
    renderAt(path);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Advisor' }));
    expect(screen.getByRole('menu', { name: 'Choose a project for Advisor' })).toBeTruthy();
  },
);

it('marks unread projects in words, supports keyboard navigation, and opens the chosen Advisor', async () => {
  const user = userEvent.setup();
  renderAt('/', projects, ['DOC']);
  await waitFor(() => expect(calls).toContain('/api/chats/ch_a_DOC/status'));
  const advisor = await screen.findByRole('button', { name: /Advisor/ });
  await waitFor(() => expect(advisor.querySelector('.sr')?.textContent).toBe(' (new reply)'));
  await user.click(advisor);
  const menu = screen.getByRole('menu', { name: 'Choose a project for Advisor' });
  const recipes = within(menu).getByRole('menuitem', { name: 'Recipes' });
  const docket = within(menu).getByRole('menuitem', { name: /Docket.*new reply/ });
  expect(document.activeElement).toBe(recipes);
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(docket);
  await user.keyboard('{Escape}');
  expect(document.activeElement).toBe(advisor);
  expect(screen.queryByRole('menu', { name: 'Choose a project for Advisor' })).toBeNull();
  await user.click(advisor);
  await user.click(
    within(screen.getByRole('menu')).getByRole('menuitem', { name: /Docket.*new reply/ }),
  );
  expect(await screen.findByRole('complementary', { name: 'Advisor · DOC' })).toBeTruthy();
  await waitFor(() => expect(sessionStorage.getItem('docket.scope')).toBe('DOC'));
});

it('opens directly with one project and says why it cannot open with none', async () => {
  const user = userEvent.setup();
  renderAt('/', projects.slice(0, 1));
  await user.click(await screen.findByRole('button', { name: 'Advisor' }));
  expect(await screen.findByRole('complementary', { name: 'Advisor · RCP' })).toBeTruthy();
  cleanup();
  sessionStorage.clear();
  renderAt('/', []);
  await user.click(await screen.findByRole('button', { name: 'Advisor' }));
  expect(screen.getByText('Advisor needs a project first.').getAttribute('role')).toBe('status');
  expect(screen.queryByRole('menu', { name: 'Choose a project for Advisor' })).toBeNull();
});

it('keeps the direct project behavior when the address names a project', async () => {
  const user = userEvent.setup();
  renderAt('/projects/RCP/decisions');
  await user.click(await screen.findByRole('button', { name: 'Advisor' }));
  expect(await screen.findByRole('complementary', { name: 'Advisor · RCP' })).toBeTruthy();
  expect(screen.queryByRole('menu', { name: 'Choose a project for Advisor' })).toBeNull();
});

it('does not say a project is missing while bootstrap is still loading', async () => {
  let releaseBootstrap!: () => void;
  const bootstrapGate = new Promise<void>((resolve) => {
    releaseBootstrap = resolve;
  });
  renderAt('/', projects, [], bootstrapGate);
  const user = userEvent.setup();
  const advisor = screen.getByRole('button', { name: 'Advisor' });
  await user.click(advisor);
  expect(screen.queryByText('Advisor needs a project first.')).toBeNull();
  releaseBootstrap();
  expect(await screen.findByRole('button', { name: 'More to create' })).toBeTruthy();
});

it('clears the no-project message when projects arrive', async () => {
  let currentProjects: typeof projects = [];
  const { queryClient } = renderAt('/', () => currentProjects);
  const user = userEvent.setup();
  await screen.findByRole('button', { name: '+ New project' });
  const advisor = screen.getByRole('button', { name: 'Advisor' });
  await user.click(advisor);
  expect(screen.getByText('Advisor needs a project first.')).toBeTruthy();
  currentProjects = projects;
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap() });
  });
  await waitFor(() => expect(screen.queryByText('Advisor needs a project first.')).toBeNull());
});

it('dismisses the no-project message with a second click, Escape, and an outside click', async () => {
  renderAt('/', []);
  const user = userEvent.setup();
  await screen.findByRole('button', { name: '+ New project' });
  const advisor = screen.getByRole('button', { name: 'Advisor' });
  await user.click(advisor);
  expect(screen.getByText('Advisor needs a project first.')).toBeTruthy();
  await user.click(advisor);
  expect(screen.queryByText('Advisor needs a project first.')).toBeNull();
  await user.click(advisor);
  await user.keyboard('{Escape}');
  expect(screen.queryByText('Advisor needs a project first.')).toBeNull();
  expect(document.activeElement).toBe(advisor);
  await user.click(advisor);
  await user.click(screen.getByRole('button', { name: /Search or jump to/ }));
  expect(screen.queryByText('Advisor needs a project first.')).toBeNull();
});
