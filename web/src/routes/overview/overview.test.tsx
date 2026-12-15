// @vitest-environment jsdom
/**
 * Overview (owner decision 43): every owner action that worked on Needs you
 * still works here, the badge equals the actions shown, each number links to
 * its list, the window is remembered safely, and agent problems stay on one line.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  needsYouCount,
  ownerNeedsYouCount,
  type NeedsYouResponse,
  type OverviewResponse,
  type Problem,
} from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { appRoutes } from '../../app/router';
import { ShellStateProvider } from '../../app/ShellState';
import { STORAGE_KEYS } from '../../lib/persistence';
import { queryKeys } from '../../lib/api';
import { toasts } from '../../lib/undo';
import { axisTicks, bucketTicketsText, completedSummary } from './CompletedChart';
import { placeTip } from './useChartTip';
import { AGENTS_NOTE, deltaText } from './OverviewStats';
import { ownerActionParts, readOverviewWindow } from './overviewWindow';
import { needsYouProblemGroups } from './NeedsYouGroups';
import { workloadText } from './WorkloadCard';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const AT = '2026-11-20T10:00:00.000Z';
const ref = (id: string) => ({ id, title: `Title ${id}`, status: 'progress' });
const explanation = { what: 'What is wrong.', fix: 'The fix.', who: 'owner', who_text: 'You' };

const problem = (id: string, who: 'owner' | 'agent' = 'owner'): Problem =>
  ({
    kind: 'parked_too_long',
    id,
    item_id: 'RCP-9',
    title: 'Parked work',
    reason: 'Parked',
    related: [],
    link_id: null,
    run_id: 'run_1',
    resource_ids: [],
    explanation: { ...explanation, who, who_text: who },
    reached_you: who === 'owner' ? 'No lead' : null,
  }) as Problem;

/** One of every card the owner can act on. */
const busy = (): NeedsYouResponse =>
  ({
    for_you_now: [
      {
        kind: 'packet',
        item_id: 'RCP-1',
        title: 'A packet',
        project: 'RCP',
        packet_id: 'pkt_1',
        round: 1,
        to_verify: 2,
        estimate: '10 min',
        stale: false,
        built_from_commit: 'abc1234',
        submitted_at: AT,
      },
      {
        kind: 'question',
        item_id: 'RCP-2',
        title: 'A question',
        project: 'RCP',
        question_id: 'qst_1',
        asked_by: 'codex',
        text: 'Which way?',
        asked_at: AT,
      },
    ],
    problems: [problem('parked_too_long:RCP-9')],
    agent_problems: [problem('parked_too_long:RCP-10', 'agent')],
    acknowledged: [],
    deferred: [
      {
        hr_item_id: 'hri_1',
        item_id: 'RCP-3',
        title: 'Deferred',
        text: 'Check it',
        follow_up: null,
      },
    ],
    planning_queue: [
      {
        id: 'RCP-5',
        project: 'RCP',
        type: 'Task',
        title: 'Planned',
        status: 'planning',
        priority: 2,
        epic: null,
        epic_title: null,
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
        version: 3,
        updated_at: AT,
      },
    ],
    agent_counts: { live: 3 },
    agents_now: { working: 4, waiting: 3 },
    agent_file_proposals: 1,
    onboarding_reviews: [
      {
        id: 'onb_1',
        project: 'RCP',
        project_name: 'Recipe App',
        started_by: 'claude',
        run_id: null,
        state: 'ready_for_review',
        summary: 'Set up.',
        questions: [],
        changes: { created: 2, enriched: 1, documents: 0, decisions: 0, proposals: 0 },
        workflow_proposal_id: null,
        started_at: AT,
        finished_at: AT,
        reviewed_at: null,
      },
    ],
    overlaps: [
      {
        id: 'pov_1',
        project: 'RCP',
        items: [ref('RCP-20'), ref('RCP-21')],
        parts: ['model:Token'],
        state: 'open',
        note: null,
        link_id: null,
        raised_at: AT,
        decided_by: null,
        decided_at: null,
        version: 1,
      },
    ],
    undeclared_holds: [
      {
        id: 'udh_1',
        item: ref('RCP-22'),
        packet_id: 'pkt_2',
        via: 'submit_packet',
        parts: ['model:Token'],
        files: ['src/token.ts'],
        state: 'open',
        note: null,
        created_at: AT,
        decided_by: null,
        decided_at: null,
        version: 1,
      },
    ],
    design_reviews: [
      {
        id: 'drv_1',
        project: 'RCP',
        item: ref('RCP-23'),
        entries: [{ part: 'model:Token', change: 'modify', note: 'New field' }],
        state: 'open',
        note: null,
        requested_by: 'claude',
        created_at: AT,
        decided_by: null,
        decided_at: null,
        version: 1,
        explanation,
      },
    ],
    resolutions: [
      {
        id: 'prs_1',
        item_id: 'RCP-24',
        problem_id: null,
        problem_kind: 'radar_conflict',
        kind: 'split',
        plan_md: '1. Split it.',
        reason: 'Too big.',
        proposed_by: 'claude',
        state: 'open',
        note: null,
        decided_by: null,
        decided_at: null,
        created_at: AT,
        version: 1,
      },
    ],
    project_decisions: [
      {
        id: 'dcn_1',
        project: 'RCP',
        scope: { kind: 'project', id: null },
        title: 'A project decision',
        decision_md: 'Decided.',
        rationale_md: null,
        authority: 'agent',
        author: 'claude',
        status: 'active',
        supersedes_id: null,
        superseded_by_id: null,
        created_at: AT,
        confirmed_at: null,
        version: 1,
      },
    ],
    project_decision_groups: [
      {
        project: 'RCP',
        decisions: [{ id: 'dcn_2', title: 'An older decision', author: 'claude' }],
      },
    ],
    // DKT-301: the advisory roadmap row rides along with every owner action below; it must change none of them.
    next_to_start: { id: 'RCP-30', rank: 2, reason: 'needs a producer' },
  }) as unknown as NeedsYouResponse;

const quiet = (over: Partial<NeedsYouResponse> = {}): NeedsYouResponse => ({
  for_you_now: [],
  problems: [],
  deferred: [],
  planning_queue: [],
  agent_counts: {},
  ...over,
});

const metrics = (over: Partial<OverviewResponse> = {}): OverviewResponse => ({
  window: '7d',
  from: '2026-11-13T10:00:00.000Z',
  to: AT,
  prior_from: '2026-11-06T10:00:00.000Z',
  completed: {
    count: 18,
    prior: 12,
    granularity: 'day',
    buckets: [
      { key: '2026-11-18', label: 'Nov 18', count: 0, tickets: [] },
      {
        key: '2026-11-19',
        label: 'Nov 19',
        count: 6,
        tickets: [
          { id: 'RCP-31', title: 'Pantry screen' },
          { id: 'RCP-32', title: 'Shopping list' },
        ].concat(
          ['RCP-33', 'RCP-34', 'RCP-35', 'RCP-36'].map((id) => ({ id, title: `Title ${id}` })),
        ),
      },
      {
        key: '2026-11-20',
        label: 'Nov 20',
        count: 12,
        tickets: ['RCP-41', 'RCP-42', 'RCP-43', 'RCP-44', 'RCP-45', 'RCP-46'].map((id) => ({
          id,
          title: `Title ${id}`,
        })),
      },
    ],
  },
  flow: {
    granularity: 'day',
    buckets: [
      { key: '2026-11-18', label: 'Nov 18', finished: 0, merged: 0, parked: 0 },
      { key: '2026-11-19', label: 'Nov 19', finished: 6, merged: 2, parked: 3 },
      { key: '2026-11-20', label: 'Nov 20', finished: 12, merged: 1, parked: 9 },
    ],
    finished: 18,
    merged: 3,
    parked: 12,
    finished_without_merge: 5,
    note: null,
  },
  in_flight: { count: 23, progress: 15, review: 8 },
  queued: 7,
  blocked: 5,
  ready: { startable: 2, waiting: 3 },
  workload: [
    {
      epic_id: 'RCP-40',
      title: 'Visual',
      project: 'RCP',
      total: 9,
      counts: { review: 1, progress: 3, ready: 3, queued: 0, blocked: 2, planning: 0, inbox: 0 },
    },
    {
      epic_id: null,
      title: null,
      project: null,
      total: 2,
      counts: { review: 0, progress: 1, ready: 1, queued: 0, blocked: 0, planning: 0, inbox: 0 },
    },
  ],
  last_backup_at: '2026-11-20T07:00:00.000Z',
  owner_steps_ahead: { count: 0, queued: 0, in_progress: 0, rows: [] },
  ...over,
});

let needs: NeedsYouResponse;
let overview: OverviewResponse;
let currentClient: ReturnType<typeof createAppQueryClient>;
let needsError = false;
let holdNeeds = false;
let completeNeeds: ((response: Response) => void) | null = null;
/** A different Needs you for one project, by scope key. */
let byScope: Record<string, NeedsYouResponse> = {};
const sent: { method: string; path: string }[] = [];
const asked: string[] = [];

beforeEach(() => {
  needs = busy();
  needsError = false;
  holdNeeds = false;
  completeNeeds = null;
  overview = metrics();
  byScope = {};
  sent.length = 0;
  asked.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      const route = path.split('?')[0]!;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        sent.push({ method, path: route });
        return json(200, {});
      }
      if (route === '/api/bootstrap') {
        return json(200, {
          server_version: '0.0.0',
          server_time: AT,
          projects: [
            {
              key: 'RCP',
              name: 'Recipe App',
              short_name: 'Recipe App',
              color: '#336699',
              default_satisfied_when: 'done',
              version: 1,
              created_by: null,
            },
          ],
          labels: [],
          counts: { for_you: 0, problems: 0, planning: 0, runs: {} },
          settings: { live_window_s: 180, stale_after_s: 900, lease_s: 1800, undo_window_s: 30 },
          health: { status: 'ready', checks: {} },
        });
      }
      if (route === '/api/needs-you') {
        if (holdNeeds)
          return new Promise<Response>((resolve) => {
            completeNeeds = resolve;
          });
        if (needsError)
          return json(501, { error: { code: 'unavailable', message: 'Needs you unavailable' } });
        const scope = new URL(path, 'http://docket.test').searchParams.get('scope') ?? 'all';
        return json(200, byScope[scope] ?? needs);
      }
      if (route === '/api/agents') return json(200, { rows: [] });
      if (route === '/api/overview') {
        asked.push(path);
        return json(200, overview);
      }
      if (route === '/api/workspaces') return json(200, { rows: [] });
      return json(404, { error: { code: 'not_found', message: `No ${route}` } });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderAt(path = '/') {
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  currentClient = createAppQueryClient();
  render(
    <QueryClientProvider client={currentClient}>
      <ShellStateProvider>
        <RouterProvider router={router} />
      </ShellStateProvider>
    </QueryClientProvider>,
  );
  return router;
}

const nav = () => screen.getByRole('link', { name: /^Overview/ });
const section = async () => {
  await screen.findByRole('heading', { level: 2, name: /^Needs you/ });
  return document.getElementById('needs-you') as HTMLElement;
};
const stat = (name: string) => document.querySelector(`[data-stat="${name}"]`) as HTMLElement;

it.each(['all', 'RCP'])(
  'delivery speed requests %s and leaves Needs you unchanged',
  async (scope) => {
    const originalOwnerCount = ownerNeedsYouCount(needs);
    const originalTotalCount = needsYouCount(needs);
    sessionStorage.setItem(STORAGE_KEYS.scope, scope);
    renderAt();
    const needsSection = await section();
    const trendsUrl = await waitFor(() => {
      const hit = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(([url]) =>
        String(url).startsWith('/api/reports/estimates?'),
      );
      expect(hit).toBeTruthy();
      return String(hit![0]);
    });
    expect(new URL(trendsUrl, 'http://docket.test').searchParams.get('project')).toBe(scope);
    expect(
      within(needsSection).getByRole('heading', { name: `Needs you · ${originalTotalCount}` }),
    ).toBeTruthy();
    expect(within(needsSection).getByText('A packet')).toBeTruthy();
    expect(within(needsSection).getByText('A question')).toBeTruthy();
    expect(stat('needs-you').textContent).toContain(String(originalOwnerCount));
    expect(sent).toEqual([]);
  },
);

describe('every owner action still works from Overview', () => {
  const inCard = (selector: string) => document.querySelector(selector) as HTMLElement;
  const actions: [string, string, string, RegExp][] = [
    [
      'onboarding: Mark reviewed',
      '[data-card="onboarding-reviews"], .needs-you',
      'Mark reviewed',
      /\/api\/onboarding\/onb_1\/reviewed$/,
    ],
    [
      'overlap: Run one after the other',
      '[data-card="shared-questions"]',
      'Run one after the other',
      /\/api\/overlaps\/pov_1\/decide$/,
    ],
    [
      'hold: Add to the declaration',
      '[data-card="shared-questions"]',
      'Add to the declaration',
      /\/api\/undeclared-holds\/udh_1\/decide$/,
    ],
    [
      'design review: Approve',
      '[data-card="shared-questions"]',
      'Approve the design change',
      /\/api\/design-reviews\/drv_1\/decide$/,
    ],
    [
      'proposal: Approve',
      '[data-resolution-card="prs_1"]',
      'Approve',
      /\/api\/resolutions\/prs_1\/decide$/,
    ],
    [
      'problem: Acknowledge',
      '[data-group="owner-problems"]',
      'Acknowledge',
      /\/api\/problems\/acknowledge$/,
    ],
    [
      'planning: Move to Ready',
      '[data-card="planning-queue"]',
      'Move to Ready(RCP-5)',
      /\/api\/items\/RCP-5$/,
    ],
  ];

  it.each(actions)('%s', async (_name, card, button, request) => {
    const user = userEvent.setup();
    renderAt();
    await section();
    await user.click(within(inCard(card)).getByRole('button', { name: button }));
    await waitFor(() => expect(sent.some((c) => request.test(c.path))).toBe(true));
  });

  it('an earlier deferral opens its review section for a named move', async () => {
    renderAt();
    await section();
    const link = within(inCard('[data-card="deferred"]')).getByRole('link', {
      name: 'Move to later work on RCP-3',
    });
    expect(link.getAttribute('href')).toBe('/items/RCP-3?tab=checklist');
  });

  it('does not render recorded decisions from a legacy Needs You response', async () => {
    renderAt();
    const needsYou = await section();
    expect(needsYou.querySelector('[data-project-decision-card]')).toBeNull();
    expect(needsYou.querySelector('[data-project-decision-group]')).toBeNull();
  });

  it('a packet opens its review, and a question opens the answer window', async () => {
    const user = userEvent.setup();
    renderAt();
    const needsYou = await section();
    expect(within(needsYou).getByRole('link', { name: 'Open packet' }).getAttribute('href')).toBe(
      '/review/RCP-1',
    );
    await user.click(within(needsYou).getByRole('button', { name: 'Answer codex on RCP-2' }));
    const answerWindow = within(await screen.findByRole('dialog', { name: 'Which way?' }));
    expect(answerWindow.getByRole('textbox', { name: 'Your answer' })).toBeTruthy();
  });
});

describe('the badge', () => {
  it('keeps the owner metric unknown until the whole response loads', async () => {
    holdNeeds = true;
    needs = quiet({ problems: [problem('owner-warning')] });
    renderAt();
    expect(stat('needs-you').textContent).toContain('…');
    expect(nav().querySelector('.badge')).toBeNull();
    await screen.findByRole('status', { name: 'Loading what needs you' });
    await act(async () => {
      holdNeeds = false;
      completeNeeds?.(json(200, needs));
    });
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    expect(within(stat('needs-you')).getByRole('link', { name: '1 to act on' })).toBeTruthy();
  });
  it('keeps coordinator-only holds visible with no owner badge', async () => {
    needs = quiet({ problems: [{ ...problem('coord-only', 'agent'), kind: 'dispatch_custody' }] });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    expect(nav().querySelector('.badge')).toBeNull();
    expect(document.title).toBe('Docket');
    expect(within(stat('needs-you')).getByText(/Nothing for you/)).toBeTruthy();
    expect(screen.getByText(/Nothing for you to decide/)).toBeTruthy();
    expect(document.querySelector('[data-group="dispatch-custody"]')).toBeTruthy();
  });
  it('keeps owner problem actions visible while mounting coordinator actions only on drilldown', async () => {
    const user = userEvent.setup();
    needs = quiet({
      problems: [
        problem('owner-warning'),
        { ...problem('coordinator-warning', 'agent'), kind: 'dispatch_resources' },
      ],
    });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 2' });
    const ownerCard = document.querySelector('[data-card="problems"]') as HTMLElement;
    expect(within(ownerCard).getByRole('heading', { name: 'Problems · 1' })).toBeTruthy();
    expect(within(ownerCard).getByRole('button', { name: 'Acknowledge' })).toBeTruthy();
    const dispatch = document.querySelector('[data-group="dispatch-resources"]') as HTMLElement;
    expect(dispatch.querySelector('[data-problem="dispatch_resources"]')).toBeNull();
    await user.click(dispatch.querySelector(':scope > summary') as HTMLElement);
    const subgroup = dispatch.querySelector('[data-group="dispatch-unknown"]') as HTMLElement;
    await user.click(subgroup.querySelector(':scope > summary') as HTMLElement);
    await user.click(subgroup.querySelector('.ny-record > summary') as HTMLElement);
    await waitFor(() =>
      expect(subgroup.querySelector('[data-problem="dispatch_resources"]')).toBeTruthy(),
    );
  });
  it('shows an agent problem that reached you without adding it to owner actions', async () => {
    needs = quiet({
      problems: [
        {
          ...problem('radar-warning', 'agent'),
          kind: 'radar_conflict',
          reached_you: 'Nobody is working on RCP-9',
        },
      ],
    });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    const card = document.querySelector('[data-card="problems"]') as HTMLElement;
    expect(within(card).getByRole('heading', { name: 'Problems · 1' })).toBeTruthy();
    expect(card.querySelector('[data-problem="radar_conflict"]')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Open the item' })).toBeTruthy();
    expect(nav().querySelector('.badge')).toBeNull();
    expect(document.title).toBe('Docket');
    expect(screen.getByText('0 yours to decide')).toBeTruthy();
    expect(screen.getByText('1 agent-owned problem reached you')).toBeTruthy();
    expect(screen.getByText('0 coordinators hold')).toBeTruthy();
    expect(card.querySelectorAll('[data-problem="radar_conflict"]')).toHaveLength(1);
    expect(document.querySelector('.ny-coordinator')).toBeNull();
    expect(document.querySelector('[data-needs-you-total="1"]')).toBeTruthy();
    expect(
      within(stat('needs-you'))
        .getByRole('link', {
          name: '1 agent-owned problem reached you below',
        })
        .getAttribute('href'),
    ).toBe('/#problems');
    expect(within(stat('needs-you')).queryByText(/coordinator hold tracked below/)).toBeNull();
    expect(document.querySelector('#needs-you [aria-live="polite"]')?.textContent).toContain(
      '1 total, 0 yours, 1 agent-owned problem reached you, 0 coordinator holds',
    );
    expect(screen.getByText(/agent-owned problems that reached you are listed below/)).toBeTruthy();
  });
  it('partitions owner, reached-agent and coordinator rows exactly once', async () => {
    needs = quiet({
      problems: [
        problem('owner-warning'),
        {
          ...problem('radar-warning', 'agent'),
          kind: 'radar_conflict',
          reached_you: 'Nobody is working on RCP-9',
        },
        { ...problem('custody-warning', 'agent'), kind: 'dispatch_custody' },
      ],
    });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 3' });
    expect(nav().querySelector('.badge')?.textContent).toContain('1');
    const card = document.querySelector('[data-card="problems"]') as HTMLElement;
    expect(within(card).getByRole('heading', { name: 'Problems · 2' })).toBeTruthy();
    expect(card.querySelectorAll('[data-problem]')).toHaveLength(2);
    const coordinator = document.querySelector('.ny-coordinator') as HTMLElement;
    expect(
      within(coordinator).getByRole('heading', { name: 'Coordinators hold · 1' }),
    ).toBeTruthy();
    const custody = coordinator.querySelector(
      '[data-group="dispatch-custody"]',
    ) as HTMLDetailsElement;
    expect(custody.open).toBe(false);
    expect(coordinator.querySelector('[data-problem]')).toBeNull();
    expect(document.querySelector('[data-needs-you-total="3"]')?.textContent).toContain(
      '1 yours to decide + 1 agent-owned problem reached you + 1 coordinators hold = 3 total',
    );
  });
  it('labels stale counts after a refresh error and keeps the last records reachable', async () => {
    needs = quiet({ problems: [problem('owner-warning')] });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    needsError = true;
    await act(async () => {
      await currentClient.invalidateQueries({ queryKey: queryKeys.family('needsYou') });
    });
    await screen.findByRole('alert');
    expect(screen.getByText(/Showing the last loaded counts/)).toBeTruthy();
    expect(document.querySelector('[data-needs-you-total="1"]')).toBeTruthy();
    expect(document.querySelector('[data-group="owner-problems"]')).toBeTruthy();
  });
  it('returns keyboard focus to the Needs you heading after a successful explicit retry', async () => {
    const user = userEvent.setup();
    needs = quiet({ problems: [problem('owner-warning')] });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    needsError = true;
    await act(async () => {
      await currentClient.invalidateQueries({ queryKey: queryKeys.family('needsYou') });
    });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    retry.focus();
    expect(document.activeElement).toBe(retry);
    needsError = false;
    await user.keyboard('{Enter}');
    const heading = screen.getByRole('heading', { level: 2, name: 'Needs you · 1' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
  it('does not move keyboard focus during an ordinary background refresh', async () => {
    needs = quiet({ problems: [problem('owner-warning')] });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    const navigation = nav();
    navigation.focus();
    expect(document.activeElement).toBe(navigation);
    needs = quiet({ problems: [problem('owner-warning'), problem('second-warning')] });
    await act(async () => {
      await currentClient.invalidateQueries({ queryKey: queryKeys.family('needsYou') });
    });
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 2' });
    expect(document.activeElement).toBe(navigation);
  });
  it('announces a changed full count without raising the owner badge for a coordinator hold', async () => {
    const owner = problem('owner-warning');
    needs = quiet({ problems: [owner] });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    needs = quiet({
      problems: [owner, { ...problem('coordinator-warning', 'agent'), kind: 'wait_missing_wake' }],
    });
    await act(async () => {
      await currentClient.invalidateQueries({ queryKey: queryKeys.family('needsYou') });
    });
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 2' });
    expect(document.title).toBe('(1) Docket');
    const announcement = document.querySelector('#needs-you [aria-live="polite"]');
    expect(announcement?.getAttribute('aria-atomic')).toBe('true');
    expect(announcement?.getAttribute('role')).toBeNull();
    expect(announcement?.classList.contains('sr')).toBe(true);
    expect(announcement?.textContent).toContain('2 total, 1 yours, 1 coordinator hold');
    expect(
      screen.getByText('Since last update: 0 yours, +1 coordinator hold; +1 total.'),
    ).toBeTruthy();
  });
  it('announces a new reached-agent row without changing the owner badge', async () => {
    const owner = problem('owner-warning');
    const reached = {
      ...problem('radar-warning', 'agent'),
      kind: 'radar_conflict' as const,
      reached_you: 'Nobody is working on RCP-9',
    };
    needs = quiet({ problems: [owner] });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    needs = quiet({ problems: [owner, reached] });
    await act(async () => {
      await currentClient.invalidateQueries({ queryKey: queryKeys.family('needsYou') });
    });
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 2' });
    expect(document.title).toBe('(1) Docket');
    expect(
      within(stat('needs-you')).getByText(/1 agent-owned problem reached you below/),
    ).toBeTruthy();
    expect(within(stat('needs-you')).queryByText(/coordinator hold tracked below/)).toBeNull();
    expect(document.querySelector('#needs-you [aria-live="polite"]')?.textContent).toContain(
      '2 total, 1 yours, 1 agent-owned problem reached you, 0 coordinator holds',
    );
    expect(
      screen.getByText(
        'Since last update: 0 yours, agent-owned problems reaching you +1, 0 coordinator holds; +1 total.',
      ),
    ).toBeTruthy();
  });
  it('announces a reached-versus-held change when total and badge stay the same', async () => {
    const agent = { ...problem('radar-warning', 'agent'), kind: 'radar_conflict' as const };
    needs = quiet({ problems: [{ ...agent, reached_you: null }] });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    expect(within(stat('needs-you')).getByText('1 coordinator hold tracked below')).toBeTruthy();
    needs = quiet({ problems: [{ ...agent, reached_you: 'Nobody is working on RCP-9' }] });
    await act(async () => {
      await currentClient.invalidateQueries({ queryKey: queryKeys.family('needsYou') });
    });
    await waitFor(() =>
      expect(document.querySelector('#needs-you [aria-live="polite"]')?.textContent).toContain(
        '1 total, 0 yours, 1 agent-owned problem reached you, 0 coordinator holds',
      ),
    );
    expect(document.title).toBe('Docket');
    expect(nav().querySelector('.badge')).toBeNull();
    expect(
      within(stat('needs-you')).getByText(/1 agent-owned problem reached you below/),
    ).toBeTruthy();
    expect(within(stat('needs-you')).queryByText(/coordinator hold tracked below/)).toBeNull();
    expect(
      screen.getByText(
        'Since last update: 0 yours, agent-owned problems reaching you +1, -1 coordinator hold; 0 total.',
      ),
    ).toBeTruthy();
    expect(document.querySelector('.ny-coordinator')).toBeNull();
    expect(document.querySelectorAll('[data-problem="radar_conflict"]')).toHaveLength(1);
  });
  it('reconciles 83 total, 17 owner actions, and dispatch groups 57 + 2 + 3', async () => {
    const source = busy();
    const row = (
      kind: Problem['kind'],
      id: string,
      who: 'owner' | 'agent',
      reason: string,
    ): Problem => ({
      ...problem(id, who),
      kind,
      reason,
    });
    needs = quiet({
      for_you_now: source.for_you_now.filter((r) => r.kind === 'question'),
      onboarding_reviews: source.onboarding_reviews,
      problems: [
        ...Array.from({ length: 14 }, (_, i) =>
          row('agent_files_drift', `drift-${i}`, 'owner', 'Agent file changed'),
        ),
        row('orphaned_resources', 'held', 'owner', 'Retained resource'),
        ...Array.from({ length: 57 }, (_, i) =>
          row('dispatch_resources', `dispatch-${i}`, 'agent', 'worktree status unknown'),
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          row(
            'dispatch_resources',
            `protected-${i}`,
            'agent',
            'worktree status unknown · changes protected',
          ),
        ),
        ...Array.from({ length: 3 }, (_, i) =>
          row(
            'dispatch_resources',
            `retained-${i}`,
            'agent',
            'agent retained by request · changes protected',
          ),
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          row('dispatch_custody', `custody-${i}`, 'agent', 'dispatch custody unknown'),
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          row('wait_missing_wake', `wake-${i}`, 'agent', 'wake route missing'),
        ),
      ],
    });
    const groups = needsYouProblemGroups(needs);
    const parts = ownerActionParts(needs);
    expect(parts.reviews + parts.questions + parts.decisions + parts.problems).toBe(17);
    expect(groups.dispatchParts.unknown).toHaveLength(57);
    expect(groups.dispatchParts.protected).toHaveLength(2);
    expect(groups.dispatchParts.retained).toHaveLength(3);
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 83' });
    await waitFor(() => expect(nav().querySelector('.badge')?.textContent).toContain('17'));
    expect(document.title).toBe('(17) Docket');
    expect(
      document.querySelector('[data-needs-you-total]')?.getAttribute('data-needs-you-total'),
    ).toBe('83');
    const dispatchGroup = document.querySelector(
      '[data-group="dispatch-resources"]',
    ) as HTMLDetailsElement;
    expect(dispatchGroup.open).toBe(false);
    const user = userEvent.setup();
    await user.click(dispatchGroup.querySelector(':scope > summary') as HTMLElement);
    expect(dispatchGroup.open).toBe(true);
    expect(dispatchGroup.textContent).toContain('57 + 2 + 3 = 62');
    const retained = dispatchGroup.querySelector(
      '[data-group="dispatch-retained"]',
    ) as HTMLDetailsElement;
    await user.click(retained.querySelector(':scope > summary') as HTMLElement);
    await user.click(retained.querySelector('.ny-record > summary') as HTMLElement);
    expect(retained.textContent).toContain('Retained dispatch');
    expect(retained.textContent).toContain('Protected changes');
    expect(dispatchGroup.querySelector('summary button')).toBeNull();
  });
  it('keeps artifact-only and active-only dispatch reasons in unknown custody', async () => {
    const make = (id: string, reason: string): Problem => ({
      ...problem(id, 'agent'),
      kind: 'dispatch_resources',
      reason,
      title: id,
      explanation: { ...explanation, who: 'agent', who_text: 'Coordinator', what: reason },
    });
    needs = quiet({
      problems: [
        make('artifact-only', 'RCP-12 ended in Docket · private artifacts retained'),
        make('active-only', 'RCP-12 ended in Docket · Orca dispatch still active'),
        make('requested', 'RCP-12 ended in Docket · agent retained by request'),
      ],
    });
    const groups = needsYouProblemGroups(needs);
    expect(groups.dispatchParts.unknown.map((p) => p.id)).toEqual(['artifact-only', 'active-only']);
    expect(groups.dispatchParts.protected).toHaveLength(0);
    expect(groups.dispatchParts.retained.map((p) => p.id)).toEqual(['requested']);
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 3' });
    const user = userEvent.setup();
    const dispatch = document.querySelector(
      '[data-group="dispatch-resources"]',
    ) as HTMLDetailsElement;
    await user.click(dispatch.querySelector(':scope > summary') as HTMLElement);
    const unknown = dispatch.querySelector('[data-group="dispatch-unknown"]') as HTMLDetailsElement;
    await user.click(unknown.querySelector(':scope > summary') as HTMLElement);
    expect(unknown.textContent).toContain('artifact-only');
    expect(unknown.textContent).toContain('active-only');
    expect(unknown.textContent).toContain('Unknown custody');
    await user.click(unknown.querySelectorAll('.ny-record > summary')[0] as HTMLElement);
    await user.click(unknown.querySelectorAll('.ny-record > summary')[1] as HTMLElement);
    expect(unknown.textContent).toContain('private artifacts retained');
    expect(unknown.textContent).toContain('Orca dispatch still active');
  });
  it('equals the owner actions shown, and the parts add up to it', async () => {
    renderAt();
    await section();
    const n = needsYouCount(needs);
    expect(n).toBe(8);
    const parts = ownerActionParts(needs);
    expect(parts.reviews + parts.questions + parts.decisions + parts.problems).toBe(n);
    await waitFor(() => expect(nav().querySelector('.badge')?.textContent).toContain(String(n)));
    expect(document.title).toBe(`(${n}) Docket`);
    expect(
      document.querySelector('[data-needs-you-count]')?.getAttribute('data-needs-you-count'),
    ).toBe(String(n));
    expect(screen.getByRole('heading', { level: 2, name: `Needs you · ${n}` })).toBeTruthy();
    expect(within(stat('needs-you')).getByRole('link', { name: `${n} to act on` })).toBeTruthy();
  });

  it('disappears with "Nothing needs you"; agent problems stay on one collapsed line', async () => {
    needs = quiet({ agent_problems: [problem('parked_too_long:RCP-10', 'agent')] });
    renderAt();
    expect(await screen.findByText('Nothing needs you')).toBeTruthy();
    expect(nav().querySelector('.badge')).toBeNull();
    expect(document.title).toBe('Docket');
    const line = screen.getByRole('button', { name: 'Agents are handling 1 problem' });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-more-problems="agents"] [data-problem]')).toBeNull();
    expect(document.querySelector('[data-card="problems"]')).toBeNull();
  });

  it('shows a pending review move in the badge and leaves the empty state only after it clears', async () => {
    needs = quiet({
      review_moves: [
        {
          id: 'rvm_1',
          project: 'RCP',
          item_id: 'RCP-1',
          item_title: 'Review the work',
          hr_item_id: 'hri_1',
          step: 'Check the layout',
          check: 'Run the layout test',
          reason: 'An agent can run it',
          state: 'pending',
          requested_by: 'codex',
          requested_at: AT,
          version: 1,
        },
      ],
    });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' });
    await waitFor(() => expect(nav().querySelector('.badge')?.textContent).toContain('1'));
    expect(document.title).toBe('(1) Docket');
    expect(document.querySelector('[data-review-move-card="rvm_1"]')).toBeTruthy();
    expect(screen.queryByText('Nothing needs you')).toBeNull();

    needs = quiet();
    await act(async () => {
      await currentClient.invalidateQueries({ queryKey: queryKeys.family('needsYou') });
    });
    expect(await screen.findByText('Nothing needs you')).toBeTruthy();
    await waitFor(() => expect(nav().querySelector('.badge')).toBeNull());
    expect(document.title).toBe('Docket');
    expect(document.querySelector('[data-review-move-card="rvm_1"]')).toBeNull();
  });
});

describe('every number links to what is behind it', () => {
  it('the stat cards and the workload', async () => {
    renderAt();
    await section();
    await screen.findByRole('link', { name: '18 items (tickets and epics)' });
    const href = (root: HTMLElement, name: string | RegExp) =>
      within(root).getByRole('link', { name }).getAttribute('href');
    expect(href(stat('completed'), '18 items (tickets and epics)')).toBe(
      '/overview/completed?window=7d',
    );
    expect(href(stat('agents'), '4 being worked')).toBe('/overview/agents_working');
    expect(href(stat('agents'), '3 parked/waiting')).toBe('/overview/agents_waiting');
    expect(href(stat('in-flight'), '23 tickets')).toBe('/overview/in_flight');
    // Decision 57: "Queued 7 · Blocked 5", each to its own filter.
    expect(href(stat('in-flight'), 'Queued 7')).toBe('/work?quick=queued');
    expect(href(stat('in-flight'), 'Blocked 5')).toBe('/work?quick=blocked');
    expect(stat('in-flight').querySelector('[data-wait-counts]')!.textContent).toBe(
      'Queued 7 · Blocked 5',
    );
    const work = document.querySelector('[data-card="workload"]') as HTMLElement;
    expect(href(work, '9 open in Visual')).toBe('/work?epic=RCP-40&quick=active');
    expect(href(work, '2 open in No epic')).toBe('/overview/no_epic');
  });

  it('counts agents as stories, and never shows raw run counts', async () => {
    renderAt();
    await section();
    await screen.findByRole('link', { name: '4 being worked' });
    expect(document.querySelector('[data-card="agents-strip"]')).toBeNull();
    expect(document.querySelector('.overview')?.textContent).not.toMatch(/× 3/);
  });

  it('names the card for what it counts, explains it, and estimates no sessions', async () => {
    renderAt();
    await section();
    await screen.findByRole('link', { name: '4 being worked' });
    const card = screen.getByRole('group', { name: 'Tickets with agents' });
    expect(card.getAttribute('data-stat')).toBe('agents');
    const note = document.getElementById(card.getAttribute('aria-describedby')!)!;
    expect(note.textContent).toContain(AGENTS_NOTE);
    expect(AGENTS_NOTE).toContain('Counts tickets in Docket, not agent sessions.');
    // No number of sessions anywhere on the card or in its note.
    expect(`${card.textContent} ${note.textContent}`).not.toMatch(/\d+\s+(agent )?sessions?/i);
  });

  it('an old /needs-you link lands on the section', async () => {
    const router = renderAt('/needs-you');
    await section();
    expect(router.state.location.pathname).toBe('/');
    expect(router.state.location.hash).toBe('#needs-you');
  });
});

describe('the Agents badge equals the card (decision 43)', () => {
  const agentsLink = () => screen.getByRole('link', { name: /^Agents/ });

  it.each([
    ['all', 'All projects', 4, 3],
    ['RCP', 'one project', 1, 2],
  ])('%s (%s)', async (scope, _name, working, waiting) => {
    byScope = { RCP: quiet({ agents_now: { working: 1, waiting: 2 } }) };
    sessionStorage.setItem(STORAGE_KEYS.scope, scope);
    renderAt();
    const card = await screen.findByRole('link', { name: `${working} being worked` });
    expect(card.closest('[data-stat="agents"]')).toBeTruthy();
    expect(
      within(stat('agents')).getByRole('link', { name: `${waiting} parked/waiting` }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(agentsLink().querySelector('.badge')?.textContent).toContain(String(working)),
    );
    // Parked isn't in the badge, and the badge uses the card's words.
    expect(agentsLink().textContent).toContain(
      working === 1 ? 'ticket being worked' : 'tickets being worked',
    );
    const title = agentsLink().querySelector('.badge')?.getAttribute('title');
    expect(title).toContain('Parked or waiting tickets aren’t counted');
    expect(title).toContain('not agent sessions');
  });

  it('shows no badge when every ticket is parked, though the card says who waits', async () => {
    needs = quiet({ agents_now: { working: 0, waiting: 2 }, agent_counts: { parked: 2 } });
    renderAt();
    await screen.findByRole('link', { name: '0 being worked' });
    expect(screen.getByRole('link', { name: '2 parked/waiting' })).toBeTruthy();
    expect(agentsLink().querySelector('.badge')).toBeNull();
  });

  it('the Agents page says its lists are runs, beside the same ticket count', async () => {
    renderAt('/agents');
    const line = await waitFor(() => {
      const el = document.querySelector('[data-agents-stories]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(line.textContent).toContain('4 tickets being worked');
    expect(line.textContent).toContain('3 parked/waiting');
    expect(line.textContent).toContain('show individual runs');
    await waitFor(() => expect(agentsLink().querySelector('.badge')?.textContent).toContain('4'));
  });
});

describe('the time window', () => {
  it('defaults to 7 days, and remembers the last choice', async () => {
    const user = userEvent.setup();
    renderAt();
    const group = await screen.findByRole('group', { name: 'Time window' });
    expect(within(group).getByRole('button', { name: '7d' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await user.click(within(group).getByRole('button', { name: '30d' }));
    await waitFor(() => expect(asked.some((p) => p.includes('window=30d'))).toBe(true));
    expect(localStorage.getItem(STORAGE_KEYS.overviewWindow)).toBe('30d');
    expect(readOverviewWindow()).toBe('30d');
  });

  it('ignores a bad stored value, and works when storage throws', async () => {
    localStorage.setItem(STORAGE_KEYS.overviewWindow, 'forever');
    expect(readOverviewWindow()).toBe('7d');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readOverviewWindow()).toBe('7d');
    const user = userEvent.setup();
    renderAt();
    const group = await screen.findByRole('group', { name: 'Time window' });
    await user.click(within(group).getByRole('button', { name: '24h' }));
    expect(within(group).getByRole('button', { name: '24h' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });
});

describe('the Completed chart (B56)', () => {
  const bar = (key: string) => document.querySelector(`[data-bar="${key}"]`) as HTMLButtonElement;
  const tip = () => document.querySelector('[data-chart-tip]') as HTMLElement | null;
  const chart = async () => {
    renderAt();
    await screen.findByRole('table', { name: /Items entering Done per day/ });
  };

  it.each([
    [0, [0, 1]],
    [1, [0, 1]],
    [2, [0, 1, 2]],
    [3, [0, 1, 2, 3]],
    [4, [0, 1, 2, 3, 4]],
    [5, [0, 2, 4, 6]],
    [9, [0, 5, 10]],
    [12, [0, 5, 10, 15]],
    [137, [0, 50, 100, 150]],
    [1000, [0, 500, 1000]],
    [12345, [0, 5000, 10000, 15000]],
  ])('axis ticks for a peak of %i', (max, ticks) => {
    expect(axisTicks(max)).toEqual(ticks);
  });

  it('axis ticks are always whole, reach the peak, and stay few', () => {
    for (let max = 0; max <= 2500; max++) {
      const ticks = axisTicks(max);
      expect(ticks.every(Number.isInteger)).toBe(true);
      expect(ticks[0]).toBe(0);
      expect(ticks.at(-1)!).toBeGreaterThanOrEqual(max);
      expect(ticks.length).toBeLessThanOrEqual(5);
    }
  });

  it('draws the axis, and scales the bars to its top tick', async () => {
    await chart();
    const labels = [...document.querySelectorAll('.ov-yaxis span')].map((s) => s.textContent);
    expect(labels).toEqual(['0', '5', '10', '15']);
    expect((bar('2026-11-20').querySelector('i') as HTMLElement).style.height).toBe('80%');
    expect(bar('2026-11-18').querySelector('i')).toBeNull();
  });

  it('hover shows the date, count and linked tickets, with "and N more"', async () => {
    const user = userEvent.setup();
    await chart();
    await user.hover(bar('2026-11-20'));
    const open = tip()!;
    expect(open.textContent).toContain('Nov 20');
    expect(open.textContent).toContain('12 items entered Done');
    const links = within(open).getAllByRole('link');
    expect(links).toHaveLength(6);
    expect(links[0]!.getAttribute('href')).toBe('/items/RCP-41');
    expect(links[0]!.textContent).toContain('Title RCP-41');
    expect(open.textContent).toContain('and 6 more');
    expect(bar('2026-11-20').getAttribute('aria-expanded')).toBe('true');
    expect(bar('2026-11-20').getAttribute('aria-controls')).toBe(open.id);
  });

  it('shows no "more" when every ticket fits, and says none for an empty bucket', async () => {
    const user = userEvent.setup();
    await chart();
    await user.hover(bar('2026-11-19'));
    expect(tip()!.textContent).not.toContain('more');
    await user.hover(bar('2026-11-18'));
    expect(tip()!.textContent).toContain('None entered Done');
    expect(within(tip()!).queryByRole('link')).toBeNull();
  });

  it('stays open while the pointer moves onto it, and closes after it leaves', async () => {
    const user = userEvent.setup();
    await chart();
    await user.hover(bar('2026-11-20'));
    await user.hover(tip()!);
    await new Promise((r) => setTimeout(r, 260));
    expect(tip()).toBeTruthy();
    await user.unhover(tip()!);
    await waitFor(() => expect(tip()).toBeNull());
  });

  it('the keyboard: one tab stop, arrows move, Tab reaches the links, Esc returns', async () => {
    const user = userEvent.setup();
    await chart();
    const stops = [...document.querySelectorAll('[data-bar]')].filter(
      (b) => (b as HTMLElement).tabIndex === 0,
    );
    // The newest bar with tickets is the way in.
    expect(stops).toEqual([bar('2026-11-20')]);
    bar('2026-11-20').focus();
    await waitFor(() => expect(tip()?.dataset.chartTip).toBe('2026-11-20'));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(bar('2026-11-19'));
    await waitFor(() => expect(tip()?.dataset.chartTip).toBe('2026-11-19'));
    expect(bar('2026-11-19').tabIndex).toBe(0);
    expect(bar('2026-11-20').tabIndex).toBe(-1);
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(bar('2026-11-18'));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(bar('2026-11-20'));

    await user.tab();
    expect(document.activeElement?.getAttribute('href')).toBe('/items/RCP-41');
    expect(tip()).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(tip()).toBeNull();
    expect(document.activeElement).toBe(bar('2026-11-20'));
  });

  it('closes when focus leaves the chart', async () => {
    const user = userEvent.setup();
    await chart();
    bar('2026-11-18').focus();
    await waitFor(() => expect(tip()).toBeTruthy());
    await user.tab();
    await waitFor(() => expect(tip()).toBeNull());
  });

  it('stays inside the window at every edge', () => {
    const view = { width: 1024, height: 768 };
    const size = { width: 300, height: 200 };
    const at = (left: number, top: number) => ({
      left,
      width: 12,
      top,
      bottom: top + 132,
    });
    expect(placeTip(at(500, 400), size, view)).toEqual({ left: 356, top: 194 });
    expect(placeTip(at(0, 400), size, view).left).toBe(8);
    expect(placeTip(at(1012, 400), size, view).left).toBe(716);
    // No room above: below it.
    expect(placeTip(at(500, 60), size, view).top).toBe(198);
    // No room either way: as high as fits.
    const short = placeTip(at(500, 60), size, { width: 1024, height: 300 });
    expect(short.top).toBe(92);
  });

  it('the text alternative names the tickets, the overflow and an empty bucket', async () => {
    await chart();
    const table = screen.getByRole('table', { name: /Items entering Done per day/ });
    const row = (name: string) => within(table).getByRole('rowheader', { name }).closest('tr')!;
    expect(row('Nov 18').textContent).toContain('None');
    expect(row('Nov 19').textContent).toContain('RCP-31 Pantry screen');
    expect(row('Nov 20').textContent).toContain('and 6 more');
    expect(
      bucketTicketsText({
        key: 'k',
        label: 'Nov 1',
        count: 3,
        tickets: [{ id: 'RCP-1', title: 'One' }],
      }),
    ).toBe('RCP-1 One; and 2 more');
  });
});

describe('text equivalents', () => {
  it('the comparison says its direction in words and signs', () => {
    expect(deltaText(18, 12, '7d')).toBe('+6 vs the previous 7 days');
    expect(deltaText(3, 5, '24h')).toBe('−2 vs the previous 24 hours');
    expect(deltaText(4, 4, '30d')).toBe('Same as the previous 30 days');
  });

  it('the charts have a sentence, a table and a labelled bar', async () => {
    expect(completedSummary(metrics().completed)).toBe(
      '18 items (tickets and epics) entered Done. Busiest: Nov 20, with 12.',
    );
    expect(completedSummary({ ...metrics().completed, count: 0, buckets: [] })).toBe(
      'No items (tickets or epics) entered Done in this window.',
    );
    expect(workloadText(metrics().workload[0]!)).toBe(
      'Visual: 1 Review, 3 In progress, 3 Ready, 2 Blocked',
    );
    renderAt();
    expect(await screen.findByRole('table', { name: /Items entering Done per day/ })).toBeTruthy();
    expect(
      screen.getByRole('img', { name: 'Visual: 1 Review, 3 In progress, 3 Ready, 2 Blocked' }),
    ).toBeTruthy();
  });

  it('shows no token use or estimated metric', async () => {
    renderAt();
    await screen.findByRole('link', { name: '18 items (tickets and epics)' });
    const stats = document.querySelector('.ov-stats')?.textContent ?? '';
    expect(stats).not.toMatch(/token|estimate/i);
  });
});

describe('computed owner actions', () => {
  it('DKT-659: one entry of two questions counts two in the heading, the group, the parts and the badge', async () => {
    const asked = (id: string, item: string, text: string) => ({
      kind: 'question' as const,
      item_id: item,
      title: 'Ticket',
      project: 'GF',
      question_id: id,
      run_id: 'run_live',
      asked_by: 'implementer',
      text,
      asked_at: AT,
    });
    needs = quiet({
      for_you_now: [
        asked('q1', 'GF-1', 'Which loading window?'),
        asked('q2', 'GF-2', 'Which pier?'),
      ],
      question_groups: [
        {
          item_id: 'GF-10',
          title: 'Production operations',
          project: 'GF',
          needed: [
            {
              id: 'q1',
              item_id: 'GF-1',
              text: 'Which loading window?',
              asked_by: 'implementer',
              asked_at: AT,
              kind: 'plain',
              reach: 'ticket',
              needed_reason: null,
            },
            {
              id: 'q2',
              item_id: 'GF-2',
              text: 'Which pier?',
              asked_by: 'implementer',
              asked_at: AT,
              kind: 'plain',
              reach: 'ticket',
              needed_reason: null,
            },
          ],
          waiting: [
            {
              id: 'q3',
              item_id: 'GF-1',
              text: 'Which paper size?',
              asked_by: 'implementer',
              asked_at: AT,
              waits_for: { item_id: 'GF-4', title: 'Print' },
            },
          ],
          discussion: [],
          unsent: 1,
        },
      ],
      owner_actions: [
        {
          id: 'questions:GF-10',
          kind: 'question',
          reason: '2 unanswered questions',
          action_text: 'Answer 2 questions on GF-10 Production operations.',
          sources: ['q1', 'q2'],
          target: '/items/GF-10',
          item_id: 'GF-10',
          epic: { id: 'GF-10', title: 'Production operations' },
          count: 2,
        },
      ],
    });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 2' });
    const group = document.querySelector('[data-needs-epic-group]')!;
    expect(group.getAttribute('data-count')).toBe('2');
    const entry = group.querySelector('[data-row="question-entry"]')!;
    expect(entry.textContent).toContain('2 questions left, 1 answered');
    expect(
      within(entry as HTMLElement).getByRole('button', { name: 'Send these now' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Can wait · 1' })).toBeTruthy();
    expect(ownerNeedsYouCount(needs)).toBe(2);
    const parts = ownerActionParts(needs);
    expect(parts.questions).toBe(2);
    await waitFor(() => expect(nav().querySelector('.badge')?.textContent).toContain('2'));
  });

  it('groups two epics and a loose ticket and preserves the badge count', async () => {
    needs = quiet({
      for_you_now: [
        {
          kind: 'question',
          item_id: 'GF-3',
          title: 'Loose question',
          project: 'GF',
          question_id: 'q3',
          run_id: 'run_live',
          asked_by: 'implementer',
          text: 'Choose the loose ticket path?',
          asked_at: AT,
        },
      ],
      owner_actions: [
        {
          id: 'ticket:GF-1',
          kind: 'question',
          reason: 'First ask',
          action_text: 'Answer first',
          sources: ['q1'],
          target: '/items/GF-1',
          item_id: 'GF-1',
          epic: { id: 'GF-10', title: 'Production operations' },
        },
        {
          id: 'ticket:GF-2',
          kind: 'question',
          reason: 'Second ask',
          action_text: 'Answer second',
          sources: ['q2'],
          target: '/items/GF-2',
          item_id: 'GF-2',
          epic: { id: 'GF-20', title: 'Design system' },
        },
        {
          id: 'ticket:GF-3',
          kind: 'question',
          reason: 'Loose ask',
          action_text: 'Answer loose',
          sources: ['q3'],
          target: '/items/GF-3',
          item_id: 'GF-3',
          epic: { group: 'no-epic', project: 'GF' },
        },
      ],
    });
    renderAt();
    await screen.findByRole('heading', { level: 2, name: 'Needs you · 3' });
    const groups = document.querySelectorAll('[data-needs-epic-group]');
    expect(groups).toHaveLength(3);
    expect(document.body.textContent).not.toContain('Update production');
    expect(
      [...groups].reduce((sum, group) => sum + Number(group.getAttribute('data-count')), 0),
    ).toBe(3);
    expect(ownerNeedsYouCount(needs)).toBe(3);
  });
  it('renders every API owner action when the current question and packet count is zero', async () => {
    needs = quiet({
      for_you_now: [
        {
          kind: 'question',
          item_id: 'GF-538',
          title: 'Release checks',
          project: 'GF',
          question_id: 'q_release',
          run_id: 'run_ended',
          older: true,
          asked_by: 'producer',
          text: 'Which release path?',
          asked_at: AT,
        },
      ],
      owner_actions: [
        {
          id: 'ticket:GF-538',
          kind: 'question',
          reason: 'Older release question',
          action_text: 'Answer GF-538 release question',
          sources: ['q_release'],
          target: '/items/GF-538',
          item_id: 'GF-538',
        },
        {
          id: 'ticket:GF-611',
          kind: 'question',
          reason: 'Planning approval',
          action_text: 'Approve GF-611 planning',
          sources: ['q_planning'],
          target: '/items/GF-611',
          item_id: 'GF-611',
        },
        {
          id: 'proposal:DKT-workflow',
          kind: 'agent_file',
          reason: 'Workflow proposal',
          action_text: 'Review DKT Workflow proposal',
          sources: ['afp_1'],
          target: '/agent-files?project=DKT',
          item_id: null,
        },
      ],
    });
    renderAt();
    expect(await screen.findByRole('heading', { level: 2, name: 'Needs you · 3' })).toBeTruthy();
    expect(screen.getByText('For you now · 0')).toBeTruthy();
    expect(document.querySelector('[data-owner-actions="3"]')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Answer GF-538 release question' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Approve GF-611 planning' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Review DKT Workflow proposal' })).toBeTruthy();
    expect(screen.getByText('Older questions · 1')).toBeTruthy();
  });

  it('links to other owner items from a scoped view without rendering recorded decisions', async () => {
    sessionStorage.setItem(STORAGE_KEYS.scope, 'RCP');
    needs = quiet({
      owner_actions: [
        {
          id: 'ticket:GF-1',
          kind: 'question',
          reason: 'Open form',
          action_text: 'Confirm GF outcomes',
          sources: ['q_gf'],
          target: '/items/GF-1',
          item_id: 'GF-1',
        },
      ],
      project_decisions: [{ ...busy().project_decisions![0]!, id: 'dcn_gf', project: 'GF' }],
    });
    renderAt();
    expect(await screen.findByText(/1 owner item in other projects/)).toBeTruthy();
    expect(screen.queryByText(/New project-wide decision by claude/)).toBeNull();
  });
  it('shows the engine substatus and next owner in compact owner rows', async () => {
    needs = quiet({
      owner_actions: [
        {
          id: 'ticket:RCP-1',
          kind: 'review',
          reason: 'awaiting_approval',
          action_text: 'Approve the pinned planning set',
          sources: ['workflow:RCP-1'],
          target: '/items/RCP-1?tab=planning',
          item_id: 'RCP-1',
          workflow_state: {
            phase: 'planning',
            status: 'planning',
            substatus: 'awaiting_approval',
            next_owner: 'owner',
            next_action: 'Approve the pinned planning set',
            blocking: [],
            flags: {
              owner_waits: 1,
              problems: 0,
              pinned: false,
              disagrees: false,
              grandfathered: false,
              planning_historical: false,
              planning_legacy: false,
            },
            definition: { id: 'docket-default', version: 2 },
            token: 'ws1.2.RCP-1.1',
          },
        },
      ],
    });
    renderAt();
    expect(await screen.findByText('Item: awaiting_approval')).toBeTruthy();
    expect(screen.getByText('next: you · Approve the pinned planning set')).toBeTruthy();
  });

  it('shows each owner wait action ahead of the item action for packets, questions and scope decisions', async () => {
    const workflow = {
      phase: 'build' as const,
      status: 'ready' as const,
      substatus: 'claimable' as const,
      next_owner: 'implementer' as const,
      next_action: 'Claim and build RCP-12',
      blocking: [],
      flags: {
        owner_waits: 1,
        problems: 0,
        pinned: false,
        disagrees: false,
        grandfathered: false,
        planning_historical: false,
        planning_legacy: false,
      },
      definition: { id: 'docket-default', version: 2 },
      token: 'ws1.2.RCP-12.1',
    };
    needs = quiet({
      owner_actions: [
        {
          id: 'packet:RCP-12',
          kind: 'review',
          reason: 'packet',
          action_text: 'Review the packet for RCP-12',
          sources: ['pkt_12'],
          target: '/items/RCP-12',
          item_id: 'RCP-12',
          workflow_state: workflow,
        },
        {
          id: 'question:RCP-13',
          kind: 'question',
          reason: 'question',
          action_text: 'Answer the owner question on RCP-13',
          sources: ['q_13'],
          target: '/items/RCP-13',
          item_id: 'RCP-13',
          workflow_state: workflow,
        },
        {
          id: 'scope:RCP-14',
          kind: 'scope',
          reason: 'scope',
          action_text: 'Decide the scope for RCP-14',
          sources: ['scope_14'],
          target: '/items/RCP-14',
          item_id: 'RCP-14',
          workflow_state: workflow,
        },
      ],
    });
    renderAt();
    for (const action of [
      'Review the packet for RCP-12',
      'Answer the owner question on RCP-13',
      'Decide the scope for RCP-14',
    ]) {
      expect(await screen.findByText(`next: you · ${action}`)).toBeTruthy();
    }
    expect(screen.getAllByText('Item: claimable')).toHaveLength(3);
    expect(screen.queryByText(/next: implementer/)).toBeNull();
  });
  it('shows the pending review move card from its routed owner action', async () => {
    needs = quiet({
      review_moves: [
        {
          id: 'rvm_1',
          project: 'RCP',
          item_id: 'RCP-1',
          item_title: 'Review the work',
          hr_item_id: 'hri_1',
          step: 'Check the layout',
          check: 'Run the layout test',
          reason: 'An agent can run it',
          state: 'pending',
          requested_by: 'codex',
          requested_at: AT,
          version: 1,
        },
      ],
      owner_actions: [
        {
          id: 'ticket:RCP-1',
          kind: 'review',
          reason: 'Personal review step move requires approval.',
          action_text:
            'Review RCP-1: move “Check the layout” to agent check “Run the layout test”. Approve, request changes, or defer.',
          sources: ['rvm_1'],
          target: '/items/RCP-1',
          item_id: 'RCP-1',
        },
      ],
    });
    renderAt();
    expect(await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' })).toBeTruthy();
    expect(document.querySelector('[data-nav="overview"] .badge')?.textContent).toContain('1');
    expect(document.querySelector('[data-review-move-card="rvm_1"]')).toBeTruthy();
    expect(screen.queryByText('Nothing needs you')).toBeNull();
  });

  it('uses the one routed count and keeps non-owner findings visible without raising the badge', async () => {
    needs = {
      ...busy(),
      owner_actions: [
        {
          id: 'ticket:RCP-1',
          kind: 'review',
          reason: 'Current human review packet',
          action_text: 'Review RCP-1: 2 personal review steps. Approve, request changes, or defer.',
          sources: ['pkt_1'],
          target: '/items/RCP-1',
          item_id: 'RCP-1',
        },
      ],
      handled_by_others: [
        {
          id: 'problem:dispatch_resources:RCP-9',
          kind: 'dispatch_resources',
          reason: 'Custody unknown',
          resolver: 'coordinator',
          next_step: 'Verify exact custody.',
          target: '/items/RCP-9',
          item_id: 'RCP-9',
          escalated: true,
        },
      ],
    };
    renderAt();
    expect(await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' })).toBeTruthy();
    expect(document.querySelector('[data-owner-actions]')?.getAttribute('data-owner-actions')).toBe(
      '1',
    );
    expect(document.querySelector('[data-nav="overview"] .badge')?.textContent).toContain('1');
    expect(screen.getByRole('heading', { name: 'Handled by others · 1' })).toBeTruthy();
    expect(screen.getByText(/Verify exact custody/)).toBeTruthy();
    expect(screen.queryByText('Which way?')).toBeNull();
  });

  it('shows the roadmap suggestion beside the actions without changing the count or badge (DKT-301)', async () => {
    needs = {
      ...busy(),
      owner_actions: [
        {
          id: 'ticket:RCP-1',
          kind: 'review',
          reason: 'Current human review packet',
          action_text: 'Review RCP-1: 2 personal review steps. Approve, request changes, or defer.',
          sources: ['pkt_1'],
          target: '/items/RCP-1',
          item_id: 'RCP-1',
        },
      ],
    };
    renderAt();
    expect(await screen.findByRole('heading', { level: 2, name: 'Needs you · 1' })).toBeTruthy();
    const advice = document.querySelector('[data-roadmap-advice="suggestion"]');
    expect(advice?.textContent).toContain('RCP-30 · rank 2 · needs a producer');
    expect(advice?.querySelector('a')?.getAttribute('href')).toBe('/items/RCP-30');
    expect(
      document.querySelector('[data-needs-you-count]')?.getAttribute('data-needs-you-count'),
    ).toBe('1');
    expect(document.querySelector('[data-nav="overview"] .badge')?.textContent).toContain('1');
    expect(document.getElementById('needs-you')?.textContent).not.toContain('RCP-30');
  });

  it('shows the exact stop and keep choices for a triaged held resource', async () => {
    needs = quiet({
      owner_actions: [
        {
          id: 'resource:rrg_held',
          kind: 'triage',
          reason: 'Producer triage is unresolved.',
          action_text: 'Decide RCP-17 container rrg_held: Stop it or keep it.',
          sources: ['producer-note:42'],
          target: '/#needs-you',
          item_id: 'RCP-17',
          resource_decision: { resource_id: 'rrg_held', triage_seq: 42 },
        },
      ],
    });
    renderAt();
    await userEvent.click(await screen.findByRole('button', { name: 'Stop it' }));
    expect(
      screen.getByText(/The coordinator must verify and stop the exact resource/),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByText(/clears the register hold without a host action/)).toBeTruthy();
  });
});
