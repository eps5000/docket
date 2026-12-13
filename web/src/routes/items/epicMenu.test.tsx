// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { ItemHeader } from './ItemHeader';
import { ActivityTab } from './ActivityTab';

afterEach(cleanup);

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
  ]) {
    it(`${status}: ${action} and Cancel are in the menu only when offered today`, () => {
      showHeader(detail(status));
      const menuButton = screen.getByRole('button', { name: 'More actions' });
      expect(screen.queryByRole('button', { name: action })).toBeNull();
      fireEvent.click(menuButton);
      const menu = screen.getByRole('menu', { name: 'More actions' });
      expect(within(menu).getByRole('menuitem', { name: action })).toBeTruthy();
      expect(within(menu).queryByRole('menuitem', { name: 'Cancel item…' }) !== null).toBe(
        status !== 'done',
      );
    });
  }

  it('an archived done epic offers Unarchive', () => {
    showHeader({ ...detail('done'), item: { ...detail('done').item, archived: true } });
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Unarchive' })).toBeTruthy();
  });

  it('shows the status pin words and release only for a pinned epic', () => {
    showHeader(detail('progress', 'Epic', true));
    expect(screen.queryByText('You set this status by hand')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByText('You set this status by hand')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Let Docket set the status' })).toBeTruthy();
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
