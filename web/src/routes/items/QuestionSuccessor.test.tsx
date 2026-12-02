// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuestionSuccessor } from './QuestionSuccessor';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  review: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'questionSuccessors.list': mocks.list,
    'questionSuccessors.review': mocks.review,
  },
}));
vi.mock('../../lib/undo', () => ({ toastSuccess: mocks.success, showToast: mocks.error }));

const handle = 'A'.repeat(43);
const response = {
  question: {
    id: 'q_1',
    item_id: 'RCP-17',
    client: 'claude',
    label: 'claude · planner',
    since: '2026-12-02T09:00:00.000Z',
  },
  status: 'lost',
  candidates: [
    {
      handle,
      client: 'codex',
      label: 'implementation agent',
      item_id: 'RCP-17',
      connected_since: '2026-12-02T09:05:00.000Z',
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function setup() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <QuestionSuccessor itemId="RCP-17" questionId="q_1" />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe('owner successor picker', () => {
  it('stays quiet for a run-bound answer with no successor recovery', async () => {
    vi.useFakeTimers();
    mocks.list.mockResolvedValue({ ...response, status: 'not_session_bound', candidates: [] });
    setup();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.list).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Choose successor' })).toBeNull();
    expect(screen.queryByText(/Asking session lost/)).toBeNull();
  });

  it('names the asker and candidate, requires a selection, and submits only the opaque handle', async () => {
    mocks.list.mockResolvedValue(response);
    mocks.review.mockResolvedValue({
      mutation_id: 'mut_1',
      question_id: 'q_1',
      successor_client: 'codex',
      reviewed_at: '2026-12-02T09:06:00.000Z',
    });
    const user = setup();
    await user.click(await screen.findByRole('button', { name: 'Choose successor' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/codex · implementation agent on RCP-17/)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Select a session' }).hasAttribute('disabled')).toBe(
      true,
    );
    await user.click(dialog.getByRole('radio', { name: /codex · implementation agent/ }));
    await user.click(dialog.getByRole('button', { name: /Confirm codex · implementation agent/ }));
    await waitFor(() =>
      expect(mocks.review).toHaveBeenCalledWith({
        params: { id: 'q_1' },
        body: { handle },
      }),
    );
    expect(mocks.success).toHaveBeenCalledWith(
      expect.stringContaining('codex · implementation agent'),
      'mut_1',
    );
    expect(document.body.textContent).not.toContain('private-successor-session');
  });

  it('shows coordinator handoff without candidates and surfaces a stale pick reason', async () => {
    mocks.list.mockResolvedValueOnce({ ...response, candidates: [] });
    const user = setup();
    expect(await screen.findByText(/coordinator can arrange one/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose successor' })).toBeNull();
    cleanup();
    mocks.list.mockResolvedValue(response);
    mocks.review.mockRejectedValue(
      new Error('That candidate is no longer available. Refresh the list.'),
    );
    setup();
    await user.click(await screen.findByRole('button', { name: 'Choose successor' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.click(dialog.getByRole('radio', { name: /codex · implementation agent/ }));
    await user.click(dialog.getByRole('button', { name: /Confirm codex/ }));
    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith(
        'That candidate is no longer available. Refresh the list.',
      ),
    );
  });
});
