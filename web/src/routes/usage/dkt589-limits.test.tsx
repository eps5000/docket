// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../../app/queryClient';
import { UsageCard } from '../overview/UsageCard';
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function card(limits: unknown[]) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
    Response.json(
      String(input).includes('/usage/limits') ? { limits } : { enabled: true, total: { turns: 0 } },
    ),
  );
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <UsageCard scope="all" window="7d" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
it('shows percentage, reset and reading time even without linked turns', async () => {
  card([
    {
      client: 'codex',
      account: 'account 1',
      window_minutes: 10080,
      percent_used: 92,
      read_at: new Date().toISOString(),
      resets_at: new Date(Date.now() + 86400000).toISOString(),
      source: 'session_log',
    },
  ]);
  expect(await screen.findByText('Codex, weekly limit')).toBeTruthy();
  expect(screen.getByText('92% used')).toBeTruthy();
  expect(screen.getByText(/^resets .+ · read .+/)).toBeTruthy();
});
it('shows the unavailable provider and explanation without inventing zero', async () => {
  card([{ client: 'claude-code', percent_used: null }]);
  expect(await screen.findByText('Claude, weekly limit')).toBeTruthy();
  expect(screen.getByText('Not available')).toBeTruthy();
  expect(screen.getByText('Claude doesn’t report it here')).toBeTruthy();
  expect(screen.queryByText('0% used')).toBeNull();
});
it('expires cached usage at reset without a successful refetch', async () => {
  card([
    {
      client: 'codex',
      account: 'account 1',
      window_minutes: 10080,
      percent_used: 73,
      read_at: new Date().toISOString(),
      resets_at: new Date(Date.now() + 600).toISOString(),
      source: 'session_log',
    },
  ]);
  expect(await screen.findByText('73% used')).toBeTruthy();
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  expect(await screen.findByText('Not available', {}, { timeout: 2000 })).toBeTruthy();
  expect(screen.queryByText('73% used')).toBeNull();
});
