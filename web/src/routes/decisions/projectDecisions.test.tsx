// @vitest-environment jsdom
/**
 * Decision 38 (B44): a ticket or epic lists its own scopes' decisions and
 * one "N project decisions also apply · View" line instead of the project
 * ones; the project Decisions page with *All* / *Needs your review*, its
 * actions and their Undo, and `?decision=`; recorded decisions create no Needs You cards.
 * The switcher still opens *Project decisions*.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DecisionRecord, GrantHistoryRow, OwnerGrant } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { appRoutes } from '../../app/router';
import { ShellStateProvider } from '../../app/ShellState';
import { STORAGE_KEYS } from '../../lib/persistence';
import { toasts } from '../../lib/undo';
import { DecisionsPanel } from '../shared/DecisionsPanel';
import { QuestionBanner } from '../items/ItemBanners';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const rec = (id: string, over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  id,
  project: 'RCP',
  scope: { kind: 'project', id: null },
  title: `Title ${id}`,
  decision_md: `Text of ${id}.`,
  rationale_md: null,
  authority: 'agent',
  author: 'claude',
  status: 'active',
  supersedes_id: null,
  superseded_by_id: null,
  created_at: '2026-11-20T10:00:00.000Z',
  confirmed_at: null,
  version: 1,
  ...over,
});

let pageRecords: DecisionRecord[] = [];
/** DKT-570: what `scope_kind=all` returns, the decisions for every project. */
let everyRecords: DecisionRecord[] = [];
let grantRecords: OwnerGrant[] = [];
let grantHistoryRows: GrantHistoryRow[] = [];
let staleGrantSource = false;
const calls: { method: string; path: string; body: unknown }[] = [];

beforeEach(() => {
  everyRecords = [];
  grantRecords = [];
  grantHistoryRows = [];
  staleGrantSource = false;
  toasts.reset();
  calls.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      const method = init?.method ?? 'GET';
      calls.push({
        method,
        path,
        body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null,
      });
      const route = path.split('?')[0];
      if (route === '/api/bootstrap') {
        return json(200, {
          server_version: '0.0.0',
          server_time: '2026-11-20T10:00:00.000Z',
          projects: [
            {
              key: 'RCP',
              name: 'Sample · Recipe App',
              short_name: 'Recipes',
              color: '#3b5bdb',
              default_satisfied_when: 'done',
              version: 1,
            },
          ],
          labels: [],
          counts: { for_you: 0, problems: 0, planning: 0, runs: {} },
          settings: { live_window_s: 180, stale_after_s: 900, lease_s: 1800, undo_window_s: 30 },
          health: { status: 'ready', checks: {} },
        });
      }
      if (route === '/api/decisions' && method === 'GET') {
        const every = path.includes('scope_kind=all');
        return json(200, { items: every ? everyRecords : pageRecords, next_cursor: null });
      }
      if (route === '/api/grants' && method === 'GET') {
        return json(200, { grants: grantRecords });
      }
      if (route === '/api/grants/history' && method === 'GET') {
        return json(200, { grants: grantHistoryRows, next_cursor: null });
      }
      if (route === '/api/grants' && method === 'POST') {
        if (staleGrantSource)
          return json(409, {
            error: { code: 'conflict', message: 'Source changed. Read it again.' },
          });
        return json(200, { mutation_id: 'mut_grant', grant: grantRecords[0] });
      }
      if (route === '/api/decisions' && method === 'POST') {
        return json(200, {
          mutation_id: 'mut_3',
          decision: rec('dec_replacement', { authority: 'owner' }),
        });
      }
      if (/^\/api\/decisions\/[^/]+\/build$/.test(route ?? '') && method === 'POST') {
        return json(200, {
          mutation_id: 'mut_build',
          decision: rec('dec_o', { building_ticket_id: 'RCP-22', build_kind: 'code' }),
        });
      }
      const confirm = /^\/api\/decisions\/([^/]+)\/confirm$/.exec(route ?? '');
      if (confirm) {
        return json(200, {
          mutation_id: 'mut_1',
          decision: rec(confirm[1]!, { authority: 'owner' }),
        });
      }
      if (route === '/api/decisions/acknowledge') {
        return json(200, { mutation_id: 'mut_2', decisions: [] });
      }
      if (/^\/api\/decisions\/[^/]+\/withdraw$/.test(route ?? '')) {
        return json(200, {
          mutation_id: 'mut_4',
          decision: rec('dec_relay', { status: 'withdrawn' }),
        });
      }
      if (route?.startsWith('/api/mutations/')) return json(200, { undone: true });
      return json(501, { error: { code: 'unavailable', message: `No fake for ${route}` } });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wrap(children: ReactNode) {
  const client = createAppQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderAt(path: string) {
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <ShellStateProvider>
        <RouterProvider router={router} />
      </ShellStateProvider>
    </QueryClientProvider>,
  );
  return router;
}

const rowTitles = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('.decrow .dt')).map((e) => e.textContent);

const ownerSource = rec('dec_owner', {
  authority: 'owner',
  author: 'owner',
  source_event_seq: 412,
  scope: { kind: 'item', id: 'RCP-12' },
  version: 3,
});
const grant = (over: Partial<OwnerGrant> = {}): OwnerGrant => ({
  id: 'grt_1',
  project: 'RCP',
  scope: { kind: 'item', id: 'RCP-12' },
  descendants: [],
  source_event_seq: 412,
  source_version: 3,
  source_ref: 'dec_owner',
  source_kind: 'decision',
  operation: 'deploy',
  target: 'service',
  environment: 'dev',
  role: 'implementer',
  required_outcome: 'Healthy service',
  red_lines: [{ operation: 'delete' }],
  delegated_choices: ['rerun a local check'],
  owner_only_choices: ['change host'],
  max_uses: 2,
  uses_taken: 1,
  expires_at: '2099-01-01T00:00:00.000Z',
  status: 'active',
  supersedes_id: null,
  confirmed_at: '2026-12-01T00:00:00.000Z',
  version: 1,
  ...over,
});

describe('source-pinned typed grants', () => {
  const place = { kind: 'ticket' as const, project: 'RCP', id: 'RCP-12', epic: null };

  it('a new agent provider keeps its decision agent-owned and leaves the owner grant unchanged', async () => {
    grantRecords = [grant()];
    const agentDecision = (author: string) =>
      rec('dec_provider', {
        scope: { kind: 'item', id: 'RCP-12' },
        authority: 'agent',
        author,
        title: 'Routine provider choice',
      });
    const client = createAppQueryClient();
    const view = (author: string) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <DecisionsPanel place={place} records={[ownerSource, agentDecision(author)]} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(view('codex'));
    await waitFor(() => expect(document.querySelector('[data-grant="grt_1"]')).toBeTruthy());
    const owner = document.querySelector('[data-decision="dec_owner"]') as HTMLElement;
    const agent = document.querySelector('[data-decision="dec_provider"]') as HTMLElement;
    expect(within(owner).getByText('Owner')).toBeTruthy();
    expect(within(owner).getByRole('button', { name: 'Prepare grant' })).toBeTruthy();
    expect(within(agent).getByText('Agent · codex')).toBeTruthy();
    rerender(view('claude'));
    expect(within(agent).getByText('Agent · claude')).toBeTruthy();
    expect(within(agent).queryByText('Owner')).toBeNull();
    expect(within(agent).queryByRole('button', { name: 'Prepare grant' })).toBeNull();
    expect(within(owner).getByText('Owner')).toBeTruthy();
    expect(within(owner).getByRole('button', { name: 'Prepare grant' })).toBeTruthy();
    expect(document.querySelector('[data-grant="grt_1"]')?.textContent).toContain(
      'Active · grt_1 v1',
    );
    expect(document.querySelector('[data-grant="grt_1"]')?.textContent).toContain(
      'Source: decision dec_owner',
    );
  });

  it('keeps empty grant panels quiet and explains missing form fields on submit', async () => {
    const user = userEvent.setup();
    wrap(<DecisionsPanel place={place} records={[ownerSource]} />);
    await waitFor(() => expect(screen.queryByText('Loading grant history…')).toBeNull());
    expect(screen.queryByText('No active typed grants for this item.')).toBeNull();
    expect(screen.queryByText('No confirmed grants recorded for this item.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Prepare grant' }));
    const review = screen.getByRole('button', { name: 'Review typed grant' });
    expect(review).toHaveProperty('disabled', false);
    await user.click(review);
    expect(screen.getByRole('alert').textContent).toContain(
      'Complete every exact field and choose a valid expiry.',
    );
  });

  it('shows redacted owner history with status, reason, source and version', async () => {
    grantHistoryRows = [
      {
        id: 'grt_older',
        version: 2,
        status: 'invalid_source',
        reason: 'source_changed',
        scope: { kind: 'item', id: 'RCP-12' },
        source_kind: 'decision',
        source_ref: 'dec_owner',
        source_event_seq: 412,
        source_version: 3,
        max_uses: 2,
        uses_taken: 1,
        expires_at: '2099-01-01T00:00:00.000Z',
        confirmed_at: '2026-12-01T00:00:00.000Z',
        supersedes_id: null,
      },
    ];
    wrap(<DecisionsPanel place={place} records={[]} />);
    const history = await screen.findByLabelText('Grant history');
    expect(history.textContent).toContain('grt_older · version 2 · invalid source');
    expect(history.textContent).toContain('Source changed; grant no longer applies');
    expect(history.textContent).toContain('event 412, version 3');
    expect(history.textContent).not.toContain('private/path');
  });

  it('shows a proposed grant and sends the reviewed source/version and exact bounds', async () => {
    const user = userEvent.setup();
    grantRecords = [grant()];
    wrap(<DecisionsPanel place={place} records={[ownerSource]} />);
    expect(screen.getByText('Source event 412 · v3')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Prepare grant' }));
    expect(screen.getByText('Proposed grant · no authority until you confirm it.')).toBeTruthy();
    await user.type(screen.getByLabelText('Exact operation'), 'deploy');
    await user.type(screen.getByLabelText('Exact target'), 'service');
    await user.type(screen.getByLabelText('Environment'), 'dev');
    expect(
      Array.from(screen.getByRole('combobox', { name: 'Role' }).querySelectorAll('option')).map(
        (option) => option.value,
      ),
    ).toEqual(['agent']);
    await user.type(screen.getByLabelText('Required outcome'), 'Healthy service');
    await user.type(
      screen.getByLabelText('Red lines (one per line: operation | target | environment)'),
      'delete',
    );
    await user.type(
      screen.getByLabelText('Delegated routine choices (one per line)'),
      'rerun a local check',
    );
    await user.type(screen.getByLabelText('Owner-only choices (one per line)'), 'change host');
    await user.type(screen.getByLabelText('Expiry'), '2099-01-01T00:00');
    await user.click(screen.getByRole('button', { name: 'Review typed grant' }));
    expect(
      screen.getByText(/Source event 412 · source version 3 · decision dec_owner/),
    ).toBeTruthy();
    expect(screen.getByText(/Use limit: 1 · Expires:/)).toBeTruthy();
    expect(calls.filter((x) => x.method === 'POST' && x.path === '/api/grants')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Confirm typed grant' }));
    await waitFor(() =>
      expect(
        calls.find((x) => x.method === 'POST' && x.path === '/api/grants')?.body,
      ).toMatchObject({
        source_event_seq: 412,
        source_version: 3,
        source_ref: 'dec_owner',
        operation: 'deploy',
        target: 'service',
        environment: 'dev',
        role: 'agent',
        red_lines: [{ operation: 'delete' }],
        delegated_choices: ['rerun a local check'],
        owner_only_choices: ['change host'],
        max_uses: 1,
      }),
    );
  });

  it('refuses a stale source without showing a confirmed result', async () => {
    const user = userEvent.setup();
    staleGrantSource = true;
    wrap(<DecisionsPanel place={place} records={[ownerSource]} />);
    await user.click(screen.getByRole('button', { name: 'Prepare grant' }));
    await user.type(screen.getByLabelText('Exact operation'), 'deploy');
    await user.type(screen.getByLabelText('Exact target'), 'service');
    await user.type(screen.getByLabelText('Environment'), 'dev');
    await user.type(screen.getByLabelText('Required outcome'), 'Healthy service');
    await user.type(screen.getByLabelText('Expiry'), '2099-01-01T00:00');
    await user.click(screen.getByRole('button', { name: 'Review typed grant' }));
    await user.click(screen.getByRole('button', { name: 'Confirm typed grant' }));
    expect(await screen.findByText('Source changed. Read it again.')).toBeTruthy();
    expect(screen.queryByText('Confirmed typed grant. Action-time checks still apply.')).toBeNull();
  });

  it('keeps unvalidated owner source unavailable and labels active grant limits', async () => {
    grantRecords = [grant()];
    wrap(
      <DecisionsPanel
        place={place}
        records={[
          rec('old', {
            authority: 'owner',
            author: 'owner',
            source_event_seq: null,
            scope: { kind: 'item', id: 'RCP-12' },
          }),
        ]}
      />,
    );
    expect(screen.getByText('Source unavailable')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Prepare grant' })).toBeNull();
    await waitFor(() => expect(document.querySelectorAll('[data-grant]')).toHaveLength(1));
    expect(document.querySelector('[data-grant="grt_1"]')?.textContent).toContain('Active');
    expect(document.querySelector('[data-grant="grt_1"]')?.textContent).toContain('Uses: 1 of 2');
  });
});

it('keeps coordinator relay distinct from answer delivery', () => {
  const question = {
    id: 'q_1',
    text: 'Choose the path?',
    asked_at: '2026-12-01T00:00:00.000Z',
    answer: 'Chose: wait',
    answered_at: '2026-12-01T01:00:00.000Z',
  };
  const { rerender } = render(
    <QuestionBanner
      itemId="RCP-12"
      question={question}
      agent="codex"
      unread={false}
      links={{ blocks: [], blocked_by: [], relates: [] }}
      status={{
        question_id: 'q_1',
        answered_at: question.answered_at,
        coordinator: 'claude · coordinator',
        relay_state: 'acknowledged',
        relay_attempt_count: 1,
        relay_acknowledged_at: '2026-12-01T01:01:00.000Z',
        delivered_at: null,
        read_by_agent_at: null,
      }}
    />,
  );
  expect(screen.getByText(/Coordinator: claude · coordinator/)).toBeTruthy();
  expect(screen.getByText(/Coordinator relay acknowledged/)).toBeTruthy();
  expect(screen.queryByText(/Answer delivered to the asking agent at/)).toBeNull();
  rerender(
    <QuestionBanner
      itemId="RCP-12"
      question={question}
      agent="codex"
      unread={false}
      links={{ blocks: [], blocked_by: [], relates: [] }}
      status={{
        question_id: 'q_1',
        answered_at: question.answered_at,
        coordinator: 'claude · coordinator',
        relay_state: 'acknowledged',
        relay_attempt_count: 1,
        relay_acknowledged_at: '2026-12-01T01:01:00.000Z',
        delivered_at: '2026-12-01T01:02:00.000Z',
        read_by_agent_at: '2026-12-01T01:02:00.000Z',
      }}
    />,
  );
  expect(screen.getByText(/Answer delivered to the asking agent at/)).toBeTruthy();
});

describe('ticket and epic Decisions: own scopes, project ones as one line', () => {
  const ticket = {
    kind: 'ticket' as const,
    project: 'RCP',
    id: 'RCP-12',
    epic: { id: 'RCP-1', title: 'Meal planning MVP' },
  };
  const records = [
    rec('dec_p1', { title: 'Prototypes for owner review' }),
    rec('dec_p2', { title: 'Open with no commands', authority: 'owner', author: 'owner' }),
    rec('dec_p3', { title: 'Old project rule', status: 'withdrawn' }),
    rec('dec_e', { title: 'Units are metric', scope: { kind: 'epic', id: 'RCP-1' } }),
    rec('dec_l', { title: 'Tokens v2', scope: { kind: 'label', id: 'ui-refresh' } }),
    rec('dec_i', { title: 'Drop targets 44 px', scope: { kind: 'item', id: 'RCP-12' } }),
    rec('dec_i2', {
      title: 'Old item rule',
      scope: { kind: 'item', id: 'RCP-12' },
      status: 'superseded',
    }),
  ];

  it('lists the item, epic and label decisions with chips, and counts the active project ones', async () => {
    const user = userEvent.setup();
    wrap(<DecisionsPanel place={ticket} records={records} hideWhenEmpty />);
    const sec = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    expect(rowTitles(sec)).toEqual(['Units are metric', 'Tokens v2', 'Drop targets 44 px']);
    expect(sec.textContent).toContain('◆ Meal planning MVP');
    expect(sec.textContent).toContain('#ui-refresh');
    expect(sec.textContent).toContain('This item');
    expect(sec.textContent).not.toContain('Prototypes for owner review');
    expect(within(sec).queryByText('Project')).toBeNull();
    // The header counts what's listed.
    expect(sec.querySelector('.sechead')!.textContent).toContain('3 in scope · 3 by agents');
    // Two active project decisions (the withdrawn one doesn't count).
    const line = sec.querySelector('[data-also-apply]') as HTMLElement;
    expect(line.textContent).toBe('2 project decisions also apply · View');
    const view = within(line).getByRole('link', { name: 'View RCP project decisions' });
    expect(view.getAttribute('href')).toBe('/projects/RCP/decisions');
    // The toggle covers only what's listed: one superseded item record.
    await user.click(
      within(sec).getByRole('button', { name: 'Show retired, withdrawn and superseded (1)' }),
    );
    expect(rowTitles(sec)).toEqual([
      'Units are metric',
      'Tokens v2',
      'Drop targets 44 px',
      'Old item rule',
    ]);
  });

  it('with only project decisions, a ticket shows the line alone; with none, nothing', () => {
    const { unmount } = wrap(
      <DecisionsPanel place={ticket} records={[records[0]!]} hideWhenEmpty />,
    );
    const sec = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    expect(sec.querySelector('[data-also-apply]')!.textContent).toBe(
      '1 project decision also applies · View',
    );
    expect(sec.querySelector('.empty')).toBeNull();
    expect(rowTitles(sec)).toEqual([]);
    unmount();
    wrap(<DecisionsPanel place={ticket} records={[records[2]!]} hideWhenEmpty />);
    expect(document.querySelector('section[data-section="decisions"]')).toBeNull();
  });

  it('an epic lists its own and its labels’, with "This epic" and "#label" chips', () => {
    wrap(
      <DecisionsPanel
        place={{ kind: 'epic', project: 'RCP', id: 'RCP-1', title: 'Meal planning MVP' }}
        records={records.filter((r) => r.scope.kind !== 'item')}
      />,
    );
    const sec = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    expect(rowTitles(sec)).toEqual(['Units are metric', 'Tokens v2']);
    const chips = Array.from(sec.querySelectorAll('.decrow .chip')).map((c) => c.textContent);
    expect(chips).toEqual(['This epic', '#ui-refresh']);
    expect(sec.querySelector('[data-also-apply]')!.textContent).toBe(
      '2 project decisions also apply · View',
    );
  });

  it('a label or project section lists what it is given, with no line', () => {
    wrap(
      <DecisionsPanel
        place={{ kind: 'project', project: 'RCP', name: 'Recipes' }}
        records={records.filter((r) => r.scope.kind === 'project')}
      />,
    );
    const sec = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    expect(rowTitles(sec)).toEqual(['Prototypes for owner review', 'Open with no commands']);
    expect(sec.querySelector('[data-also-apply]')).toBeNull();
  });

  it('shows retirement evidence and submits a building ticket link', async () => {
    const user = userEvent.setup();
    wrap(
      <DecisionsPanel
        place={{ kind: 'project', project: 'RCP', name: 'Recipes' }}
        records={[
          rec('dec_o', { title: 'Temporary rule', authority: 'owner', author: 'owner' }),
          rec('dec_old', {
            title: 'Delivered rule',
            status: 'retired',
            building_ticket_id: 'RCP-20',
            build_kind: 'code',
            build_state: 'retired',
            retired_by: 'running build 1.2.3 (abc)',
          }),
        ]}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Show retired, withdrawn and superseded (1)' }),
    );
    expect(screen.getByText(/Built by RCP-20/).textContent).toContain('running build 1.2.3');
    const row = document.querySelector('[data-decision="dec_o"]') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Building ticket' }));
    await user.type(within(row).getByRole('textbox', { name: 'Building ticket' }), 'RCP-22');
    await user.click(within(row).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/decisions/dec_o/build',
        body: { building_ticket_id: 'RCP-22', build_kind: 'code', expected_version: 1 },
      }),
    );
  });
});

describe('the project Decisions page', () => {
  beforeEach(() => {
    pageRecords = [
      rec('dec_o', { title: 'Follow the constitution', authority: 'owner', author: 'owner' }),
      rec('dec_a', { title: 'Prototypes for owner review' }),
      rec('dec_w', { title: 'Withdrawn one', status: 'withdrawn' }),
    ];
  });

  it('lists every project decision; Needs your review shows agents’ unconfirmed ones', async () => {
    const user = userEvent.setup();
    const router = renderAt('/projects/RCP/decisions');
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Project decisions · Sample · Recipe App',
      }),
    ).toBeTruthy();
    // waitFor only retries on a throw, so a section not rendered yet must fail the check.
    const sec = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('section[data-section="decisions"]');
      expect(el).not.toBeNull();
      return el!;
    });
    await waitFor(() =>
      expect(rowTitles(sec)).toEqual(['Follow the constitution', 'Prototypes for owner review']),
    );
    expect(calls.find((c) => c.path.startsWith('/api/decisions?'))!.path).toContain(
      'scope_kind=project',
    );
    const review = screen.getByRole('button', { name: 'Needs your review (1)' });
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(review);
    expect(review.getAttribute('aria-pressed')).toBe('true');
    expect(router.state.location.search).toBe('?filter=review');
    const after = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    expect(rowTitles(after)).toEqual(['Prototypes for owner review']);
    expect(within(after).queryByRole('button', { name: /Show withdrawn/ })).toBeNull();
    // + Record a decision is scoped to the project.
    await user.click(within(after).getByRole('button', { name: '+ Record a decision' }));
    expect(after.querySelector('[data-scope]')!.textContent).toBe('Project');
  });

  it('Confirm posts with the version and offers Undo', async () => {
    const user = userEvent.setup();
    renderAt('/projects/RCP/decisions?filter=review');
    const row = await waitFor(() => {
      const el = document.querySelector('[data-decision="dec_a"]') as HTMLElement | null;
      expect(el).toBeTruthy();
      return el!;
    });
    await user.click(within(row).getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/api/decisions/dec_a/confirm')).toBe(true),
    );
    expect(calls.find((c) => c.path === '/api/decisions/dec_a/confirm')!.body).toEqual({
      expected_version: 1,
    });
    const toast = await waitFor(() => {
      const t = toasts.snapshot().find((x) => x.message.startsWith('Confirmed'));
      expect(t?.onUndo).toBeTruthy();
      return t!;
    });
    expect(toast.message).toBe(
      'Confirmed “Prototypes for owner review”. It is now an owner decision.',
    );
    act(() => toast.onUndo!());
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/api/mutations/mut_1/undo')).toBe(
        true,
      ),
    );
  });

  it('?decision= focuses that record', async () => {
    renderAt('/projects/RCP/decisions?decision=dec_a');
    await waitFor(() => {
      const el = document.querySelector('[data-decision="dec_a"]');
      expect(document.activeElement).toBe(el);
      expect(el!.classList.contains('focused')).toBe(true);
    });
  });

  it('?decision= keeps focus when the records are already cached (the shell moves it first)', async () => {
    const router = renderAt('/projects/RCP/decisions');
    await waitFor(() => expect(document.querySelector('[data-decision="dec_a"]')).toBeTruthy());
    await act(() => router.navigate('/settings'));
    await act(() => router.navigate('/projects/RCP/decisions?decision=dec_a'));
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('[data-decision="dec_a"]')),
    );
  });

  it('?decision= on a withdrawn record shows the inactive ones, so the link lands', async () => {
    renderAt('/projects/RCP/decisions?decision=dec_w');
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('[data-decision="dec_w"]')),
    );
    expect(
      screen.getByRole('button', { name: /^Hide retired, withdrawn and superseded/ }),
    ).toBeTruthy();
  });

  it('stays open when Decisions was collapsed on a ticket, and shows which filter is on', async () => {
    localStorage.setItem(STORAGE_KEYS.collapsed, JSON.stringify({ decisions: true }));
    renderAt('/projects/RCP/decisions?decision=dec_a');
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('[data-decision="dec_a"]')),
    );
    const sec = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    expect(sec.querySelector('button.sectog')).toBeNull();
    expect(within(sec).getByRole('heading', { name: 'Decisions' })).toBeTruthy();
    const group = screen.getByRole('group', { name: 'Show decisions' });
    expect(group.classList.contains('seg')).toBe(true);
  });

  it('an unknown project says so', async () => {
    renderAt('/projects/NOPE/decisions');
    expect(await screen.findByText(/There’s no project NOPE\./)).toBeTruthy();
  });

  it('the switcher offers Project decisions once a project is chosen', async () => {
    const user = userEvent.setup();
    const router = renderAt('/settings');
    // All projects: no Project decisions entry.
    await user.click(await screen.findByRole('button', { name: /^Project/ }));
    const menu = screen.getByRole('menu', { name: 'Choose project' });
    const entries = (m: HTMLElement) =>
      Array.from(m.querySelectorAll('[role="menuitem"]')).map((b) => b.textContent);
    expect(entries(menu)).toEqual(['New project']);
    await user.click(within(menu).getByRole('menuitemradio', { name: /Recipes/ }));
    await user.click(screen.getByRole('button', { name: /^Project/ }));
    const again = screen.getByRole('menu', { name: 'Choose project' });
    expect(entries(again)).toEqual(['Project decisions', 'New project']);
    await user.click(within(again).getByRole('menuitem', { name: 'Project decisions' }));
    expect(router.state.location.pathname).toBe('/projects/RCP/decisions');
  });
});

describe('DKT-570: every project, and an epic’s tickets’ answers', () => {
  const everywhere = rec('dec_all', {
    title: 'Deleted things stay for 30 days',
    scope: { kind: 'all', id: null },
    authority: 'owner',
    author: 'owner',
  });
  const onTicket = rec('dec_t', {
    title: 'Where do ticked-off items go?',
    scope: { kind: 'item', id: 'RCP-17' },
    authority: 'owner',
    author: 'owner',
  });

  it('a ticket shows the decisions for every project as one line, linked to their section', () => {
    wrap(
      <DecisionsPanel
        place={{ kind: 'ticket', project: 'RCP', id: 'RCP-17', epic: null }}
        records={[everywhere]}
        hideWhenEmpty
      />,
    );
    const sec = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    expect(rowTitles(sec)).toEqual([]);
    const line = sec.querySelector('[data-every-project]')!;
    expect(line.textContent).toBe('1 decision for every project also applies · View');
    expect(line.querySelector('a')!.getAttribute('href')).toBe(
      '/projects/RCP/decisions#every-project',
    );
    expect(sec.querySelector('[data-also-apply]')).toBeNull();
  });

  it('an epic lists the answers on its tickets under each ticket', () => {
    wrap(
      <DecisionsPanel
        place={{ kind: 'epic', project: 'RCP', id: 'RCP-1', title: 'Meal planning MVP' }}
        records={[rec('dec_e', { scope: { kind: 'epic', id: 'RCP-1' } }), onTicket]}
      />,
    );
    const sec = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    const group = within(sec).getByRole('group', { name: 'Decisions on its tickets' });
    expect(within(group).getByRole('heading', { name: 'On its tickets' })).toBeTruthy();
    const ticket = within(group).getByRole('group', { name: 'RCP-17' });
    expect(within(ticket).getByRole('link', { name: 'RCP-17' })).toBeTruthy();
    expect(rowTitles(ticket)).toEqual(['Where do ticked-off items go?']);
    expect(sec.querySelector('.sectog')!.textContent).toContain('1 in scope');
  });

  it('the project page has a section of its own for every project', async () => {
    pageRecords = [rec('dec_p', { title: 'Project rule' })];
    everyRecords = [everywhere];
    renderAt('/projects/RCP/decisions');
    const sec = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('section#every-project');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(within(sec).getByRole('heading', { name: 'Every project' })).toBeTruthy();
    await waitFor(() => expect(rowTitles(sec)).toEqual(['Deleted things stay for 30 days']));
    const own = document.querySelector('section[data-section="decisions"]') as HTMLElement;
    expect(rowTitles(own)).toEqual(['Project rule']);
    expect(calls.some((c) => c.path.includes('scope_kind=all'))).toBe(true);
  });
});
