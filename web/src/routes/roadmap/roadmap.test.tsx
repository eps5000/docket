// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '../../app/router';
import { ShellStateProvider } from '../../app/ShellState';
import { createAppQueryClient } from '../../app/queryClient';
import { toasts } from '../../lib/undo';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const projects = ['DKT', 'GF'].map((key) => ({
  key,
  name: key,
  short_name: key,
  color: '#336699',
  default_satisfied_when: 'done',
  version: 1,
  created_by: null,
  paused: key === 'GF',
}));
const row = (id: string, rank: number, extra: Record<string, unknown> = {}) => ({
  id,
  project: id.split('-')[0],
  title: `Epic ${id}`,
  rank,
  status: 'planning',
  workflow_state: {
    phase: 'planning',
    substatus: 'shaping',
    next_owner: 'producer',
    next_action: 'Shape',
  },
  blockers: { total: 0, items: [] },
  progress: { done: 0, total: 3, active: 0, queued: 3, blocked: 0 },
  producer: { state: 'none' },
  paused: false,
  held: false,
  unknown: [],
  ...extra,
});
const candidate = (id: string) => ({
  id,
  project: id.split('-')[0],
  title: `Epic ${id}`,
  status: 'inbox',
  rank: null,
});
let ranked = [
  row('DKT-1', 1),
  row('GF-1', 2, {
    blockers: {
      total: 1,
      items: [{ id: 'DKT-1', title: 'Epic DKT-1', status: 'planning', satisfied_when: 'done' }],
    },
  }),
  row('DKT-2', 3),
  row('GF-2', 4, { paused: true }),
];
let candidates = [candidate('GF-3'), candidate('DKT-3')];
let revision = 1;
let conflict = false;
const writes: { route: string; body: Record<string, unknown> }[] = [];

function read(url: URL) {
  const project = url.searchParams.get('project') ?? 'all';
  const limit = Number(url.searchParams.get('limit') ?? 20);
  const candidateLimit = Number(url.searchParams.get('candidate_limit') ?? 20);
  const rankedStart = Number(url.searchParams.get('cursor') ?? 0);
  const candidateStart = Number(url.searchParams.get('candidate_cursor') ?? 0);
  const r = ranked.filter((x) => project === 'all' || x.project === project);
  const c = candidates.filter((x) => project === 'all' || x.project === project);
  return {
    revision,
    project,
    ranked: {
      total: r.length,
      rows: r.slice(rankedStart, rankedStart + limit),
      next_cursor: rankedStart + limit < r.length ? String(rankedStart + limit) : null,
    },
    candidates: {
      total: c.length,
      rows: c.slice(candidateStart, candidateStart + candidateLimit),
      next_cursor:
        candidateStart + candidateLimit < c.length ? String(candidateStart + candidateLimit) : null,
    },
    next_to_start: r.length ? { id: r[0]!.id, rank: r[0]!.rank, reason: 'needs a producer' } : null,
  };
}

beforeEach(() => {
  ranked = [
    row('DKT-1', 1),
    row('GF-1', 2, {
      blockers: {
        total: 1,
        items: [{ id: 'DKT-1', title: 'Epic DKT-1', status: 'planning', satisfied_when: 'done' }],
      },
    }),
    row('DKT-2', 3),
    row('GF-2', 4, { paused: true }),
  ];
  candidates = [candidate('GF-3'), candidate('DKT-3')];
  revision = 1;
  conflict = false;
  writes.length = 0;
  toasts.reset();
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(String(input), 'http://local.test');
      if (url.pathname === '/api/bootstrap')
        return json(200, {
          server_version: '0',
          server_time: '2026-12-08T00:00:00Z',
          projects,
          labels: [],
          counts: { for_you: 0, problems: 0, planning: 0, runs: {} },
          settings: { live_window_s: 180, stale_after_s: 900, lease_s: 1800, undo_window_s: 30 },
          health: { status: 'ready', checks: {} },
        });
      if (url.pathname === '/api/roadmap' && (init?.method ?? 'GET') === 'GET')
        return json(200, read(url));
      if (url.pathname.startsWith('/api/roadmap/') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        writes.push({ route: url.pathname, body });
        if (conflict) {
          conflict = false;
          revision++;
          return json(409, {
            error: {
              code: 'conflict',
              message: 'Stale',
              current: { revision, order: ranked.map((x) => x.id) },
            },
          });
        }
        const id = String(body.epic_id);
        const isCandidate = url.pathname.endsWith('/promote');
        const source = isCandidate
          ? candidates.find((x) => x.id === id)
          : ranked.find((x) => x.id === id);
        if (!source)
          return json(400, { error: { code: 'validation', message: 'Already ranked.' } });
        if (isCandidate) candidates = candidates.filter((x) => x.id !== id);
        ranked = ranked.filter((x) => x.id !== id);
        const anchor = body.before_id
          ? ranked.findIndex((x) => x.id === body.before_id)
          : body.after_id
            ? ranked.findIndex((x) => x.id === body.after_id) + 1
            : ranked.length;
        const place = anchor < 0 ? ranked.length : anchor;
        ranked.splice(place, 0, row(id, 0, isCandidate ? { status: 'inbox' } : {}));
        ranked = ranked.map((x, i) => ({ ...x, rank: i + 1 }));
        revision++;
        return json(200, {
          mutation_id: 'mut_1',
          epic_id: id,
          rank: place + 1,
          revision,
          order: ranked.map((x) => x.id),
        });
      }
      return json(501, { error: { code: 'unavailable', message: 'Not built' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(path = '/roadmap') {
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

describe('roadmap owner page', () => {
  it('reads global ranks, workflow, blockers, progress, paused state and independent candidates', async () => {
    open();
    await screen.findByText('Committed · 4');
    expect(document.querySelectorAll('[data-roadmap-id]').length).toBe(6);
    expect(document.querySelector('[data-roadmap-id="GF-1"]')?.textContent).toContain(
      'Waits on: DKT-1',
    );
    expect(document.querySelector('[data-roadmap-id="GF-2"]')?.textContent).toContain('Paused');
    expect(document.querySelector('[data-roadmap-id="DKT-1"]')?.textContent).toContain(
      '0/3 tickets done',
    );
  });

  it('filters the two lanes without renumbering global ranks', async () => {
    open();
    await screen.findByText('Committed · 4');
    await userEvent
      .setup()
      .selectOptions(screen.getByRole('combobox', { name: 'Roadmap project' }), 'DKT');
    await screen.findByText('Committed · 2');
    expect(document.querySelector('[data-roadmap-id="DKT-2"] .roadmap-rank')?.textContent).toBe(
      '3',
    );
    expect(document.querySelector('[data-roadmap-id="GF-1"]')).toBeNull();
    expect(document.querySelector('[data-roadmap-id="DKT-3"]')).not.toBeNull();
  });

  it('can select all projects when the shell scope is a project', async () => {
    sessionStorage.setItem('docket.scope', 'DKT');
    const router = open();
    await screen.findByText('Committed · 2');
    await userEvent
      .setup()
      .selectOptions(screen.getByRole('combobox', { name: 'Roadmap project' }), 'all');
    await screen.findByText('Committed · 4');
    expect(router.state.location.search).toBe('?project=all');
  });

  it('pages ranked and candidates independently', async () => {
    open('/roadmap?limit=1&candidate_limit=1');
    await screen.findByText('Committed · 4');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next committed page' }));
    await waitFor(() => expect(document.querySelector('[data-roadmap-id="GF-1"]')).not.toBeNull());
    expect(document.querySelector('[data-roadmap-id="GF-3"]')).not.toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next candidates page' }));
    await waitFor(() => expect(document.querySelector('[data-roadmap-id="DKT-3"]')).not.toBeNull());
    expect(document.querySelector('[data-roadmap-id="GF-1"]')).not.toBeNull();
  });

  it('moves by keyboard with current revision, global anchor and an announcement', async () => {
    open();
    await screen.findByText('Committed · 4');
    const target = document.querySelector('[data-roadmap-id="DKT-2"]')!;
    fireEvent.click(target.querySelector('button[data-roadmap-focus]')!);
    await waitFor(() =>
      expect(writes[0]?.body).toMatchObject({
        expected_revision: 1,
        epic_id: 'DKT-2',
        before_id: 'GF-1',
      }),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-roadmap-status]')?.textContent).toBe(
        'DKT-2 moved to global position 2.',
      ),
    );
    expect(toasts.snapshot()[0]?.onUndo).toBeTypeOf('function');
  });

  it('refreshes stale order after a conflict without a second write', async () => {
    conflict = true;
    open();
    await screen.findByText('Committed · 4');
    fireEvent.click(
      document.querySelector('[data-roadmap-id="DKT-2"] button[data-roadmap-focus]')!,
    );
    await waitFor(() =>
      expect(document.querySelector('[data-roadmap-status]')?.textContent).toBe(
        'The order changed. Review the current list and try again.',
      ),
    );
    expect(writes).toHaveLength(1);
  });

  it('states empty and unknown facts rather than inventing an action', async () => {
    ranked = [row('DKT-1', 1, { workflow_state: null, unknown: ['workflow_state'] })];
    candidates = [];
    open();
    await screen.findByText('Committed · 1');
    expect(document.querySelector('[data-roadmap-id="DKT-1"]')?.textContent).toContain(
      'State unknown',
    );
    expect(screen.getByText('No Inbox epics to add.')).toBeTruthy();
  });

  it('shows explicit empty lanes and no next-to-start suggestion', async () => {
    ranked = [];
    candidates = [];
    open();
    await screen.findByText('Committed · 0');
    expect(screen.getByText('No committed epics yet.')).toBeTruthy();
    expect(screen.getByText('No Inbox epics to add.')).toBeTruthy();
    expect(screen.getByText('No committed epic needs a producer.')).toBeTruthy();
  });

  it('refreshes an already-ranked candidate refusal without offering Undo', async () => {
    open();
    await screen.findByText('Candidates · 2');
    candidates = candidates.filter((item) => item.id !== 'GF-3');
    await userEvent
      .setup()
      .click(document.querySelector('[data-roadmap-id="GF-3"] [data-roadmap-focus]')!);
    await userEvent
      .setup()
      .selectOptions(screen.getByRole('combobox', { name: 'Destination for GF-3' }), 'DKT-1');
    await waitFor(() =>
      expect(document.querySelector('[data-roadmap-status]')?.textContent).toBe(
        'The order changed. Review the current list and try again.',
      ),
    );
    expect(writes).toHaveLength(1);
    expect(toasts.snapshot().some((toast) => toast.onUndo)).toBe(false);
  });
});
