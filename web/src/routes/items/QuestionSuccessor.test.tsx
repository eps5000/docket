// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuestionSuccessor } from './QuestionSuccessor';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  review: vi.fn(),
  dismiss: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'questionSuccessors.list': mocks.list,
    'questionSuccessors.review': mocks.review,
    'questions.dismiss': mocks.dismiss,
  },
}));
vi.mock('../../lib/undo', () => ({ toastSuccess: mocks.success, showErrorToast: mocks.error }));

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
      run_id: 'run_1',
      location: 'dispatch ctx_1',
      recommended: true,
      connected_since: '2026-12-02T09:05:00.000Z',
    },
  ],
  note: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function setup(hasLead = true) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <QuestionSuccessor itemId="RCP-17" questionId="q_1" hasLead={hasLead} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe('owner successor picker', () => {
  it('shows only the choice control in an epic header when a successor is needed', async () => {
    mocks.list.mockResolvedValue(response);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <QuestionSuccessor itemId="RCP-17" questionId="q_1" compact />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: 'Choose successor' })).toBeTruthy();
    expect(screen.queryByText(/Asking session lost/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark answer moot' })).toBeNull();
  });
  it('lets the epic headline open the same choice dialog without a second button', async () => {
    mocks.list.mockResolvedValue(response);
    const onOpenChange = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const show = (open: boolean) => (
      <QueryClientProvider client={client}>
        <QuestionSuccessor
          itemId="RCP-17"
          questionId="q_1"
          compact
          open={open}
          onOpenChange={onOpenChange}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(show(false));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Choose successor' })).toBeNull();
    rerender(show(true));
    expect(screen.getByRole('dialog', { name: 'Choose a successor session' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
  it('keeps the asking session named while it can still receive the answer', async () => {
    mocks.list.mockResolvedValue({ ...response, status: 'asker_live', candidates: [] });
    setup();
    expect((await screen.findByRole('status')).textContent).toBe(
      'Answer not yet delivered. The asking agent can read it.',
    );
  });

  it('shows the next claimant and lets the owner mark an undelivered answer moot with a reason', async () => {
    mocks.list.mockResolvedValue({
      ...response,
      status: 'not_session_bound',
      candidates: [],
      note: 'Delivered to the next agent who claims RCP-17.',
    });
    mocks.dismiss.mockResolvedValue({ mutation_id: 'mut_moot', question: { id: 'q_1' } });
    const user = setup(false);
    expect(await screen.findByText('Delivered to the next agent who claims RCP-17.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Mark answer moot' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Reason' }), 'The dependent task is done.');
    await user.click(dialog.getByRole('button', { name: 'Mark moot' }));
    await waitFor(() =>
      expect(mocks.dismiss).toHaveBeenCalledWith({
        params: { id: 'q_1' },
        body: { reason: 'The dependent task is done.' },
      }),
    );
    expect(mocks.success).toHaveBeenCalledWith(expect.stringContaining('moot'), 'mut_moot');
  });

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
    expect(dialog.getByText(/Recommended/)).toBeTruthy();
    expect(
      dialog.getByText(/implementation agent · codex · RCP-17 · run_1 · dispatch ctx_1/),
    ).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Select a session' }).hasAttribute('disabled')).toBe(
      true,
    );
    await user.click(dialog.getByRole('radio', { name: /implementation agent · codex/ }));
    await user.click(dialog.getByRole('button', { name: /Confirm implementation agent · run_1/ }));
    await waitFor(() =>
      expect(mocks.review).toHaveBeenCalledWith({
        params: { id: 'q_1' },
        body: { handle },
      }),
    );
    expect(mocks.success).toHaveBeenCalledWith(
      expect.stringContaining('implementation agent · codex'),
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
    await user.click(dialog.getByRole('radio', { name: /implementation agent · codex/ }));
    await user.click(dialog.getByRole('button', { name: /Confirm implementation agent · run_1/ }));
    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'That candidate is no longer available. Refresh the list.',
        }),
        'Could not confirm this successor.',
      ),
    );
  });

  it('distinguishes two same-client leads and recommends the item lead', async () => {
    mocks.list.mockResolvedValue({
      ...response,
      candidates: [
        response.candidates[0],
        {
          ...response.candidates[0],
          handle: 'B'.repeat(43),
          run_id: 'run_2',
          item_id: 'RCP-1',
          location: 'worktree epic-lead',
          recommended: false,
        },
      ],
    });
    const user = setup();
    await user.click(await screen.findByRole('button', { name: 'Choose successor' }));
    const dialog = within(screen.getByRole('dialog'));
    const rows = dialog.getAllByRole('radio');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute('value')).not.toBe(rows[1]!.getAttribute('value'));
    expect(rows[0]!.parentElement?.textContent).toContain('Recommended');
    expect(rows[0]!.parentElement?.textContent).toContain('run_1');
    expect(rows[1]!.parentElement?.textContent).toContain('run_2');
    expect(rows[1]!.parentElement?.textContent).not.toContain('Recommended');
  });

  it('shows the automatic lead route as a note without an owner pick', async () => {
    mocks.list.mockResolvedValue({
      ...response,
      status: 'routed_to_lead',
      candidates: [],
      note: 'Answer routed to current lead new lead on RCP-17 (run_2).',
    });
    setup();
    expect((await screen.findByRole('status')).textContent).toBe(
      'Answer routed to current lead new lead on RCP-17 (run_2).',
    );
    expect(screen.queryByRole('button', { name: 'Choose successor' })).toBeNull();
  });
});
