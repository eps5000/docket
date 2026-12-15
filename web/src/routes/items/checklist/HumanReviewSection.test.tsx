// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HumanReviewItem, ItemDetailResponse } from '@docket/shared';
import { createAppQueryClient, apiClient } from '../../../app/queryClient';
import { HumanReviewSection } from './HumanReviewSection';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('old review follow-ups', () => {
  it('lets the owner choose a new home and sends replace_existing', async () => {
    const followUp = vi
      .spyOn(apiClient, 'deferred.followUp')
      .mockResolvedValue({ mutation_id: 'mut_1' } as never);
    const hr: HumanReviewItem = {
      id: 'hr_old',
      text: 'Try the later path',
      state: 'deferred',
      added_by: 'agent',
      added_by_client: 'codex',
      locked: true,
      version: 2,
      last_decision: null,
      follow_up_item_id: 'RCP-2',
    };
    const data = {
      item: {
        id: 'RCP-1',
        project: 'RCP',
        status: 'done',
        checklist: { human_review: [hr] },
      },
      open_packet: null,
    } as unknown as ItemDetailResponse;
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <MemoryRouter>
          <HumanReviewSection kind="ticket" data={data} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Choose a new home' }));
    await user.type(
      screen.getByLabelText(/Why move this/),
      'The old ticket is no longer the right home.',
    );
    await user.click(screen.getByRole('button', { name: 'Confirm move' }));
    await waitFor(() =>
      expect(followUp).toHaveBeenCalledWith({
        params: { hrId: 'hr_old' },
        body: {
          replace_existing: true,
          move: {
            reason: 'The old ticket is no longer the right home.',
            destination: { create_ticket: true },
          },
        },
      }),
    );
  });
});
