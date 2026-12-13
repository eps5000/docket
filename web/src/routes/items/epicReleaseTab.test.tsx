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
import { TypeSpecificSection } from './details/TypeSpecificSection';

const getItem = vi.hoisted(() => vi.fn());
const getReview = vi.hoisted(() => vi.fn());
vi.mock('../../app/queryClient', async (original) => ({
  ...(await original<typeof QueryClientModule>()),
  apiClient: { 'items.get': getItem, 'review.get': getReview },
}));
vi.mock('../../app/ShellState', async (original) => ({
  ...(await original<typeof ShellStateModule>()),
  useShell: () => ({ tabs: { tabs: [] }, updateTab: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  getItem.mockReset();
  getReview.mockReset();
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

const mapChild = (id: string, type: 'Implementation' | 'Release' = 'Implementation') =>
  ({
    id,
    project: 'TST',
    type,
    title: `Synthetic ${type}`,
    status: 'progress',
    priority: 2,
    epic: 'TST-1',
    epic_title: 'Synthetic epic',
    labels: [],
    blocked: false,
    blocked_by: [],
    unblocks: 0,
    lead: null,
    human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
    planned_start: null,
    planned_end: null,
    effort: null,
    archived: false,
    jira_key: null,
    version: 1,
    updated_at: '2026-12-01T00:00:00Z',
    for_you: false,
  }) as ItemDetailResponse['children'][number];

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
      packets: [],
      links: { blocks: [], blocked_by: [] },
      runs: [],
      ...itemOver,
    },
    children: [mapChild('TST-2')],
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
        { gate: 'unsettled', label: 'No unsettled gaps or partial exits', passed: true, items: [] },
        {
          gate: 'checklist',
          label: 'Its own checklist done',
          passed: false,
          items: ['check: Integrated journey check'],
        },
        {
          gate: 'midflight_unclassified',
          label: 'Mid-flight tickets have reasons',
          passed: true,
          items: [],
        },
        { gate: 'postmortem_incomplete', label: 'Postmortem complete', passed: true, items: [] },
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
  it('retains an approved packet after its open packet is gone', async () => {
    getReview.mockResolvedValue({
      packet: {
        packet_id: 'pkt-approved',
        round: 1,
        state: 'decided',
        items: [{ decision: { decided_at: '2026-12-02T16:00:00.000Z' } }],
      },
      rounds: [{ round: 1, state: 'decided', outcome: 'approved' }],
    });
    show(
      <EpicReleaseTab
        data={epic(
          { open_packet: null },
          { packets: [{ packet_id: 'pkt-approved', round: 1, state: 'decided' }] },
        )}
      />,
    );
    const section = document.querySelector('[data-section="epic-release-review"]') as HTMLElement;
    expect(within(section).getByText(/Latest decision · round 1/)).toBeTruthy();
    expect(await within(section).findByText(/Decided packet · round 1 · Approved/)).toBeTruthy();
    expect(section.querySelector('[data-release-packet]')).toBeNull();
  });

  it('keeps the latest decided packet and an open packet visible together', async () => {
    getReview.mockResolvedValue({
      packet: {
        packet_id: 'pkt-round-2',
        round: 2,
        state: 'decided',
        items: [{ decision: { decided_at: '2026-12-02T17:45:00.000Z' } }],
      },
      rounds: [
        { round: 1, state: 'decided', outcome: 'sent_back' },
        { round: 2, state: 'decided', outcome: 'approved' },
        { round: 3, state: 'open', outcome: null },
      ],
    });
    show(
      <EpicReleaseTab
        data={epic(
          {
            open_packet: {
              packet_id: 'pkt-round-3',
              round: 3,
              stale: false,
              to_verify: 1,
              estimate: '5 min',
              verify_target: 'docket-dev',
            },
          },
          {
            packets: [
              { packet_id: 'pkt-round-1', round: 1, state: 'decided' },
              { packet_id: 'pkt-round-2', round: 2, state: 'decided' },
              { packet_id: 'pkt-round-3', round: 3, state: 'open' },
            ],
          },
        )}
      />,
    );
    const decided = (await screen.findByText(/Decided packet · round 2/)).closest(
      '[data-release-decided-packet]',
    ) as HTMLElement;
    await within(decided).findByText(/Approved/);
    expect(decided.textContent).toContain('Approved');
    expect(decided.textContent).toContain('Decided by you');
    expect(decided.querySelector('time')?.getAttribute('dateTime')).toBe(
      '2026-12-02T17:45:00.000Z',
    );
    expect(within(decided).getByRole('link', { name: 'View packet' }).getAttribute('href')).toBe(
      '/review/TST-1?round=2',
    );
    expect(getReview).toHaveBeenCalledWith({ params: { id: 'TST-1' }, query: { round: 2 } });
    expect(document.querySelector('[data-release-packet="pkt-round-3"]')?.textContent).toContain(
      'Open packet · round 3',
    );
  });

  it('puts long check evidence below the text and state on both release views', () => {
    const longEvidence = 'https://ci.example.test/long/evidence/path/'.repeat(8);
    const data = epic(
      {},
      {
        checklist: {
          work: [],
          checks: [
            { ...check('coverage', 'Coverage check', 'pass'), evidence: longEvidence },
            { ...check('journey', 'Integrated journey check', 'pass'), evidence: longEvidence },
          ],
          human_review: [],
        },
      },
    );
    show(<EpicReleaseTab data={data} />);
    for (const row of document.querySelectorAll('[data-release-check]')) {
      expect(row.querySelector('[data-check-text]')?.textContent).toMatch(/check/);
      expect(row.querySelector('[data-check-state]')?.textContent).toBe('Passed');
      expect(row.querySelector('[data-check-evidence]')?.textContent).toBe(longEvidence);
    }
    cleanup();
    show(<TypeSpecificSection item={{ ...data.item, type: 'Release' }} />);
    for (const row of document.querySelectorAll('[data-release-detail-check]')) {
      expect(row.querySelector('[data-check-evidence]')?.textContent).toBe(longEvidence);
    }
  });

  it('shows gates, holders, checks, mid-flight reasons, review state and target', () => {
    show(<EpicReleaseTab data={epic()} />);
    expect(screen.getByText('This epic releases on itself')).toBeTruthy();
    const gate = document.querySelector('[data-release-gate="open_tickets"]') as HTMLElement;
    expect(gate.textContent).toContain('Holding');
    expect(within(gate).getByRole('link', { name: 'TST-2' })).toBeTruthy();
    for (const name of [
      'open_bugs',
      'unsettled',
      'midflight_unclassified',
      'postmortem_incomplete',
    ]) {
      expect(document.querySelector(`[data-release-gate="${name}"]`)!.textContent).toContain(
        'Passed',
      );
    }
    const checklistGate = document.querySelector('[data-release-gate="checklist"]') as HTMLElement;
    expect(checklistGate.textContent).toContain('Holding');
    expect(checklistGate.textContent).toContain('check: Integrated journey check');
    expect(screen.getByText(/Coverage check/)).toBeTruthy();
    expect(document.querySelector('[data-release-check="coverage"]')!.textContent).toContain(
      'Passed',
    );
    expect(screen.getAllByText(/Integrated journey check/).length).toBeGreaterThan(0);
    expect(document.querySelector('[data-release-step="step-1"]')?.textContent).toBe(
      'Integrated journeyDone',
    );
    expect(screen.getByText(/after your review/)).toBeTruthy();
    expect(document.querySelector('[data-section="epic-release-midflight"]')).toBeNull();
    expect(screen.getByText('Verify target: docket-dev at abc123')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open packet' }).getAttribute('href')).toBe(
      '/review/TST-1',
    );
    expect(document.querySelector('[data-release-review="hr-1"]')!.textContent).toContain('Ready');
  });

  it('reads a legacy Release ticket for its checks and packet', async () => {
    getReview.mockResolvedValue({
      packet: {
        packet_id: 'legacy-decided',
        round: 1,
        state: 'decided',
        items: [{ decision: { decided_at: '2026-12-02T16:00:00.000Z' } }],
      },
      rounds: [{ round: 1, state: 'decided', outcome: 'approved' }],
    });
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
        {
          id: 'TST-30',
          type: 'Release',
          packets: [{ packet_id: 'legacy-decided', round: 1, state: 'decided' }],
        },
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
    expect(await screen.findByText(/Decided packet · round 1 · Approved/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View packet' }).getAttribute('href')).toBe(
      '/review/TST-30?round=1',
    );
    expect(getReview).toHaveBeenCalledWith({ params: { id: 'TST-30' }, query: { round: 1 } });
  });

  it('renders failed checks and current journey steps as words', () => {
    show(
      <EpicReleaseTab
        data={epic(
          {},
          {
            checklist: {
              work: [{ id: 'step-1', text: 'Integrated journey', state: 'current' }],
              checks: [check('coverage', 'Coverage check', 'fail')],
              human_review: [],
            },
          },
        )}
      />,
    );
    expect(document.querySelector('[data-release-check="coverage"]')!.textContent).toContain(
      'Failed',
    );
    expect(document.querySelector('[data-release-step="step-1"]')?.textContent).toBe(
      'Integrated journeyCurrent',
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

  it('names a legacy Release ticket on a closed epic without epic_release', async () => {
    getItem.mockResolvedValue(epic({}, { id: 'TST-30', type: 'Release', status: 'done' }));
    show(
      <EpicReleaseTab
        data={epic(
          {
            epic_release: undefined,
            release: { id: 'TST-30', title: 'Ship', status: 'done', left: [], open_bugs: [] },
          },
          { status: 'done' },
        )}
      />,
    );
    expect(screen.getByText('Release ticket')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'TST-30' }).getAttribute('href')).toBe('/items/TST-30');
    expect(await screen.findByText('Verify target: docket-dev at abc123')).toBeTruthy();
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
    expect(document.querySelector('[data-progress-map]')).toBeTruthy();
    expect(document.querySelector('[data-col="release"]')).toBeNull();
    expect(document.querySelector('[data-col="wave-1"]')).toBeTruthy();
    first.unmount();
    show(
      <EpicMapTab
        data={epic({
          children: [mapChild('TST-2'), mapChild('TST-30', 'Release')],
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
    expect(document.querySelector('[data-col="release"]')).toBeTruthy();
    expect(document.querySelector('[data-pid="TST-30"]')).toBeTruthy();
  });

  it('names existing ticket links across epics and the two ways forward', () => {
    show(
      <EpicMapTab
        data={epic({
          cross_epic_links: [
            {
              link_id: 'link-1',
              from: 'TST-2',
              to: 'TST-8',
              from_epic: 'TST-1',
              to_epic: 'TST-7',
            },
          ],
        })}
      />,
    );
    expect(screen.getByText('Ticket links across epics')).toBeTruthy();
    expect(screen.getByText(/Link the epics, or move the tickets into the same epic/)).toBeTruthy();
    const ticketLink = screen.getByRole('link', { name: 'TST-8' });
    expect(ticketLink.getAttribute('href')).toBe('/items/TST-8');
    expect(ticketLink.style.textDecoration).toBe('underline');
  });

  it('labels after-review checks in the Checklist too', () => {
    show(<AgentReviewSection kind="epic" data={epic()} />);
    expect(screen.getByText('· after your review')).toBeTruthy();
  });
});
