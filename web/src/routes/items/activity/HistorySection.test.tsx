// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActivityRow, ItemDetailResponse } from '@docket/shared';
import { HistorySection } from './HistorySection';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = (cursor: number): ActivityRow => ({
  cursor: String(cursor),
  at: '2026-11-30T10:00:00.000Z',
  actor: 'agent',
  actor_kind: 'agent',
  item_id: 'RCP-14',
  project: 'RCP',
  type: 'note.added',
  summary: `history ${cursor}`,
});

it('loads older activity and offers recovery after a failed page', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('{}', { status: 503 }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ activity: [row(1)], next_cursor: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  vi.stubGlobal('fetch', fetch);
  const data = {
    item: { id: 'RCP-14' },
    activity: Array.from({ length: 200 }, (_, i) => row(201 - i)),
    notes_unread: 0,
    decisions: [],
  } as unknown as ItemDetailResponse;
  const { rerender } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <HistorySection kind="ticket" data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Load older activity' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Try again'));
  await user.click(screen.getByRole('button', { name: 'Load older activity' }));
  await waitFor(() => expect(screen.getByText('history 1')).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Load older activity' })).toBeNull();
  expect(fetch.mock.calls[0]?.[0]).toBe('/api/items/RCP-14/activity?cursor=2&limit=100');

  rerender(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <HistorySection
          kind="ticket"
          data={{ ...data, activity: Array.from({ length: 200 }, (_, i) => row(202 - i)) }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText('history 2')).toBeTruthy();
});
