// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { EMPTY_DRAFT, type Draft } from './decision';
import { MoveForm } from './MoveForm';

const api = vi.hoisted(() => ({ 'items.get': vi.fn(), 'search.get': vi.fn() }));
vi.mock('../../app/queryClient', () => ({ apiClient: api }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Form({ proposal = '' }: { proposal?: string }) {
  const [draft, setDraft] = useState<Draft>({
    ...EMPTY_DRAFT,
    destinationMode: 'existing',
    destinationId: proposal,
  });
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MoveForm
        draft={draft}
        onChange={(patch) => setDraft((before) => ({ ...before, ...patch }))}
        project="RCP"
        sourceId="RCP-1"
        prefix="move"
      />
    </QueryClientProvider>
  );
}

describe('review move destination picker', () => {
  it('searches the source project by title and selects an eligible item with the keyboard', async () => {
    api['search.get'].mockResolvedValue({
      items: [
        {
          id: 'RCP-1',
          title: 'Source',
          type: 'Epic',
          status: 'review',
          project: 'RCP',
          archived: false,
        },
        {
          id: 'RCP-2',
          title: 'Later phone review',
          type: 'Implementation',
          status: 'planning',
          project: 'RCP',
          archived: false,
        },
        {
          id: 'RCP-3',
          title: 'Canceled',
          type: 'Implementation',
          status: 'canceled',
          project: 'RCP',
          archived: false,
        },
        {
          id: 'RCP-4',
          title: 'Done without review',
          type: 'Implementation',
          status: 'done',
          project: 'RCP',
          archived: false,
          review_item_count: 0,
        },
        {
          id: 'GF-5',
          title: 'Other project phone review',
          type: 'Implementation',
          status: 'planning',
          project: 'GF',
          archived: false,
        },
      ],
      labels: [],
      views: [],
    });
    api['items.get'].mockResolvedValue({
      item: {
        id: 'RCP-2',
        title: 'Later phone review',
        project: 'RCP',
        status: 'planning',
        checklist: { human_review: [] },
      },
    });
    const user = userEvent.setup();
    render(<Form />);
    await user.click(screen.getByRole('button', { name: 'Search by number or title' }));
    await user.type(screen.getByRole('combobox', { name: 'Search' }), 'phone');
    await waitFor(() =>
      expect(api['search.get']).toHaveBeenCalledWith({
        query: { q: 'phone', project: 'RCP', expanded: 'true' },
      }),
    );
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: /RCP-2 · Later phone review/ })).toBeTruthy();
  });

  it('preselects a producer proposal and announces no matching destination', async () => {
    api['items.get'].mockResolvedValue({
      item: {
        id: 'RCP-9',
        title: 'Proposed home',
        project: 'RCP',
        status: 'planning',
        checklist: { human_review: [] },
      },
    });
    api['search.get'].mockResolvedValue({ items: [], labels: [], views: [] });
    const user = userEvent.setup();
    render(<Form proposal="RCP-9" />);
    expect(await screen.findByRole('button', { name: 'RCP-9 · Proposed home' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'RCP-9 · Proposed home' }));
    await user.type(screen.getByRole('combobox', { name: 'Search' }), 'missing');
    expect((await screen.findByRole('status')).textContent).toContain('No matches.');
  });
});
