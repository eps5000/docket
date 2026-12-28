// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import type * as QueryClientModule from '../../app/queryClient';
import { BackToPlanning } from './BackToPlanning';

const api = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock('../../app/queryClient', async (original) => ({
  ...(await original<typeof QueryClientModule>()),
  apiClient: { 'items.patch': api.patch },
}));
afterEach(() => {
  cleanup();
  api.patch.mockReset();
});

function show(status: 'ready' | 'progress' | 'review', epic = false) {
  const data = {
    item: {
      id: 'TST-1',
      version: 4,
      status,
      type: epic ? 'Epic' : 'Bug',
      lead: status === 'progress' ? { label: 'worker', client: 'codex' } : null,
      packets: status === 'review' ? [{ state: 'open' }] : [],
    },
    children: epic ? [{ id: 'TST-2' }, { id: 'TST-3' }] : [],
  } as unknown as ItemDetailResponse;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BackToPlanning data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Back to Planning confirmation', () => {
  it('lists claim and status effects, focuses Keep item, and Escape closes', async () => {
    show('progress');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Planning' }));
    const panel = screen.getByRole('group', { name: 'Move TST-1 back to Planning' });
    expect(panel.textContent).toContain('In progress to Planning');
    expect(panel.textContent).toContain('worker’s claim ends');
    expect(panel.textContent).toContain('Any live planner or verifier runs on this item also end');
    expect(panel.textContent).toContain(
      'Undo restores the previous status and packet, but ended runs stay ended. Agents must claim again.',
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep item' })),
    );
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Move TST-1 back to Planning' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back to Planning' }));
  });

  it('confirms the review packet withdrawal and sends one owner mutation', async () => {
    api.patch.mockResolvedValue({ mutation_id: 'mut_1' });
    show('review');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Planning' }));
    expect(screen.getByText(/open review packet is withdrawn/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Move to Planning' }));
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith({
        params: { id: 'TST-1' },
        body: { expected_version: 4, status: 'planning' },
      }),
    );
  });

  it('previews the full epic reset before sending anything', () => {
    show('review', true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Planning' }));
    const panel = screen.getByRole('group').textContent;
    for (const effect of [
      'confirm the outcomes',
      'approve every planning document again',
      'including unchanged documents',
      'A verifier must check the tickets again',
      'Open questions on this epic are withdrawn',
      'open review packet is withdrawn',
      'planner or verifier runs',
      'approvals and questions',
    ])
      expect(panel).toContain(effect);
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('explains the epic child gate before confirmation', () => {
    show('ready', true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Planning' }));
    expect(screen.getByText(/2 children keep their statuses/)).toBeTruthy();
    expect(screen.getByText(/No child can start again until this epic is Ready/)).toBeTruthy();
  });
});
