// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import type * as QueryClientModule from '../../app/queryClient';
import type * as ShellStateModule from '../../app/ShellState';
import { EpicMapTab } from './EpicMapTab';
import { EpicReleaseTab } from './EpicReleaseTab';
import { itemTabs, resolveTab } from './ItemPage';
import { AgentReviewSection } from './checklist/AgentReviewSection';

const getItem = vi.hoisted(() => vi.fn());
vi.mock('../../app/queryClient', async (original) => ({
  ...(await original<typeof QueryClientModule>()),
  apiClient: { 'items.get': getItem },
}));
vi.mock('../../app/ShellState', async (original) => ({
  ...(await original<typeof ShellStateModule>()),
  useShell: () => ({ tabs: { tabs: [] }, updateTab: vi.fn() }),
}));
vi.mock('../shared/GoalMap', () => ({
  GoalMap: ({ release }: { release: unknown }) => (
    <div data-testid="goal-map" data-release={JSON.stringify(release)} />
  ),
}));

afterEach(() => {
  cleanup();
  getItem.mockReset();
});

const check = (id: string, text: string, state = 'todo', afterReview = false) => ({
  id,
  text,
  state,
  after_review: afterReview,
  evidence: state === 'pass' ? 'Verified in CI' : null,
  provenance: 'ci',
  added_by: 'agent',
});

const epic = (over: Record<string, unknown> = {}, itemOver: Record<string, unknown> = {}) =>
  ({
    item: {
      id: 'TST-1',
      project: 'TST',
      type: 'Epic',
      title: 'Synthetic epic',
      status: 'progress',
      checklist: {
        work: [{ id: 'step-1', text: 'Integrated journey', state: 'done' }],
        checks: [
          check('coverage', 'Coverage check', 'pass'),
          check('journey', 'Integrated journey check', 'todo', true),
        ],
        human_review: [
          {
            id: 'hr-1',
            text: 'Accept this release',
            state: 'ready',
            added_by: 'agent',
            added_by_client: 'codex',
            locked: true,
            version: 1,
            last_decision: null,
            follow_up_item_id: null,
          },
        ],
      },
      documents: [],
      links: { blocks: [], blocked_by: [] },
      runs: [],
      ...itemOver,
    },
    children: [{ id: 'TST-2', title: 'Open ticket', status: 'progress', type: 'Implementation' }],
    outside: [],
    links: [],
    epic_release: {
      on: 'epic',
      release: null,
      gates: [
        {
          gate: 'open_tickets',
          label: 'Every other ticket Done, canceled or moved out',
          passed: false,
          items: ['TST-2'],
        },
        { gate: 'open_bugs', label: 'No open bugs', passed: true, items: [] },
        {
          gate: 'checklist',
          label: 'Its own checklist done',
          passed: false,
          items: ['check: Integrated journey check'],
        },
      ],
    },
    epic_midflight: {
      started_at: '2026-12-01T00:00:00Z',
      untriaged: 0,
      added: [
        {
          id: 'TST-2',
          title: 'Open ticket',
          type: 'Implementation',
          status: 'progress',
          added_at: '2026-12-01T01:00:00Z',
          untriaged: false,
          reason: 'planning_miss',
          note: 'Missed in the plan',
        },
      ],
    },
    open_packet: {
      packet_id: 'pkt-1',
      round: 1,
      stale: false,
      to_verify: 1,
      estimate: '10 min',
      verify_target: 'docket-dev at abc123',
    },
    ...over,
  }) as unknown as ItemDetailResponse;

function show(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('epic Release tab', () => {
  it('shows gates, holders, checks, mid-flight reasons, review state and target', () => {
    show(<EpicReleaseTab data={epic()} />);
    expect(screen.getByText('This epic releases on itself')).toBeTruthy();
    const gate = document.querySelector('[data-release-gate="open_tickets"]') as HTMLElement;
    expect(gate.textContent).toContain('Holding');
    expect(within(gate).getByRole('link', { name: 'TST-2' })).toBeTruthy();
    expect(document.querySelector('[data-release-gate="open_bugs"]')!.textContent).toContain(
      'Passed',
    );
    expect(screen.getByText(/Coverage check/)).toBeTruthy();
    expect(screen.getAllByText(/Integrated journey check/).length).toBeGreaterThan(0);
    expect(screen.getByText(/after your review/)).toBeTruthy();
    expect(screen.getByText(/planning miss · Missed in the plan/)).toBeTruthy();
    expect(screen.getByText('Verify target: docket-dev at abc123')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open packet' }).getAttribute('href')).toBe(
      '/review/TST-1',
    );
    expect(document.querySelector('[data-release-review="hr-1"]')!.textContent).toContain('Ready');
  });

  it('reads a legacy Release ticket for its checks and packet', async () => {
    getItem.mockResolvedValue(
      epic(
        {
          open_packet: {
            packet_id: 'legacy-pkt',
            round: 2,
            stale: false,
            to_verify: 1,
            estimate: null,
            verify_target: 'legacy docket-dev',
          },
        },
        { id: 'TST-30', type: 'Release' },
      ),
    );
    show(
      <EpicReleaseTab
        data={epic({
          epic_release: { on: 'ticket', release: 'TST-30', gates: [] },
          open_packet: null,
        })}
      />,
    );
    expect(await screen.findByText('Verify target: legacy docket-dev')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'TST-30' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open packet' }).getAttribute('href')).toBe(
      '/review/TST-30',
    );
  });

  it('keeps a closed epic postmortem on Release and shows no gate inference', () => {
    show(
      <EpicReleaseTab
        data={epic(
          {
            epic_release: undefined,
            epic_postmortem: {
              epic: 'TST-1',
              midflight: {},
              coverage_gaps: 0,
              signals: {},
              lessons: [],
              answers: [],
              planning_misses: [],
              unanswered: [],
              set_by: 'agent',
              set_at: '2026-12-01T00:00:00Z',
            },
          },
          { status: 'done' },
        )}
      />,
    );
    expect(screen.getByText('Epic release · Done')).toBeTruthy();
    expect(screen.getByText('Postmortem')).toBeTruthy();
    expect(screen.getByText('Release closed · Done')).toBeTruthy();
  });

  it('has an epic-only tab and no Release column without a legacy ticket', () => {
    expect(itemTabs('epic', epic()).some((tab) => tab.key === 'release')).toBe(true);
    expect(itemTabs('ticket').some((tab) => tab.key === 'release')).toBe(false);
    expect(resolveTab('ticket', 'release')).toBe('details');
    const first = show(
      <EpicMapTab
        data={epic({
          release: { id: null, title: null, status: null, left: ['TST-2'], open_bugs: [] },
        })}
      />,
    );
    expect(screen.getByTestId('goal-map').getAttribute('data-release')).toContain('"id":null');
    first.unmount();
    show(
      <EpicMapTab
        data={epic({
          release: {
            id: 'TST-30',
            title: 'Release',
            status: 'ready',
            left: ['TST-2'],
            open_bugs: [],
          },
        })}
      />,
    );
    expect(screen.getByTestId('goal-map').getAttribute('data-release')).toContain('TST-30');
  });

  it('labels after-review checks in the Checklist too', () => {
    show(<AgentReviewSection kind="epic" data={epic()} />);
    expect(screen.getByText('· after your review')).toBeTruthy();
  });
});
