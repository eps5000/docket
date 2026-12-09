// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import type * as QueryClientModule from '../../app/queryClient';
import { recordMutation, toasts } from '../../lib/undo';
import { ItemHeader } from './ItemHeader';

const api = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock('../../app/queryClient', async (original) => ({
  ...(await original<typeof QueryClientModule>()),
  apiClient: { 'items.patch': api.patch },
}));

afterEach(() => {
  cleanup();
  api.patch.mockReset();
  toasts.reset();
});

function show(
  options: {
    status?: string;
    available?: boolean;
    requiresOverride?: boolean;
    lead?: boolean;
  } = {},
) {
  const data = {
    item: {
      id: 'TST-4',
      project: 'TST',
      type: 'Bug',
      title: 'Broken action',
      status: options.status ?? 'progress',
      priority: 2,
      epic: null,
      epic_title: null,
      labels: [],
      blocked: false,
      blocked_by: [],
      links: { blocked_by: [], blocks: [], relates: [] },
      lead: options.lead ? { client: 'codex', label: 'fixer' } : null,
      runs: [],
      archived: false,
      jira_key: null,
      version: 4,
    },
    owner_done: {
      available: options.available ?? true,
      requires_override: options.requiresOverride ?? false,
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

describe('owner Bug Done control', () => {
  it('uses server eligibility and hides the action for refused or terminal Bugs', () => {
    show({ available: false });
    expect(screen.queryByRole('button', { name: 'Mark Done' })).toBeNull();
    cleanup();
    show({ status: 'done' });
    expect(screen.queryByRole('button', { name: 'Mark Done' })).toBeNull();
    cleanup();
    show();
    expect(screen.getByRole('button', { name: 'Mark Done' })).toBeTruthy();
  });

  it('focuses Cancel, names the run and Undo limit, then cancels without PATCH', () => {
    show({ lead: true });
    const trigger = screen.getByRole('button', { name: 'Mark Done' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Mark TST-4 Done?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBe(document.activeElement);
    expect(dialog.textContent).toMatch(/fixer.*run ends/i);
    expect(dialog.textContent).toMatch(/Undo.*cannot.*revive/i);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toBe(document.activeElement);
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('requires an override reason and sends existing PATCH fields', async () => {
    api.patch.mockResolvedValue({ mutation_id: 'mut_done' });
    show({ requiresOverride: true });
    fireEvent.click(screen.getByRole('button', { name: 'Mark Done' }));
    const dialog = screen.getByRole('dialog', { name: 'Mark TST-4 Done?' });
    const confirm = within(dialog).getByRole('button', { name: 'Mark Done' });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Owner override reason' }), {
      target: { value: 'Manual reproduction accepted.' },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith({
        params: { id: 'TST-4' },
        body: {
          expected_version: 4,
          status: 'done',
          override_reason: 'Manual reproduction accepted.',
        },
      }),
    );
  });

  it('offers Undo on success and an error toast when PATCH refuses', async () => {
    api.patch.mockResolvedValueOnce({ mutation_id: 'mut_done' });
    recordMutation({ mutation_id: 'mut_done', undoable: true } as Parameters<
      typeof recordMutation
    >[0]);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Mark Done' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark Done' }));
    await waitFor(() => expect(toasts.snapshot().at(-1)?.onUndo).toBeTypeOf('function'));
    cleanup();
    api.patch.mockRejectedValueOnce(new Error('The Bug still needs a regression test.'));
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Mark Done' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark Done' }));
    await waitFor(() =>
      expect(toasts.snapshot().at(-1)).toMatchObject({
        message: 'The Bug still needs a regression test.',
        tone: 'error',
      }),
    );
  });
});
