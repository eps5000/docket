// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EPIC_CLEAR_PIN_LABEL, type ItemDetailResponse } from '@docket/shared';
import type * as QueryClientModule from '../../app/queryClient';
import { toasts } from '../../lib/undo';
import { ItemHeader } from './ItemHeader';
import { ActivityTab } from './ActivityTab';

const api = vi.hoisted(() => ({
  patch: vi.fn(),
  archive: vi.fn(),
  unarchive: vi.fn(),
  clearPin: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('../../app/queryClient', async (original) => {
  const actual = await original<typeof QueryClientModule>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      'items.patch': api.patch,
      'items.archive': api.archive,
      'items.unarchive': api.unarchive,
      'items.clearStatusPin': api.clearPin,
      'items.cancel': api.cancel,
    },
  };
});

afterEach(() => {
  cleanup();
  api.patch.mockReset();
  api.archive.mockReset();
  api.unarchive.mockReset();
  api.clearPin.mockReset();
  api.cancel.mockReset();
  toasts.reset();
});

function detail(status: string, type = 'Epic', pinned = false): ItemDetailResponse {
  return {
    item: {
      id: 'TST-9',
      project: 'TST',
      type,
      title: 'An epic',
      status,
      priority: 2,
      epic: null,
      epic_title: null,
      labels: [],
      blocked: false,
      blocked_by: [],
      links: { blocked_by: [], blocks: [], relates: [] },
      lead: null,
      runs: [],
      checklist: { plan_version: 1, work: [], checks: [], human_review: [] },
      archived: false,
      jira_key: null,
      version: 4,
      workflow_state: {
        phase: 'build',
        status,
        substatus: 'building',
        next_owner: null,
        next_action: null,
        blocking: [],
        flags: { owner_waits: 0, problems: 0, pinned, disagrees: false },
        definition: { id: 'docket-default', version: 19 },
        token: 'test',
      },
    },
    children: [],
    activity: [],
    ...(type === 'Epic' && status === 'planning'
      ? {
          epic_planning: {
            steps: ['clarified_spec', 'technical_plan', 'ticket_breakdown', 'verification'].map(
              (key) => ({ key, state: 'done' }),
            ),
          },
        }
      : {}),
  } as unknown as ItemDetailResponse;
}

function showHeader(data: ItemDetailResponse) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ItemHeader id={data.item.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('epic actions move into one menu', () => {
  for (const [status, action] of [
    ['inbox', 'Move to Planning'],
    ['planning', 'Move to Ready'],
    ['ready', 'Back to Planning'],
    ['progress', 'Back to Planning'],
    ['review', 'Back to Planning'],
    ['done', 'Archive'],
  ] as const) {
    it(`${status}: ${action} and Cancel are in the menu only when offered today`, () => {
      showHeader(detail(status));
      const menuButton = screen.getByRole('button', { name: 'More actions' });
      expect(screen.queryByRole('button', { name: action })).toBeNull();
      fireEvent.click(menuButton);
      const menu = screen.getByRole('menu', { name: 'More actions' });
      expect(within(menu).getByRole('menuitem', { name: action })).toBeTruthy();
      expect(within(menu).getByRole('menuitem', { name: action })).toBe(document.activeElement);
      expect(within(menu).queryByRole('menuitem', { name: 'Cancel item…' }) !== null).toBe(
        status !== 'done',
      );
    });
  }

  it('an archived done epic offers Unarchive', () => {
    showHeader({ ...detail('done'), item: { ...detail('done').item, archived: true } });
    expect(screen.getByText('Archived')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Unarchive' })).toBeTruthy();
  });

  it('shows the status pin words and release only for a pinned epic', () => {
    showHeader(detail('progress', 'Epic', true));
    expect(screen.queryByText('You set this status by hand')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByText('You set this status by hand')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: EPIC_CLEAR_PIN_LABEL })).toBeTruthy();
  });

  it('clears a pinned epic through the same owner endpoint', async () => {
    api.clearPin.mockResolvedValue({ mutation_id: 'mut_pin' });
    showHeader(detail('progress', 'Epic', true));
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: EPIC_CLEAR_PIN_LABEL }));
    expect(api.clearPin).toHaveBeenCalledWith({ params: { id: 'TST-9' } });
  });

  it('keeps gap approval on the Move to Ready mutation', () => {
    api.patch.mockResolvedValue({ mutation_id: 'mut_ready' });
    const base = detail('planning');
    showHeader({
      ...base,
      item: { ...base.item, known_gaps: { open: 1, approved: null } },
    } as ItemDetailResponse);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Approve gaps and move to Ready' }));
    expect(api.patch).toHaveBeenCalledWith({
      params: { id: 'TST-9' },
      body: { expected_version: 4, status: 'ready', approve_gaps: true },
    });
  });

  it('withholds Ready before approval and verification', () => {
    const base = detail('planning');
    showHeader({
      ...base,
      item: {
        ...base.item,
        workflow_state: { ...base.item.workflow_state!, next_owner: 'owner' },
      },
      epic_planning: {
        ...base.epic_planning!,
        steps: [
          {
            key: 'technical_plan',
            title: 'Technical plan',
            state: 'current',
            reason: 'Approve the current planning set.',
            evidence: 'Owner approval needed',
            by: null,
          },
        ],
      },
    } as ItemDetailResponse);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Move to Ready' })).toBeNull();
  });

  it('withholds Ready until a held child is released', () => {
    const base = detail('planning');
    showHeader({
      ...base,
      item: {
        ...base.item,
        workflow_state: {
          ...base.item.workflow_state!,
          next_action:
            'Owner: TST-10 is held in Planning by the owner. Open TST-10 and use Clear pin, then move TST-9 to Ready.',
        },
      },
      children: [
        {
          id: 'TST-10',
          status: 'planning',
          workflow_state: { flags: { pinned: true } },
        },
      ],
    } as unknown as ItemDetailResponse);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Move to Ready' })).toBeNull();
  });

  it('returns focus to the menu after Back to Planning closes', () => {
    showHeader(detail('ready'));
    const trigger = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Back to Planning' }));
    expect(screen.queryByRole('menu')).toBeNull();
    const confirm = screen.getByRole('group', { name: 'Move TST-9 back to Planning' });
    expect(within(confirm).getByRole('button', { name: 'Keep item' })).toBe(document.activeElement);
    fireEvent.keyDown(confirm, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Move TST-9 back to Planning' })).toBeNull();
    expect(trigger).toBe(document.activeElement);
  });

  it('returns focus to the menu after Cancel closes', () => {
    showHeader(detail('progress'));
    const trigger = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel item…' }));
    expect(screen.queryByRole('menu')).toBeNull();
    const confirm = screen.getByRole('group', { name: 'Cancel TST-9' });
    expect(within(confirm).getByRole('button', { name: 'Keep item' })).toBe(document.activeElement);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep item' }));
    expect(screen.queryByRole('group', { name: 'Cancel TST-9' })).toBeNull();
    expect(trigger).toBe(document.activeElement);
  });

  it('returns focus to the menu after Back to Planning finishes', async () => {
    api.patch.mockResolvedValue({ mutation_id: 'mut_back' });
    showHeader(detail('ready'));
    const trigger = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Back to Planning' }));
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Move TST-9 back to Planning' })).getByRole(
        'button',
        { name: 'Move to Planning' },
      ),
    );
    await waitFor(() => {
      expect(screen.queryByRole('group', { name: 'Move TST-9 back to Planning' })).toBeNull();
      expect(trigger).toBe(document.activeElement);
    });
  });

  it('returns focus to the menu before refresh after Cancel finishes', async () => {
    api.cancel.mockResolvedValue({ mutation_id: 'mut_cancel' });
    const client = new QueryClient();
    const focusAtRefresh: Element[] = [];
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockImplementation(async () => {
      if (document.activeElement) focusAtRefresh.push(document.activeElement);
    });
    const data = detail('progress');
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ItemHeader id={data.item.id} data={data} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const trigger = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel item…' }));
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Cancel TST-9' })).getByRole('button', {
        name: 'Cancel item',
      }),
    );
    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(focusAtRefresh[0]).toBe(trigger);
    expect(trigger).toBe(document.activeElement);
  });

  it('keeps ticket status actions in the header', () => {
    showHeader(detail('planning', 'Implementation'));
    expect(screen.getByRole('button', { name: 'Move to Ready' })).toBeTruthy();
  });

  it('puts the epic agent panel at the top of Activity', () => {
    const data = detail('progress');
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ActivityTab kind="epic" data={data} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('region', { name: 'Lead agent' })).toBeTruthy();
  });
});
