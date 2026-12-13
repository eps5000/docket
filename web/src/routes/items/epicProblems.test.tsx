// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { ItemBanners } from './ItemBanners';
import { StatusDetailsSection } from './details/StatusDetailsSection';

const shell = vi.hoisted(() => ({ scope: 'OTHER' }));
const getShared = vi.hoisted(() => vi.fn());
vi.mock('../../app/ShellState', () => ({
  useShell: () => ({ scope: shell.scope, setScope: vi.fn() }),
}));
vi.mock('../../app/useBootstrap', () => ({
  useBootstrap: () => ({ data: { projects: [{ key: 'TST', short_name: 'Test project' }] } }),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: { 'itemShared.get': getShared },
}));
getShared.mockResolvedValue({ overlaps: [], holds: [], design_reviews: [] });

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
        {data.item.type === 'Epic' && <StatusDetailsSection data={data} />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  shell.scope = 'OTHER';
  getShared.mockReset().mockResolvedValue({ overlaps: [], holds: [], design_reviews: [] });
});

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
    expect(document.activeElement).toBe(card);
  });

  it('keeps the proposed resolution and its decision controls with the epic card', () => {
    const data = detail('Epic', [problem('p1')]);
    data.problems![0]!.resolution = {
      id: 'prs_1',
      item_id: 'TST-1',
      problem_id: 'p1',
      problem_kind: 'radar_conflict',
      kind: 'split',
      plan_md: 'Land the first part.',
      reason: 'The work is too large.',
      proposed_by: 'agent',
      state: 'open',
      note: null,
      decided_by: null,
      decided_at: null,
      created_at: '2026-12-13T10:00:00Z',
      version: 1,
    };
    show(data);
    const section = document.querySelector('[data-section="status-details"]') as HTMLElement;
    const card = within(section).getByRole('group', { name: 'Out of date with main' });
    expect(within(card).getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Go a different way' })).toBeTruthy();
  });

  it('has no empty problem part or Status details section when there are no epic facts', () => {
    shell.scope = 'all';
    show(detail('Epic'));
    expect(document.querySelector('[data-banner="problems"]')).toBeNull();
    expect(document.querySelector('[data-section="status-details"]')).toBeNull();
  });

  it('keeps overlap, hold and approved-design decisions in the same epic section with their actions', async () => {
    shell.scope = 'all';
    const item = (id: string) => ({ id, title: id, status: 'progress', project: 'TST' });
    const common = { state: 'open', note: null, decided_by: null, decided_at: null, version: 1 };
    getShared.mockResolvedValue({
      overlaps: [
        {
          id: 'ov1',
          project: 'TST',
          items: [item('TST-1'), item('TST-2')],
          parts: ['model:Token'],
          link_id: null,
          raised_at: '2026-12-13T10:00:00Z',
          ...common,
        },
      ],
      holds: [
        {
          id: 'h1',
          item: item('TST-1'),
          packet_id: 'pkt1',
          via: 'submit_packet',
          parts: ['model:Token'],
          files: ['src/token.ts'],
          created_at: '2026-12-13T10:00:00Z',
          ...common,
        },
      ],
      design_reviews: [
        {
          id: 'd1',
          project: 'TST',
          item: item('TST-1'),
          entries: [{ part: 'model:Token', change: 'modify', note: 'New field' }],
          requested_by: 'agent',
          created_at: '2026-12-13T10:00:00Z',
          explanation: {
            what: 'Design changed.',
            fix: 'Review it.',
            who: 'owner',
            who_text: 'You',
          },
          ...common,
        },
      ],
    });
    show(detail('Epic'), '/items/TST-1?problem=ov1');
    const section = await screen.findByRole('region', { name: 'Status details' });
    expect(within(section).getByRole('button', { name: /Run one after the other/ })).toBeTruthy();
    expect(within(section).getByRole('button', { name: /Add to the declaration/ })).toBeTruthy();
    expect(within(section).getByRole('button', { name: /Approve the design change/ })).toBeTruthy();
    expect(
      section.querySelectorAll('[data-overlap], [data-hold], [data-design-review]'),
    ).toHaveLength(3);
    expect(document.activeElement).toBe(section.querySelector('[data-overlap="ov1"]'));
  });

  it('keeps a ticket problem banner above its tabs and has no epic Status details', () => {
    show(detail('Implementation', [problem('p1')]));
    expect(screen.getByRole('region', { name: 'Problems with TST-1' })).toBeTruthy();
    expect(document.querySelector('[data-section="status-details"]')).toBeNull();
  });
});
