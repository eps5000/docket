// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HumanReviewItem, ItemDetailResponse } from '@docket/shared';
import { createAppQueryClient, apiClient } from '../../../app/queryClient';
import { toasts } from '../../../lib/undo';
import { HumanReviewSection } from './HumanReviewSection';

function declaredHr(over: Partial<HumanReviewItem> = {}): HumanReviewItem {
  return {
    id: 'hr_mark',
    text: 'Try the full release journey.',
    state: 'declared',
    added_by: 'owner',
    added_by_client: null,
    locked: false,
    version: 1,
    last_decision: null,
    follow_up_item_id: null,
    ...over,
  };
}

function renderReview(hr: HumanReviewItem, open_packet: unknown = null) {
  const data = {
    item: {
      id: 'RCP-1',
      project: 'RCP',
      status: 'planning',
      checklist: { human_review: [hr] },
    },
    open_packet,
  } as unknown as ItemDetailResponse;
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <HumanReviewSection kind="ticket" data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  toasts.reset();
});

describe('a review the owner is discussing (DKT-657)', () => {
  const packet = {
    packet_id: 'pkt_1',
    round: 1,
    stale: false,
    to_verify: 1,
    estimate: '10 min',
    verify_target: null,
  };
  it('reads "in discussion" instead of "packet ready", and still opens the packet', () => {
    renderReview(declaredHr({ state: 'ready', locked: true }), {
      ...packet,
      discussion: { started_at: '2026-12-14T10:00:00.000Z', text: null },
    });
    expect(screen.getByText(/1 item · in discussion · what you verify yourself/)).toBeTruthy();
    expect(screen.queryByText(/packet ready/)).toBeNull();
    expect(screen.getByRole('link', { name: /Open packet/ })).toBeTruthy();
  });

  it('reads "packet ready" when nobody is discussing it', () => {
    renderReview(declaredHr({ state: 'ready', locked: true }), packet);
    expect(screen.getByText(/1 item · packet ready · what you verify yourself/)).toBeTruthy();
  });
});

describe('old review follow-ups', () => {
  it('shows the current home but no Move control on a superseded generated copy', () => {
    renderReview(
      declaredHr({
        state: 'deferred',
        follow_up_item_id: 'RCP-3',
        moved_to: { item_id: 'RCP-3', hr_item_id: 'hr_live', reason: 'Better home' },
        superseded: { current_home_id: 'RCP-3', no_live_reason: null },
      } as Partial<HumanReviewItem>),
    );
    expect(screen.getByRole('link', { name: 'RCP-3' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose a new home' })).toBeNull();
  });

  it('explains when a superseded copy has no live review home', () => {
    renderReview(
      declaredHr({
        state: 'deferred',
        superseded: { current_home_id: null, no_live_reason: 'Verified at RCP-3.' },
      }),
    );
    expect(screen.getByText(/Verified at RCP-3/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Move|Choose a new home/ })).toBeNull();
  });

  it('lets the owner choose a new home and sends replace_existing', async () => {
    const followUp = vi.spyOn(apiClient, 'deferred.followUp').mockResolvedValue({
      mutation_id: 'mut_1',
      moved_live_copy: { from_item_id: 'RCP-2', to_item_id: 'RCP-3' },
    } as never);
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
    expect(toasts.snapshot().map((toast) => toast.message)).toContain(
      'Moved the live copy on RCP-2 to RCP-3.',
    );
  });
});

describe('Must pass before release in the review section', () => {
  it('asks the owner for a reason before marking a declared item', async () => {
    const update = vi
      .spyOn(apiClient, 'humanReview.update')
      .mockResolvedValue({ mutation_id: 'mut_mark' } as never);
    renderReview(declaredHr());
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Mark Must pass before release' }));
    expect(screen.getByRole('button', { name: 'Save Must pass mark' })).toHaveProperty(
      'disabled',
      true,
    );
    await user.type(
      screen.getByLabelText('Why must this pass before release?'),
      'Owner safety check',
    );
    await user.click(screen.getByRole('button', { name: 'Save Must pass mark' }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        params: { id: 'RCP-1', hrId: 'hr_mark' },
        body: {
          expected_version: 1,
          must_pass_before_release: true,
          must_pass_reason: 'Owner safety check',
        },
      }),
    );
  });

  it('shows the reason and lets the owner remove the mark', async () => {
    const update = vi
      .spyOn(apiClient, 'humanReview.update')
      .mockResolvedValue({ mutation_id: 'mut_unmark' } as never);
    renderReview(
      declaredHr({ must_pass_before_release: true, must_pass_reason: 'Owner safety check' }),
    );
    expect(screen.getByText(/Must pass before release · Owner safety check/)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove Must pass mark' }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        params: { id: 'RCP-1', hrId: 'hr_mark' },
        body: { expected_version: 1, must_pass_before_release: false },
      }),
    );
  });
});
