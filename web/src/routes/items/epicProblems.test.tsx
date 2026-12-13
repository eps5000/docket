// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { ItemBanners } from './ItemBanners';
import { StatusDetailsSection } from './details/StatusDetailsSection';

vi.mock('../../app/ShellState', () => ({
  useShell: () => ({ scope: 'OTHER', setScope: vi.fn() }),
}));
vi.mock('../../app/useBootstrap', () => ({
  useBootstrap: () => ({ data: { projects: [{ key: 'TST', short_name: 'Test project' }] } }),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'itemShared.get': vi.fn().mockResolvedValue({ overlaps: [], holds: [], design_reviews: [] }),
  },
}));

const detail = (type: 'Epic' | 'Implementation', problems: unknown[] = []) =>
  ({
    item: {
      id: 'TST-1',
      project: 'TST',
      type,
      status: 'progress',
      labels: [],
      links: { blocks: [], blocked_by: [], relates: [] },
      runs: [],
      open_question: null,
      workflow_state: { flags: {} },
    },
    problems,
    resolutions: [],
    activity: [],
  }) as unknown as ItemDetailResponse;

const problem = (id: string, acknowledged = false) => ({
  id,
  kind: 'radar_conflict',
  item_id: 'TST-1',
  title: 'Conflict',
  reason: 'Out of date',
  related: [],
  link_id: null,
  run_id: null,
  resource_ids: [],
  explanation: {
    what: 'The branch is old.',
    fix: 'Update it.',
    who: 'agent',
    who_text: 'An agent',
  },
  reached_you: null,
  branches: [],
  acknowledged: acknowledged ? { by: 'owner', at: '2026-12-13T10:00:00Z' } : null,
  resolution: null,
});

function show(data: ItemDetailResponse, url = '/items/TST-1') {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[url]}>
        <ItemBanners data={data} />
        <StatusDetailsSection data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('DKT-493 epic problem placement', () => {
  it('shows each epic problem and the project switch once in Status details, with no cards above it', () => {
    show(detail('Epic', [problem('p1'), problem('p2')]));
    const section = document.querySelector('[data-section="status-details"]') as HTMLElement;
    expect(section).toBeTruthy();
    expect(within(section).getAllByRole('group', { name: 'Out of date with main' })).toHaveLength(
      2,
    );
    expect(within(section).getByRole('button', { name: 'Switch to Test project' })).toBeTruthy();
    expect(document.querySelectorAll('[data-banner="problems"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-problem-id]')).toHaveLength(2);
    expect(section.contains(document.querySelector('[data-banner="problems"]'))).toBe(true);
  });

  it('opens and focuses an acknowledged epic problem from its deep link', () => {
    show(detail('Epic', [problem('p1', true)]), '/items/TST-1?problem=p1');
    const section = document.querySelector('[data-section="status-details"]') as HTMLElement;
    const card = within(section).getByRole('group', { name: 'Out of date with main' });
    expect(card.getAttribute('data-problem-id')).toBe('p1');
    expect(card).toHaveFocus();
  });

  it('keeps a ticket problem banner above its tabs and has no epic Status details', () => {
    show(detail('Implementation', [problem('p1')]));
    expect(screen.getByRole('region', { name: 'Problems with TST-1' })).toBeTruthy();
    expect(document.querySelector('[data-section="status-details"]')).toBeNull();
  });
});
