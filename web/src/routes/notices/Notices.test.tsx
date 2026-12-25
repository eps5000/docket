// @vitest-environment jsdom
import type { NoticeEvidence } from '@docket/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter, useRoutes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { NoticeLines } from '../overview/NoticeLines';
import { shellRoutes } from '../../app/router';
import { apiClient } from '../../app/queryClient';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function Page() {
  return useRoutes(shellRoutes.filter((r) => r.path === 'notices'));
}
const at = Date.parse('2026-12-12T18:00Z');
const start = new Date(at).toISOString();
const base = {
  id: 'first',
  check: 'usage',
  state: 'busy',
  kind: 'expected',
  reason: 'more_work',
  role: null,
  subject: 'usage',
  started_at: start,
  observed_at: start,
  last_seen_at: start,
  ended_at: null,
  version: 1,
  acknowledged_at: null,
  acknowledged_by: null,
  bug_id: null,
  useful: null,
} as const;
function open(path = '/notices') {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Page />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
it('opens history, breaks the token line at a missing quarter and saves either answer at the displayed version', async () => {
  let notice = { ...base, version: 1, useful: null as boolean | null };
  const detail: NoticeEvidence = {
    usage: [
      [at, 0, 4],
      [at + 900000, 2, 4],
      [at + 2700000, 6, 4],
      [at + 3600000, 8, 4],
    ],
  };
  vi.spyOn(apiClient, 'notices.list').mockImplementation(async () => ({
    notices: [notice],
    next_cursor: null,
  }));
  vi.spyOn(apiClient, 'notices.read').mockImplementation(async () => ({
    notice: { ...notice, detail },
  }));
  const save = vi.spyOn(apiClient, 'notices.useful').mockImplementation(async ({ body }) => {
    notice = { ...notice, version: notice.version + 1, useful: body.useful };
    return { notice } as Awaited<ReturnType<(typeof apiClient)['notices.useful']>>;
  });
  open();
  fireEvent.click(await screen.findByRole('button', { expanded: false }));
  const chart = await screen.findByRole('img', { name: 'Tokens used in the last 3 hours' });
  expect(chart.querySelector('path')?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
  const table = screen.getByRole('table', {
    name: 'Tokens used in the last 3 hours',
    hidden: true,
  });
  expect(table.querySelectorAll('tbody tr')).toHaveLength(5);
  expect(table.querySelector('tbody td')?.textContent).toBe('0');
  expect(table.querySelectorAll('tbody tr')[2]?.textContent).toContain('Unavailable');
  for (const [i, name] of ['Useful', 'Not useful'].entries()) {
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(screen.getByRole('button', { name, pressed: true })).toBeTruthy());
    expect(save).toHaveBeenNthCalledWith(
      i + 1,
      expect.objectContaining({
        params: { id: 'first' },
        body: expect.objectContaining({ expected_version: i + 1, useful: i === 0 }),
      }),
    );
  }
});
it('pages past tied starts without duplicating the deep link or turning unknown fields into zero', async () => {
  const later = { ...base, id: 'second', ended_at: start, acknowledged_at: start, bug_id: '' };
  const list = vi
    .spyOn(apiClient, 'notices.list')
    .mockResolvedValueOnce({ notices: [base], next_cursor: base.id })
    .mockResolvedValueOnce({ notices: [later], next_cursor: null });
  vi.spyOn(apiClient, 'notices.read').mockResolvedValue({ notice: later });
  open('/notices?notice=second');
  const more = await screen.findByRole('button', { name: 'Load more' });
  expect(await screen.findByText('lasted 0 min')).toBeTruthy();
  expect(screen.getAllByText('Unknown')).toHaveLength(2);
  expect(screen.getByText('No bug')).toBeTruthy();
  fireEvent.click(more);
  await waitFor(() => expect(screen.queryByText('Load more')).toBeNull());
  expect(list).toHaveBeenLastCalledWith({ query: { scope: 'all', limit: 50, cursor: base.id } });
  expect(screen.getAllByRole('button', { expanded: true })).toHaveLength(1);
  expect(screen.getAllByRole('button', { expanded: false })).toHaveLength(1);
});

it.each([
  ['off', 'Notices are unavailable while usage tracking is off.'],
  ['ok', 'No notices yet.'],
] as const)('distinguishes %s from an empty history', async (state, text) => {
  vi.spyOn(apiClient, 'notices.list').mockResolvedValue({
    notices: [],
    next_cursor: null,
    health: { state, checked_at: null, attempted_at: null },
  });
  open();
  expect(await screen.findByText(text)).toBeTruthy();
});
it('labels the limit threshold separately from the typical comparison', async () => {
  const detail: NoticeEvidence = {
    at,
    usage: [[at, 12, 8]],
    typical: [1, 1, 2, 5],
    limits: [
      {
        provider: 'codex',
        account: 1,
        minutes: 10080,
        series: [[at, 20, null]],
        rise: 8,
        busy: 4,
        reset: null,
        full: null,
      },
    ],
  };
  vi.spyOn(apiClient, 'notices.list').mockResolvedValue({ notices: [base], next_cursor: null });
  vi.spyOn(apiClient, 'notices.read').mockResolvedValue({ notice: { ...base, detail } });
  open('/notices?notice=first');
  const limits = await screen.findByRole('table', { name: /Codex 1/ });
  expect(within(limits).getByRole('columnheader', { name: 'busy spell' })).toBeTruthy();
  expect(
    within(screen.getByRole('table', { name: 'What changed' })).getByRole('columnheader', {
      name: 'Typical',
    }),
  ).toBeTruthy();
});
it('links Overview Details to the specific record', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <NoticeLines notices={[base]} scope="all" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByRole('link', { name: 'Details' }).getAttribute('href')).toBe(
    '/notices?notice=first',
  );
});
