// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { DetailsTab } from '../DetailsTab';
import { EpicReleaseTab } from '../EpicReleaseTab';

const getItem = vi.hoisted(() => vi.fn());
vi.mock('../../../app/queryClient', () => ({
  apiClient: {
    'itemShared.get': vi.fn().mockResolvedValue({ overlaps: [], holds: [], design_reviews: [] }),
    'usage.item': vi.fn().mockResolvedValue({ enabled: false }),
    'grants.list': vi.fn().mockResolvedValue({ grants: [] }),
    'grants.history': vi.fn().mockResolvedValue({ grants: [], next_cursor: null }),
    'items.get': getItem,
  },
}));
const openToChange = vi.hoisted(() => vi.fn());
vi.mock('../../questions/openQuestions', () => ({ openToChange }));
vi.mock('../../../app/ShellState', () => ({
  useShell: () => ({ scope: 'all' }),
}));
afterEach(() => {
  cleanup();
  getItem.mockReset();
  openToChange.mockReset();
});

const epic = (over: Record<string, unknown> = {}) =>
  ({
    item: {
      id: 'TST-1',
      project: 'TST',
      type: 'Epic',
      title: 'Busy epic',
      status: 'progress',
      labels: ['roadmap'],
      jira_key: 'JIRA-1',
      split_from: 'TST-9',
      split_into: ['TST-10'],
      links: {
        blocks: [
          {
            link_id: 'l3',
            id: 'TST-5',
            title: 'Downstream epic',
            status: 'ready',
            project: 'TST',
            reason: 'Needs this first',
          },
        ],
        blocked_by: [
          {
            link_id: 'l1',
            id: 'TST-2',
            title: 'Foundation one',
            status: 'progress',
            project: 'TST',
            reason: 'Needs the design',
          },
          {
            link_id: 'l2',
            id: 'TST-3',
            title: 'Foundation two',
            status: 'progress',
            project: 'TST',
            reason: 'Needs the API',
          },
        ],
        relates: [],
      },
      checklist: { work: [], checks: [], human_review: [] },
      documents: [],
      packets: [],
      runs: [
        {
          run_id: 'run-old',
          is_lead: true,
          client: 'codex',
          label: 'old worker',
          exit: {
            outcome: 'partial',
            at: '2026-12-01T12:00:00Z',
            settled: null,
            left: [
              {
                text: 'Finish the copy',
                why: 'Blocked by design',
                needs: 'Approved words',
                item: 'TST-8',
              },
            ],
          },
        },
      ],
      open_question: {
        id: 'q1',
        text: 'Approve?',
        answer: 'Chose: Approve the plan',
        answered_at: '2026-12-11T12:00:00Z',
      },
      closed_by: 'agent',
    },
    children: [],
    decisions: [],
    open_packet: {
      packet_id: 'pkt-1',
      round: 2,
      stale: true,
      to_verify: 1,
      estimate: '10 min',
      verify_target: null,
    },
    from_review: { item_id: 'TST-7', round: 3, hr_item_id: 'hr-1', text: 'Fix the copy' },
    latest_question_status: {
      question_id: 'q1',
      answered_at: '2026-12-11T12:00:00Z',
      coordinator: null,
      relay_state: 'none',
      relay_attempt_count: 0,
      relay_acknowledged_at: null,
      delivered_at: null,
      read_by_agent_at: null,
    },
    latest_answer: { question_id: 'q1', question: 'Approve?', answer: 'Chose: Approve the plan' },
    epic_waits: [
      { epic: 'TST-2', title: 'Foundation one', tickets: 1, reason: 'No agent is working on it.' },
      { epic: 'TST-3', title: 'Foundation two', tickets: 1, reason: 'Canceled.' },
    ],
    epic_readiness: {
      state: 'not_ready',
      unshaped: [{ id: 'TST-4', title: 'Needs details', status: 'planning', needs_shaping: null }],
    },
    epic_midflight: {
      started_at: '2026-12-01T00:00:00Z',
      untriaged: 0,
      unclassified: 0,
      added: [
        {
          id: 'TST-6',
          title: 'Late ticket',
          type: 'Implementation',
          status: 'ready',
          added_at: '2026-12-02T00:00:00Z',
          untriaged: false,
          reason: 'planning_miss',
          note: 'Missed in plan',
          self_readied: { label: 'agent', readied_at: '2026-12-02T01:00:00Z' },
        },
      ],
    },
    release: {
      id: 'TST-11',
      title: 'Ship',
      status: 'progress',
      left: ['TST-12'],
      open_bugs: [{ id: 'TST-13', title: 'Broken flow', status: 'ready' }],
    },
    ...over,
  }) as unknown as ItemDetailResponse;

function show(node: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('DKT-488 moved epic facts', () => {
  it('gives every header fact one linked home under Status details', () => {
    show(<DetailsTab kind="epic" data={epic()} />);
    const section = document.querySelector('[data-section="status-details"]') as HTMLElement;
    expect(section).toBeTruthy();
    for (const [label, href] of [
      ['TST-2', '/items/TST-2'],
      ['TST-3', '/items/TST-3'],
      ['TST-5', '/items/TST-5'],
      ['TST-4', '/items/TST-4'],
      ['TST-6', '/items/TST-6'],
      ['TST-8', '/items/TST-8'],
      ['TST-9', '/items/TST-9'],
      ['TST-10', '/items/TST-10'],
    ]) {
      const links = within(section).getAllByRole('link', { name: label });
      expect(links).toHaveLength(1);
      expect(links[0]!.getAttribute('href')).toBe(href);
    }
    expect(within(section).getByRole('link', { name: 'TST-7' }).getAttribute('href')).toBe(
      '/review/TST-7?round=3',
    );
    for (const fact of [
      'roadmap',
      'JIRA-1',
      'No agent is working on it.',
      'Canceled.',
      'Missed in plan',
      'Blocked by design',
      'Round 2',
      '10 min',
    ]) {
      expect(section.textContent).toContain(fact);
    }
    expect(section.textContent).not.toContain('Needs the design');
    expect(within(section).getByRole('button', { name: /Acknowledge/ })).toBeTruthy();
  });

  it('shows the newest answer with plain next step and the withdrawal control', () => {
    const data = epic();
    data.item.open_question = null;
    show(<DetailsTab kind="epic" data={data} />);
    const section = document.querySelector('[data-section="your-answers"]') as HTMLElement;
    expect(section).toBeTruthy();
    expect(section.textContent).toContain('Chose: Approve the plan');
    expect(section.textContent).toContain('The next agent on this epic gets your answer.');
    expect(within(section).getByRole('button', { name: 'Withdraw this answer' })).toBeTruthy();
    expect(section.textContent).not.toMatch(/relay|moot|coordinator not recorded/i);
  });

  it('shows a count when a waited-on epic has no reason yet, and uses the old answer on an older response', () => {
    const data = epic({
      latest_answer: undefined,
      epic_waits: [{ epic: 'TST-2', title: 'Foundation one', tickets: 6 }],
    });
    show(<DetailsTab kind="epic" data={data} />);
    const status = document.querySelector('[data-section="status-details"]') as HTMLElement;
    expect(status.textContent).toContain('6 open tickets');
    const answers = document.querySelector('[data-section="your-answers"]') as HTMLElement;
    expect(answers.textContent).toContain('Chose: Approve the plan');
  });

  it('names who closed the epic, when, and a status that does not match the records', () => {
    const data = epic({
      item: { ...epic().item, status: 'done', workflow_state: { flags: { disagrees: true } } },
      activity: [
        {
          cursor: '1',
          type: 'item.status_changed',
          actor: 'codex',
          actor_kind: 'agent',
          at: '2026-12-03T12:00:00Z',
          summary: 'Moved to Done',
          item_id: 'TST-1',
          project: 'TST',
        },
      ],
    });
    show(<DetailsTab kind="epic" data={data} />);
    const section = document.querySelector('[data-section="status-details"]') as HTMLElement;
    expect(section.textContent).toContain('Closed by agent');
    expect(section.textContent).toContain('Dec 3');
    expect(section.textContent).toMatch(/status.*does not match/i);
  });

  it('puts release tickets and bugs in Release with working links', () => {
    getItem.mockResolvedValue(epic());
    show(
      <EpicReleaseTab
        data={epic({
          epic_release: { on: 'ticket', release: 'TST-11', gates: [] },
          open_packet: null,
        })}
      />,
    );
    const tab = document.querySelector('[data-section="release-tab"]') as HTMLElement;
    for (const id of ['TST-11', 'TST-12', 'TST-13']) {
      const links = within(tab).getAllByRole('link', { name: id });
      expect(links).toHaveLength(1);
      expect(links[0]!.getAttribute('href')).toBe(`/items/${id}`);
    }
  });

  it('hides empty sections instead of showing empty boxes', () => {
    const data = epic({
      epic_waits: [],
      epic_readiness: undefined,
      epic_midflight: undefined,
      from_review: null,
      open_packet: null,
      latest_question_status: null,
      latest_answer: null,
      release: { id: null, title: null, status: null, left: [], open_bugs: [] },
      item: {
        ...epic().item,
        labels: [],
        jira_key: null,
        split_from: undefined,
        split_into: undefined,
        links: { blocks: [], blocked_by: [], relates: [] },
        runs: [],
        open_question: null,
        closed_by: null,
        workflow_state: undefined,
      },
    });
    show(<DetailsTab kind="epic" data={data} />);
    expect(screen.queryByText('Status details')).toBeNull();
    expect(screen.queryByText('Your answers')).toBeNull();
  });
});

describe('DKT-668 Change on the answers of an epic or ticket', () => {
  const answer = (id: string, question: string, text: string, can_change: boolean) => ({
    question_id: id,
    item_id: 'TST-1',
    question,
    version: 2,
    answer: {
      text,
      choice: null,
      none: false,
      note: null,
      reach: 'epic',
      answered_at: '2026-12-01T10:00:00.000Z',
      given: false,
    },
    can_change,
  });
  const answers = [
    answer('q1', 'Approve?', 'Chose: Approve the plan', false),
    answer('q2', 'Which amount does the card show?', 'Chose: Per serving', true),
  ];

  it('lists each answer, with Change where it can still be changed, and opens the window on it', async () => {
    openToChange.mockResolvedValue(true);
    show(<DetailsTab kind="epic" data={epic({ questions: { group: null, answers } })} />);
    const section = document.querySelector('[data-section="your-answers"]') as HTMLElement;
    expect(section.textContent).toContain('Which amount does the card show?');
    expect(section.textContent).toContain('“Chose: Per serving”');
    expect(within(section).queryByRole('button', { name: 'Change: Approve?' })).toBeNull();
    expect(within(section).getByRole('button', { name: 'Withdraw this answer' })).toBeTruthy();
    fireEvent.click(
      within(section).getByRole('button', { name: 'Change: Which amount does the card show?' }),
    );
    await waitFor(() => expect(openToChange).toHaveBeenCalledWith('TST-1', 'q2'));
  });

  it('shows them on a ticket only when it has answers', () => {
    const ticket = (over: Record<string, unknown>) => {
      const data = epic(over);
      Object.assign(data.item, { type: 'Implementation', acceptance: [], outcome: 'Done.' });
      return data;
    };
    show(<DetailsTab kind="ticket" data={ticket({ questions: { group: null, answers: [] } })} />);
    expect(document.querySelector('[data-section="your-answers"]')).toBeNull();
    cleanup();
    show(<DetailsTab kind="ticket" data={ticket({ questions: { group: null, answers } })} />);
    const section = document.querySelector('[data-section="your-answers"]') as HTMLElement;
    expect(
      within(section).getByRole('button', { name: 'Change: Which amount does the card show?' }),
    ).toBeTruthy();
  });
});
