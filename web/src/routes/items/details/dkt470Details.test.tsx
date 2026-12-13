// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { DetailsTab } from '../DetailsTab';
import { EpicReleaseTab } from '../EpicReleaseTab';

const getItem = vi.hoisted(() => vi.fn());
vi.mock('../../../app/queryClient', () => ({
  apiClient: {
    'usage.item': vi.fn().mockResolvedValue({ enabled: false }),
    'grants.list': vi.fn().mockResolvedValue({ grants: [] }),
    'grants.history': vi.fn().mockResolvedValue({ grants: [], next_cursor: null }),
    'items.get': getItem,
  },
}));
afterEach(() => { cleanup(); getItem.mockReset(); });

const epic = (over: Record<string, unknown> = {}) =>
  ({
    item: {
      id: 'TST-1', project: 'TST', type: 'Epic', title: 'Busy epic', status: 'progress',
      labels: ['roadmap'], jira_key: 'JIRA-1', split_from: 'TST-9', split_into: ['TST-10'],
      links: {
        blocks: [{ link_id: 'l3', id: 'TST-5', title: 'Downstream epic', status: 'ready', project: 'TST', reason: 'Needs this first' }],
        blocked_by: [
          { link_id: 'l1', id: 'TST-2', title: 'Foundation one', status: 'progress', project: 'TST', reason: 'Needs the design' },
          { link_id: 'l2', id: 'TST-3', title: 'Foundation two', status: 'progress', project: 'TST', reason: 'Needs the API' },
        ],
        relates: [],
      },
      checklist: { work: [], checks: [], human_review: [] },
      documents: [], packets: [], runs: [{
        run_id: 'run-old', is_lead: true, client: 'codex', label: 'old worker',
        exit: { outcome: 'partial', at: '2026-12-01T12:00:00Z', settled: null,
          left: [{ text: 'Finish the copy', why: 'Blocked by design', needs: 'Approved words', item: 'TST-8' }] },
      }],
      open_question: { id: 'q1', text: 'Approve?', answer: 'Chose: Approve the plan', answered_at: '2026-12-11T12:00:00Z' },
      closed_by: 'agent',
    },
    children: [], decisions: [],
    open_packet: { packet_id: 'pkt-1', round: 2, stale: true, to_verify: 1, estimate: '10 min', verify_target: null },
    from_review: { item_id: 'TST-7', round: 3, hr_item_id: 'hr-1', text: 'Fix the copy' },
    latest_question_status: { question_id: 'q1', answered_at: '2026-12-11T12:00:00Z', coordinator: null,
      relay_state: 'none', relay_attempt_count: 0, relay_acknowledged_at: null,
      delivered_at: null, read_by_agent_at: null },
    epic_waits: [
      { epic: 'TST-2', title: 'Foundation one', tickets: 1 },
      { epic: 'TST-3', title: 'Foundation two', tickets: 1 },
    ],
    epic_readiness: { state: 'not_ready', unshaped: [{ id: 'TST-4', title: 'Needs details', status: 'planning', needs_shaping: null }] },
    epic_midflight: { started_at: '2026-12-01T00:00:00Z', untriaged: 0, unclassified: 0,
      added: [{ id: 'TST-6', title: 'Late ticket', type: 'Implementation', status: 'ready',
        added_at: '2026-12-02T00:00:00Z', untriaged: false, reason: 'planning_miss', note: 'Missed in plan',
        self_readied: { label: 'agent', readied_at: '2026-12-02T01:00:00Z' } }] },
    release: { id: 'TST-11', title: 'Ship', status: 'progress', left: ['TST-12'],
      open_bugs: [{ id: 'TST-13', title: 'Broken flow', status: 'ready' }] },
    ...over,
  }) as unknown as ItemDetailResponse;

function show(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{node}</MemoryRouter>
  </QueryClientProvider>);
}

describe('DKT-488 moved epic facts', () => {
  it('gives every header fact one linked home under Status details', () => {
    show(<DetailsTab kind="epic" data={epic()} />);
    const section = document.querySelector('[data-section="status-details"]') as HTMLElement;
    expect(section).toBeTruthy();
    for (const [label, href] of [
      ['TST-2', '/items/TST-2'], ['TST-3', '/items/TST-3'], ['TST-5', '/items/TST-5'],
      ['TST-4', '/items/TST-4'], ['TST-6', '/items/TST-6'], ['TST-8', '/items/TST-8'],
      ['TST-9', '/items/TST-9'], ['TST-10', '/items/TST-10'],
    ]) {
      const links = within(section).getAllByRole('link', { name: label });
      expect(links).toHaveLength(1);
      expect(links[0].getAttribute('href')).toBe(href);
    }
    expect(within(section).getByRole('link', { name: 'TST-7' }).getAttribute('href')).toBe('/review/TST-7?round=3');
    for (const fact of ['roadmap', 'JIRA-1', 'Needs the design', 'Needs the API', 'Missed in plan', 'Blocked by design', 'round 2', '10 min']) {
      expect(section.textContent).toContain(fact);
    }
    expect(within(section).getByRole('button', { name: /Acknowledge/ })).toBeTruthy();
  });

  it('shows the newest answer with plain next step and the withdrawal control', () => {
    show(<DetailsTab kind="epic" data={epic()} />);
    const section = document.querySelector('[data-section="your-answers"]') as HTMLElement;
    expect(section).toBeTruthy();
    expect(section.textContent).toContain('Chose: Approve the plan');
    expect(section.textContent).toContain('The next agent on this epic gets your answer.');
    expect(within(section).getByRole('button', { name: 'Withdraw this answer' })).toBeTruthy();
    expect(section.textContent).not.toMatch(/relay|moot|coordinator not recorded/i);
  });

  it('puts release tickets and bugs in Release with working links', () => {
    getItem.mockResolvedValue(epic());
    show(<EpicReleaseTab data={epic({ epic_release: { on: 'ticket', release: 'TST-11', gates: [] }, open_packet: null })} />);
    const tab = document.querySelector('[data-section="release-tab"]') as HTMLElement;
    for (const id of ['TST-11', 'TST-12', 'TST-13']) {
      const links = within(tab).getAllByRole('link', { name: id });
      expect(links).toHaveLength(1);
      expect(links[0].getAttribute('href')).toBe(`/items/${id}`);
    }
  });

  it('hides empty sections instead of showing empty boxes', () => {
    const data = epic({
      epic_waits: [], epic_readiness: undefined, epic_midflight: undefined, from_review: null,
      open_packet: null, latest_question_status: null,
      release: { id: null, title: null, status: null, left: [], open_bugs: [] },
      item: { ...epic().item, labels: [], jira_key: null, split_from: undefined, split_into: undefined,
        links: { blocks: [], blocked_by: [], relates: [] }, runs: [], open_question: null,
        closed_by: null, workflow_state: undefined },
    });
    show(<DetailsTab kind="epic" data={data} />);
    expect(screen.queryByText('Status details')).toBeNull();
    expect(screen.queryByText('Your answers')).toBeNull();
  });
});
