// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TICKET_CLEAR_PIN_LABEL, type ItemDetailResponse } from '@docket/shared';
import type * as QueryClientModule from '../../app/queryClient';
import { ItemHeader } from './ItemHeader';

const api = vi.hoisted(() => ({ clearPin: vi.fn() }));
vi.mock('../../app/queryClient', async (original) => ({
  ...(await original<typeof QueryClientModule>()),
  apiClient: { 'items.clearStatusPin': api.clearPin },
}));

afterEach(() => {
  cleanup();
  api.clearPin.mockReset();
});

function show(workflow: Record<string, unknown>, type = 'Implementation') {
  const data = {
    item: {
      id: 'TST-4',
      project: 'TST',
      type,
      title: 'Workflow ticket',
      status: 'progress',
      priority: 2,
      epic: null,
      epic_title: null,
      labels: [],
      blocked: false,
      blocked_by: [],
      links: { blocked_by: [], blocks: [], relates: [] },
      lead: null,
      runs: [],
      archived: false,
      jira_key: null,
      version: 4,
      workflow_state: {
        phase: 'build',
        status: 'progress',
        substatus: 'in_merge',
        next_owner: 'implementer',
        next_action: 'Review CI for TST-4',
        blocking: [],
        flags: { owner_waits: 2, problems: 1, pinned: true, disagrees: true },
        definition: { id: 'docket-default', version: 2 },
        token: 'ws1.2.TST-4.4',
        ...workflow,
      },
    },
    children: [],
  } as unknown as ItemDetailResponse;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ItemHeader id="TST-4" data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('item workflow header', () => {
  it('shows the API substatus, next owner/action and all four flags', () => {
    show({});
    expect(screen.getByText('in merge')).toBeTruthy();
    expect(screen.getByText('next: implementer · Review CI for TST-4')).toBeTruthy();
    expect(screen.getByText('2 owner waits')).toBeTruthy();
    expect(screen.getByText('1 problem')).toBeTruthy();
    expect(screen.getByText('Pinned')).toBeTruthy();
    expect(screen.getByText('Disagrees')).toBeTruthy();
  });

  it('clears a pinned override through the owner route', async () => {
    api.clearPin.mockResolvedValue({ mutation_id: 'mut_clear' });
    show({});
    fireEvent.click(screen.getByRole('button', { name: TICKET_CLEAR_PIN_LABEL }));
    await waitFor(() => expect(api.clearPin).toHaveBeenCalledWith({ params: { id: 'TST-4' } }));
  });

  it('does not invent a next actor for a settled item', () => {
    show({
      next_owner: null,
      next_action: null,
      flags: { owner_waits: 0, problems: 0, pinned: false, disagrees: false },
    });
    expect(screen.queryByText(/next:/)).toBeNull();
  });

  it('shows a finished epic as Built with its declared owner action', () => {
    show(
      {
        phase: 'release',
        substatus: 'release_checks',
        next_owner: 'producer',
        pending_steps: [
          {
            kind: 'production_smoke',
            label: 'Production smoke',
            satisfied_by: 'Pass smoke.',
            actor: 'producer',
          },
        ],
        owner_step: {
          kind: 'release_review',
          target: 'production_smoke',
          text: 'Accept the production release.',
          source: 'declared',
        },
        flags: { owner_waits: 0, problems: 0, pinned: false, disagrees: false },
      },
      'Epic',
    );
    expect(screen.getByText('Built')).toBeTruthy();
    expect(screen.getByText('Waiting for you: Accept the production release.')).toBeTruthy();
    expect(screen.queryByText('In progress')).toBeNull();
  });
});
