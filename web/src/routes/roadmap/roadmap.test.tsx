// @vitest-environment jsdom
/**
 * The Roadmap page (DKT-292 S3, FR-001/002/004/006; UI_SPEC §6.1f): the one
 * global order read from `GET /api/roadmap`, and the owner's keyboard path
 * (Move earlier/later, Move to…, Add to roadmap…) through the S1b owner
 * routes, with polite announcements, restored focus and Undo. Each test is
 * named for the frozen S3 fixture variant it covers (`dkt-302-s3-frozen-v1`);
 * the in-memory server below applies the same global-order rules as the real
 * one (revision, global anchors, unchanged moves, revision-bound cursors).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../../app/queryClient';
import { appRoutes } from '../../app/router';
import { ShellStateProvider } from '../../app/ShellState';
import { toasts } from '../../lib/undo';
import { POINTER_HINT } from './useRoadmapPointer';

// ---- The frozen fixture (dkt-302-s3-frozen-v1): ranked rows, candidates, and the facts each carries ----

interface FixtureRow {
  id: string;
  project: string;
  status: string;
  phase: string;
  next_owner: string;
  blockers: number;
  progress: { done: number; total: number };
  paused?: boolean;
  held?: boolean;
  blocker_primitive?: { from: string };
}

const RANKED: FixtureRow[] = [
  {
    id: 'DKT-1',
    project: 'DKT',
    status: 'planning',
    phase: 'planning',
    next_owner: 'producer',
    blockers: 0,
    progress: { done: 0, total: 3 },
  },
  {
    id: 'GF-1',
    project: 'GF',
    status: 'ready',
    phase: 'build',
    next_owner: 'implementer',
    blockers: 1,
    progress: { done: 2, total: 6 },
    blocker_primitive: { from: 'DKT-1' },
  },
  {
    id: 'DKT-2',
    project: 'DKT',
    status: 'inbox',
    phase: 'inbox',
    next_owner: 'owner',
    blockers: 0,
    progress: { done: 0, total: 0 },
  },
  {
    id: 'GF-2',
    project: 'GF',
    status: 'planning',
    phase: 'planning',
    next_owner: 'producer',
    blockers: 0,
    progress: { done: 0, total: 2 },
    paused: true,
    held: true,
  },
];
const CANDIDATES = [
  { id: 'GF-3', project: 'GF' },
  { id: 'DKT-3', project: 'DKT' },
];

// ---- The in-memory server ----

type Row = ReturnType<typeof rowOf>;
const rowOf = (f: FixtureRow, rank: number, over: Record<string, unknown> = {}) => ({
  id: f.id,
  project: f.project,
  title: `Title of ${f.id}`,
  rank,
  status: f.status,
  workflow_state: {
    phase: f.phase,
    substatus: f.phase === 'planning' ? 'shaping' : f.phase === 'build' ? 'queued' : 'not started',
    next_owner: f.next_owner,
    next_action: f.phase === 'planning' ? 'Shape the plan' : 'Start the work',
  },
  blockers: {
    total: f.blockers,
    items: f.blocker_primitive
      ? [
          {
            id: f.blocker_primitive.from,
            title: 'Blocker',
            status: 'planning',
            satisfied_when: 'done',
          },
        ]
      : [],
  },
  progress: { ...f.progress, active: 0, queued: 0, blocked: 0 },
  producer: { state: 'none' },
  paused: f.paused ?? false,
  held: f.held ?? false,
  unknown: [] as string[],
  ...over,
});

interface Server {
  order: string[];
  candidates: string[];
  revision: number;
  rows: Map<string, FixtureRow>;
  rowOver: Record<string, Record<string, unknown>>;
  next: { id: string; rank: number; reason: string } | null;
  undo: Map<string, { order: string[]; candidates: string[] }>;
  posts: { path: string; body: Record<string, unknown> }[];
  gets: string[];
  mutationSeq: number;
  /** The GF project is paused (bootstrap says so). */
  pausedGf?: boolean;
  /** A refusal the next write answers with, once. */
  refuse: { status: number; body: unknown } | null;
}

let server: Server;

function freshServer(): Server {
  return {
    order: RANKED.map((r) => r.id),
    candidates: CANDIDATES.map((c) => c.id),
    revision: 1,
    rows: new Map(RANKED.map((r) => [r.id, r])),
    rowOver: {},
    next: { id: 'DKT-1', rank: 1, reason: 'needs a producer' },
    undo: new Map(),
    posts: [],
    gets: [],
    mutationSeq: 0,
    refuse: null,
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const err = (status: number, code: string, message: string, extra: object = {}) =>
  json(status, { error: { code, message, ...extra } });

const projectOf = (id: string) => id.split('-')[0]!;

/** Bump the revision as another owner would (an order write from elsewhere). */
function elsewhereMoves() {
  const [first, ...rest] = server.order;
  server.order = [...rest, first!];
  server.revision += 1;
}

function readRoadmap(url: URL) {
  const project = url.searchParams.get('project') ?? 'all';
  const limit = Number(url.searchParams.get('limit') ?? 20);
  const climit = Number(url.searchParams.get('candidate_limit') ?? 20);
  const page = (cursorName: string, ids: string[], size: number) => {
    const cursor = url.searchParams.get(cursorName);
    let offset = 0;
    if (cursor) {
      const [rev, scope, off] = cursor.split('.');
      if (scope !== project)
        return {
          refusal: err(400, 'validation', 'That page was cut for another project.', {
            details: { cursor_project: scope },
          }),
        };
      if (Number(rev) !== server.revision)
        return {
          refusal: err(409, 'conflict', 'The roadmap changed.', {
            current: { revision: server.revision },
          }),
        };
      offset = Number(off);
    }
    const rows = ids.slice(offset, offset + size);
    const more = offset + size < ids.length;
    return {
      rows,
      total: ids.length,
      next_cursor: more ? `${server.revision}.${project}.${offset + size}` : null,
    };
  };
  const inScope = (id: string) => project === 'all' || projectOf(id) === project;
  const rankedIds = server.order.filter(inScope);
  const candidateIds = server.candidates.filter(inScope);
  const ranked = page('cursor', rankedIds, limit);
  if ('refusal' in ranked) return ranked.refusal;
  const cands = page('candidate_cursor', candidateIds, climit);
  if ('refusal' in cands) return cands.refusal;
  const rows: Row[] = ranked.rows!.map((id) =>
    rowOf(server.rows.get(id)!, server.order.indexOf(id) + 1, server.rowOver[id]),
  );
  const suggestion = server.next && inScope(server.next.id) ? server.next : null;
  return json(200, {
    revision: server.revision,
    project,
    ranked: { total: ranked.total, rows, next_cursor: ranked.next_cursor },
    candidates: {
      total: cands.total,
      rows: cands.rows!.map((id) => ({
        id,
        project: projectOf(id),
        title: `Title of ${id}`,
        status: 'inbox',
        rank: null,
      })),
      next_cursor: cands.next_cursor,
    },
    next_to_start: suggestion,
  });
}

function writeRoadmap(
  kind: 'reorder' | 'promote',
  body: Record<string, string | number | undefined>,
) {
  server.posts.push({ path: kind, body });
  if (server.refuse) {
    const r = server.refuse;
    server.refuse = null;
    return json(r.status, r.body);
  }
  const id = String(body.epic_id);
  if (body.expected_revision !== server.revision) {
    return err(409, 'conflict', 'The roadmap order changed.', {
      current: { revision: server.revision, order: server.order },
    });
  }
  const before = { order: [...server.order], candidates: [...server.candidates] };
  const without = server.order.filter((x) => x !== id);
  let at = without.length;
  if (body.before_id) at = without.indexOf(String(body.before_id));
  if (body.after_id) at = without.indexOf(String(body.after_id)) + 1;
  const next = [...without.slice(0, at), id, ...without.slice(at)];
  const rank = next.indexOf(id) + 1;
  if (kind === 'reorder' && next.join() === server.order.join()) {
    return json(200, {
      unchanged: true,
      epic_id: id,
      rank,
      revision: server.revision,
      order: server.order,
    });
  }
  if (kind === 'promote') {
    server.candidates = server.candidates.filter((c) => c !== id);
    const candidate = CANDIDATES.find((c) => c.id === id)!;
    server.rows.set(id, {
      id,
      project: candidate.project,
      status: 'inbox',
      phase: 'inbox',
      next_owner: 'owner',
      blockers: 0,
      progress: { done: 0, total: 0 },
    });
  }
  server.order = next;
  server.revision += 1;
  const mutation = `mut_${++server.mutationSeq}`;
  server.undo.set(mutation, before);
  return json(200, {
    mutation_id: mutation,
    epic_id: id,
    rank,
    revision: server.revision,
    order: next,
  });
}

function installFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const route = url.pathname;
      if (route === '/api/bootstrap') {
        return json(200, {
          server_version: '0.0.0',
          server_time: '2026-12-08T00:00:00.000Z',
          projects: ['DKT', 'GF'].map((key) => ({
            key,
            name: key,
            short_name: key,
            color: '#336699',
            default_satisfied_when: 'done',
            version: 1,
            created_by: null,
            paused: key === 'GF' ? server.pausedGf : undefined,
          })),
          labels: [],
          counts: { for_you: 0, problems: 0, planning: 0, runs: {} },
          settings: { live_window_s: 180, stale_after_s: 900, lease_s: 1800, undo_window_s: 30 },
          health: { status: 'ready', checks: {} },
        });
      }
      if (route === '/api/roadmap' && (init?.method ?? 'GET') === 'GET') {
        server.gets.push(url.search);
        return readRoadmap(url);
      }
      if (route === '/api/roadmap/reorder' || route === '/api/roadmap/promote') {
        return writeRoadmap(
          route.endsWith('reorder') ? 'reorder' : 'promote',
          JSON.parse(String(init?.body)),
        );
      }
      const undo = /^\/api\/mutations\/(.+)\/undo$/.exec(route);
      if (undo) {
        const before = server.undo.get(undo[1]!);
        if (!before) return err(409, 'conflict', 'Too late to undo that.');
        server.order = before.order;
        server.candidates = before.candidates;
        server.revision += 1;
        return json(200, { mutation_id: undo[1], undone: true });
      }
      if (route === '/api/needs-you')
        return json(200, {
          for_you_now: [],
          problems: [],
          deferred: [],
          planning_queue: [],
          agent_counts: {},
        });
      if (route === '/api/agents' || route === '/api/workspaces') return json(200, { rows: [] });
      return err(404, 'not_found', `No ${route}`);
    }),
  );
}

// ---- Harness ----

beforeEach(() => {
  server = freshServer();
  sessionStorage.clear();
  localStorage.clear();
  toasts.reset();
  installFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderRoadmap(path = '/roadmap') {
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

const rowEl = (id: string) => document.querySelector<HTMLElement>(`[data-roadmap-row="${id}"]`);
const candEl = (id: string) =>
  document.querySelector<HTMLElement>(`[data-roadmap-candidate="${id}"]`);
const rankedIds = () =>
  Array.from(document.querySelectorAll('[data-roadmap-row]')).map((e) =>
    e.getAttribute('data-roadmap-row'),
  );
const rankOf = (id: string) => rowEl(id)!.querySelector('[data-roadmap-rank]')!.textContent;
const live = () => document.querySelector('[data-roadmap-live]')!.textContent;
const ready = () => screen.findByRole('heading', { level: 2, name: /^Committed/ });
const lastPost = () => server.posts.at(-1)!;
const btn = (row: HTMLElement | null, name: RegExp | string) =>
  within(row!).getByRole('button', { name });
const toastUndo = () => screen.queryByRole('button', { name: 'Undo' });

describe('Roadmap read (A1, P1, P4)', () => {
  it('global-read: ranked rows at global ranks with state, blockers, progress and the suggestion', async () => {
    renderRoadmap('/roadmap?project=all');
    await ready();
    expect(screen.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeTruthy();
    expect(rankedIds()).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(['DKT-1', 'GF-1', 'DKT-2', 'GF-2'].map(rankOf)).toEqual(['1', '2', '3', '4']);
    expect(screen.getByRole('heading', { level: 2, name: 'Committed · 4' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Candidates · 2' })).toBeTruthy();
    expect(rowEl('DKT-1')!.textContent).toContain('Planning · shaping');
    expect(rowEl('DKT-1')!.textContent).toContain('No open epic blockers');
    expect(rowEl('DKT-1')!.textContent).toContain('0/3 tickets done');
    expect(rowEl('GF-1')!.textContent).toContain('Waits on: DKT-1');
    expect(rowEl('GF-1')!.textContent).toContain('2/6 tickets done');
    expect(rowEl('GF-1')!.textContent).toContain('Build · queued');
    // A promoted Inbox epic is committed but doesn't claim readiness.
    expect(rowEl('DKT-2')!.textContent).toContain('Committed · Planning not started');
    expect(rowEl('DKT-2')!.textContent).toContain('No tickets yet');
    expect(rowEl('GF-2')!.textContent).toContain('Project paused');
    expect(rowEl('GF-2')!.textContent).toContain('Held by your status pin');
    expect(candEl('GF-3')!.textContent).toContain('Not on the roadmap');
    expect(candEl('DKT-3')).toBeTruthy();
    const next = document.querySelector('[data-roadmap-next]')!;
    expect(next.textContent).toContain('Next to start');
    expect(
      within(next as HTMLElement)
        .getByRole('link', { name: 'DKT-1' })
        .getAttribute('href'),
    ).toBe('/items/DKT-1');
    expect(next.textContent).toContain('rank 1');
    // The page is an order, not a timeline: no dates.
    expect(document.querySelector('[data-roadmap-page]')!.textContent).not.toMatch(/\b20\d\d\b/);
  });

  it('filtered-read: a project filter keeps global ranks and filters the candidates too', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Project' }), 'DKT');
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1', 'DKT-2']));
    expect(['DKT-1', 'DKT-2'].map(rankOf)).toEqual(['1', '3']);
    expect(candEl('DKT-3')).toBeTruthy();
    expect(candEl('GF-3')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Committed · 2' })).toBeTruthy();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Project' }), 'GF');
    await waitFor(() => expect(rankedIds()).toEqual(['GF-1', 'GF-2']));
    expect(['GF-1', 'GF-2'].map(rankOf)).toEqual(['2', '4']);
    expect(candEl('GF-3')).toBeTruthy();
    expect(server.gets.at(-1)).toContain('project=GF');
  });

  it('filtered-read: ?project= opens the page filtered and the shell scope follows it', async () => {
    const router = renderRoadmap('/roadmap?project=GF');
    await ready();
    await waitFor(() => expect(rankedIds()).toEqual(['GF-1', 'GF-2']));
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveProperty('value', 'GF');
    expect(router.state.location.search).toBe('?project=GF');
  });

  it('independent-lanes: each lane pages on its own cursor and keeps focus on its control', async () => {
    const user = userEvent.setup();
    renderRoadmap('/roadmap?limit=1');
    await ready();
    expect(rankedIds()).toEqual(['DKT-1']);
    expect(screen.getByRole('heading', { level: 2, name: 'Committed · 4' })).toBeTruthy();
    const next = screen.getByRole('button', { name: 'Next committed page' });
    await user.click(next);
    await waitFor(() => expect(rankedIds()).toEqual(['GF-1']));
    expect(rankOf('GF-1')).toBe('2');
    // The candidates lane stayed on its first page, and the cursor sent was the ranked one only.
    expect(candEl('GF-3')).toBeTruthy();
    expect(server.gets.at(-1)).toContain('cursor=');
    expect(server.gets.at(-1)).not.toContain('candidate_cursor');
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Next committed page' }),
    );
    await user.click(screen.getByRole('button', { name: 'Next candidates page' }));
    await waitFor(() => expect(candEl('DKT-3')).toBeTruthy());
    expect(candEl('GF-3')).toBeNull();
    expect(rankedIds()).toEqual(['GF-1']);
    expect(screen.getByRole('heading', { level: 2, name: 'Candidates · 2' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Previous committed page' }));
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1']));
    expect(candEl('DKT-3')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Previous candidates page' }));
    await waitFor(() => expect(candEl('GF-3')).toBeTruthy());
  });

  it('stale-cursor: a cursor from an older revision refetches from the first page, said in words', async () => {
    const user = userEvent.setup();
    renderRoadmap('/roadmap?limit=1');
    await ready();
    await user.click(screen.getByRole('button', { name: 'Next committed page' }));
    await waitFor(() => expect(rankedIds()).toEqual(['GF-1']));
    elsewhereMoves();
    await user.click(screen.getByRole('button', { name: 'Next committed page' }));
    await waitFor(() => expect(live()).toContain('The order changed while you were paging'));
    await waitFor(() => expect(rankedIds()).toEqual([server.order[0]]));
    expect(rankOf(server.order[0]!)).toBe('1');
  });

  it('filter-cursor: a cursor cut under another filter is refused and the page starts over', async () => {
    const user = userEvent.setup();
    renderRoadmap('/roadmap?limit=1');
    await ready();
    await user.click(screen.getByRole('button', { name: 'Next committed page' }));
    await waitFor(() => expect(rankedIds()).toEqual(['GF-1']));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Project' }), 'DKT');
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1']));
    // Changing the filter drops both cursors; none went out under the new scope.
    expect(server.gets.at(-1)).toContain('project=DKT');
    expect(server.gets.at(-1)).not.toContain('cursor=');
  });

  it('unknown-row: an unavailable workflow state is said, never invented, and the rest stay usable', async () => {
    server.rowOver['GF-1'] = {
      workflow_state: null,
      unknown: ['workflow_state', 'progress'],
      progress: { done: 0, total: 0, active: 0, queued: 0, blocked: 0 },
    };
    renderRoadmap();
    await ready();
    const row = rowEl('GF-1')!;
    expect(row.textContent).toContain('Workflow state unavailable');
    expect(row.textContent).toContain('Progress unavailable');
    expect(row.textContent).not.toContain('Build');
    expect(btn(row, /^Move earlier/).getAttribute('aria-disabled')).not.toBe('true');
  });

  it('already-produced-none: producer states are explicit and a none suggestion reads as advice', async () => {
    server.next = null;
    server.rowOver['DKT-1'] = { producer: { state: 'recorded', label: 'dkt-producer' } };
    server.rowOver['GF-1'] = { producer: { state: 'ticket_run', label: 'gf-t1' } };
    server.rowOver['GF-2'] = { producer: { state: 'epic_lead' } };
    renderRoadmap();
    await ready();
    expect(rowEl('DKT-1')!.textContent).toContain('Producer recorded: dkt-producer');
    expect(rowEl('GF-1')!.textContent).toContain('A ticket run is working: gf-t1');
    expect(rowEl('GF-2')!.textContent).toContain('A producer is working');
    expect(rowEl('DKT-2')!.textContent).toContain('No producer yet');
    const next = document.querySelector('[data-roadmap-next]')!;
    expect(next.textContent).toContain('None. No committed epic needs a producer.');
    expect(next.getAttribute('role')).toBeNull();
    // Advice only: the nav shows no Roadmap badge and nothing is styled as an alert.
    expect(document.querySelector('[data-nav="roadmap"] .badge')).toBeNull();
    expect(document.querySelector('[data-roadmap-page] [role="alert"]')).toBeNull();
  });

  it('empty-none-paused: empty, none and paused states say so in words', async () => {
    server.order = [];
    server.candidates = [];
    server.next = null;
    renderRoadmap();
    await ready();
    expect(document.querySelector('[data-roadmap-page]')!.textContent).toContain(
      'No committed epics yet',
    );
    expect(document.querySelector('[data-roadmap-page]')!.textContent).toContain(
      'No Inbox epics to add.',
    );
    expect(document.querySelector('[data-roadmap-next]')!.textContent).toContain(
      'No committed epic needs a producer.',
    );
  });

  it('empty-none-paused: a paused project is named in a callout when filtered, and can still be moved', async () => {
    server.pausedGf = true;
    renderRoadmap('/roadmap?project=GF');
    await ready();
    await waitFor(() => expect(rankedIds()).toEqual(['GF-1', 'GF-2']));
    const note = document.querySelector('[data-roadmap-paused]')!;
    expect(note.textContent).toContain('GF is paused');
    expect(note.textContent).toContain('You can still reorder');
    expect(btn(rowEl('GF-2'), /^Move earlier/).getAttribute('aria-disabled')).not.toBe('true');
  });
});

describe('Roadmap keyboard owner path (A3, P2, P3)', () => {
  it('keyboard-earlier-later: sends a global neighbour, announces the position, keeps focus and offers Undo', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    await user.click(btn(rowEl('DKT-2'), /^Move earlier/));
    await waitFor(() => expect(live()).toBe('DKT-2 moved to global position 2.'));
    expect(lastPost()).toEqual({
      path: 'reorder',
      body: { expected_revision: 1, epic_id: 'DKT-2', before_id: 'GF-1' },
    });
    expect(rankedIds()).toEqual(['DKT-1', 'DKT-2', 'GF-1', 'GF-2']);
    await waitFor(() => expect(document.activeElement).toBe(rowEl('DKT-2')));
    expect(toastUndo()).toBeTruthy();

    await user.click(btn(rowEl('DKT-2'), /^Move later/));
    await waitFor(() => expect(live()).toBe('DKT-2 moved to global position 3.'));
    expect(lastPost().body).toEqual({ expected_revision: 2, epic_id: 'DKT-2', after_id: 'GF-1' });
    await waitFor(() => expect(document.activeElement).toBe(rowEl('DKT-2')));
  });

  it('undo-pointer: Undo restores the order, announces it and returns focus to the row', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    await user.click(btn(rowEl('GF-2'), /^Move earlier/));
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1', 'GF-1', 'GF-2', 'DKT-2']));
    await user.click(toastUndo()!);
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']));
    await waitFor(() => expect(live()).toBe('Undone. GF-2 is back at global position 4.'));
    await waitFor(() => expect(document.activeElement).toBe(rowEl('GF-2')));
  });

  it('filtered-move-global-anchor: under a filter the anchor is the nearest visible row and the position is global', async () => {
    const user = userEvent.setup();
    renderRoadmap('/roadmap?project=DKT');
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1', 'DKT-2']));
    expect(rankOf('DKT-2')).toBe('3');
    await user.click(btn(rowEl('DKT-2'), /^Move earlier/));
    await waitFor(() => expect(live()).toBe('DKT-2 moved to global position 1.'));
    expect(lastPost().body).toEqual({ expected_revision: 1, epic_id: 'DKT-2', before_id: 'DKT-1' });
    expect(server.order).toEqual(['DKT-2', 'DKT-1', 'GF-1', 'GF-2']);
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-2', 'DKT-1']));
  });

  it('keyboard-destination: the picker offers hidden cross-project rows and sends a global anchor', async () => {
    const user = userEvent.setup();
    renderRoadmap('/roadmap?project=DKT');
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1', 'DKT-2']));
    await user.click(btn(rowEl('DKT-1'), /^Move to/));
    const picker = await screen.findByRole('group', { name: 'Move DKT-1' });
    const select = await within(picker).findByRole('combobox', { name: 'Destination' });
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(2));
    await user.selectOptions(select, within(select).getByRole('option', { name: /^After GF-1/ }));
    await user.click(within(picker).getByRole('button', { name: 'Move here' }));
    await waitFor(() => expect(live()).toBe('DKT-1 moved to global position 2.'));
    expect(lastPost().body).toEqual({ expected_revision: 1, epic_id: 'DKT-1', after_id: 'GF-1' });
    expect(server.order).toEqual(['GF-1', 'DKT-1', 'DKT-2', 'GF-2']);
    await waitFor(() => expect(document.activeElement).toBe(rowEl('DKT-1')));
    expect(screen.queryByRole('group', { name: 'Move DKT-1' })).toBeNull();
  });

  it('keyboard-promote: Add to roadmap… places a candidate at a chosen slot without changing status', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    await user.click(btn(candEl('GF-3'), /^Add to roadmap/));
    const picker = await screen.findByRole('group', { name: 'Add GF-3 to the roadmap' });
    const select = await within(picker).findByRole('combobox', { name: 'Destination' });
    // The default is the end of the order, which sends no anchor.
    expect((select as HTMLSelectElement).selectedOptions[0]!.textContent).toBe(
      'End of the roadmap',
    );
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(2));
    await user.selectOptions(select, within(select).getByRole('option', { name: /^Before DKT-2/ }));
    await user.click(within(picker).getByRole('button', { name: 'Add here' }));
    await waitFor(() => expect(live()).toBe('GF-3 added to the roadmap at global position 3.'));
    expect(lastPost()).toEqual({
      path: 'promote',
      body: { expected_revision: 1, epic_id: 'GF-3', before_id: 'DKT-2' },
    });
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2']));
    expect(candEl('GF-3')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(rowEl('GF-3')));
    // Undo puts it back among the candidates.
    await user.click(toastUndo()!);
    await waitFor(() => expect(candEl('GF-3')).toBeTruthy());
    expect(rankedIds()).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await waitFor(() => expect(live()).toBe('Undone. GF-3 is back in the candidates.'));
  });

  it('keyboard-promote: the default destination appends with no anchor', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    await user.click(btn(candEl('DKT-3'), /^Add to roadmap/));
    const picker = await screen.findByRole('group', { name: 'Add DKT-3 to the roadmap' });
    await user.click(within(picker).getByRole('button', { name: 'Add here' }));
    await waitFor(() => expect(live()).toBe('DKT-3 added to the roadmap at global position 5.'));
    expect(lastPost().body).toEqual({ expected_revision: 1, epic_id: 'DKT-3' });
  });

  it('conflict-keyboard: a stale revision refreshes the order, keeps the choice and sends nothing twice', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    await user.click(btn(rowEl('DKT-1'), /^Move to/));
    const picker = await screen.findByRole('group', { name: 'Move DKT-1' });
    const select = await within(picker).findByRole('combobox', { name: 'Destination' });
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(2));
    await user.selectOptions(select, within(select).getByRole('option', { name: /^Before GF-2/ }));
    elsewhereMoves(); // another owner edit wins first: GF-1, DKT-2, GF-2, DKT-1
    await user.click(within(picker).getByRole('button', { name: 'Move here' }));
    await waitFor(() =>
      expect(live()).toBe('The order changed. Review the current list and try again.'),
    );
    expect(server.posts).toHaveLength(1);
    // The current order is shown, the dialog and its selection stay, and focus stays near the row.
    await waitFor(() => expect(rankedIds()).toEqual(['GF-1', 'DKT-2', 'GF-2', 'DKT-1']));
    const again = screen.getByRole('group', { name: 'Move DKT-1' });
    expect(
      (within(again).getByRole('combobox', { name: 'Destination' }) as HTMLSelectElement)
        .selectedOptions[0]!.textContent,
    ).toMatch(/^Before GF-2/);
    expect(toastUndo()).toBeNull();
    // Retrying from the current revision succeeds.
    await user.click(within(again).getByRole('button', { name: 'Move here' }));
    await waitFor(() => expect(live()).toBe('DKT-1 moved to global position 3.'));
    expect(lastPost().body).toMatchObject({ expected_revision: 2, before_id: 'GF-2' });
  });

  it('same-place-noop: a move to where the epic already is says so and offers no Undo', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    await user.click(btn(rowEl('DKT-1'), /^Move to/));
    const picker = await screen.findByRole('group', { name: 'Move DKT-1' });
    const select = await within(picker).findByRole('combobox', { name: 'Destination' });
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(2));
    await user.selectOptions(select, within(select).getByRole('option', { name: /^Before GF-1/ }));
    await user.click(within(picker).getByRole('button', { name: 'Move here' }));
    await waitFor(() =>
      expect(live()).toBe('DKT-1 is already at global position 1. Nothing changed.'),
    );
    expect(toastUndo()).toBeNull();
    expect(server.revision).toBe(1);
  });

  it('already-ranked-refusal: a candidate ranked elsewhere is refused, refreshed and not undoable', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    server.refuse = {
      status: 400,
      body: { error: { code: 'validation', message: 'GF-3 is already on the roadmap.' } },
    };
    await user.click(btn(candEl('GF-3'), /^Add to roadmap/));
    const picker = await screen.findByRole('group', { name: 'Add GF-3 to the roadmap' });
    await user.click(within(picker).getByRole('button', { name: 'Add here' }));
    await waitFor(() =>
      expect(live()).toBe('GF-3 is already on the roadmap. Showing the current order.'),
    );
    expect(toastUndo()).toBeNull();
    expect(server.posts).toHaveLength(1);
  });

  it('disabled-explanation: unavailable moves are described, stay focusable and do nothing', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    const first = btn(rowEl('DKT-1'), /^Move earlier/);
    expect(first.getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(first.getAttribute('aria-describedby')!)!;
    expect(reason.textContent).toBe('DKT-1 is already first.');
    const last = btn(rowEl('GF-2'), /^Move later/);
    expect(last.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(last.getAttribute('aria-describedby')!)!.textContent).toBe(
      'GF-2 is already last.',
    );
    await user.click(first);
    first.focus();
    expect(document.activeElement).toBe(first);
    expect(server.posts).toHaveLength(0);
  });

  it('focus-live: the live region is polite and the moved row owns focus after the list refreshes', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    const region = document.querySelector('[data-roadmap-live]')!;
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('role')).toBe('status');
    await user.click(btn(rowEl('GF-1'), /^Move later/));
    await waitFor(() => expect(live()).toBe('GF-1 moved to global position 3.'));
    await waitFor(() => expect(document.activeElement).toBe(rowEl('GF-1')));
    expect(rankedIds()).toEqual(['DKT-1', 'DKT-2', 'GF-1', 'GF-2']);
  });

  it('page boundaries: moving past a page edge is explained and Move to… stays available', async () => {
    renderRoadmap('/roadmap?limit=2');
    await ready();
    const later = btn(rowEl('GF-1'), /^Move later/);
    expect(later.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(later.getAttribute('aria-describedby')!)!.textContent).toContain(
      'Open the next page',
    );
    expect(btn(rowEl('GF-1'), /^Move to/).getAttribute('aria-disabled')).not.toBe('true');
  });
});

describe('Roadmap pointer drag on the page (A2, P2, P3)', () => {
  const box = (el: Element, top: number, height: number) =>
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      top,
      bottom: top + height,
      left: 0,
      right: 900,
      width: 900,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
  const mouse = (type: string, target: Element | Window, x: number, y: number) =>
    fireEvent(
      target,
      new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }),
    );
  /** A mouse drag from `handle` to the point (40, y) over `over`. */
  function dragTo(handle: Element, over: Element, y: number) {
    mouse('pointerdown', handle, 5, 5);
    mouse('pointermove', over, 5, 40);
    mouse('pointermove', over, 40, y);
    mouse('pointerup', over, 40, y);
  }

  it('shows a named, described handle per row and an insertion slot before each ranked row', async () => {
    renderRoadmap();
    await ready();
    for (const id of ['DKT-1', 'GF-1', 'DKT-2', 'GF-2']) {
      const handle = within(rowEl(id)!).getByRole('button', { name: new RegExp(`^Drag ${id}`) });
      expect(handle.getAttribute('aria-disabled')).toBeNull();
      expect(document.getElementById(handle.getAttribute('aria-describedby')!)!.textContent).toBe(
        POINTER_HINT,
      );
      expect(rowEl(id)!.querySelector('[data-roadmap-slot]')).toBeTruthy();
    }
    expect(within(candEl('GF-3')!).getByRole('button', { name: /^Drag GF-3/ })).toBeTruthy();
    expect(document.querySelectorAll('[data-roadmap-slot]')).toHaveLength(4);
  });

  it('pointer-reorder and undo-pointer: a drop sends the owner reorder, announces, refocuses the row and offers Undo', async () => {
    const user = userEvent.setup();
    renderRoadmap();
    await ready();
    box(rowEl('GF-1')!, 100, 100);
    dragTo(
      within(rowEl('DKT-1')!).getByRole('button', { name: /^Drag DKT-1/ }),
      rowEl('GF-1')!,
      190,
    );
    await waitFor(() => expect(live()).toBe('DKT-1 moved to global position 2.'));
    expect(lastPost()).toEqual({
      path: 'reorder',
      body: { expected_revision: 1, epic_id: 'DKT-1', after_id: 'GF-1' },
    });
    expect(rankedIds()).toEqual(['GF-1', 'DKT-1', 'DKT-2', 'GF-2']);
    await waitFor(() => expect(document.activeElement).toBe(rowEl('DKT-1')));
    await user.click(toastUndo()!);
    await waitFor(() => expect(rankedIds()).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']));
    await waitFor(() => expect(live()).toBe('Undone. DKT-1 is back at global position 1.'));
  });

  it('pointer-promote-slot and pointer-promote-append: a candidate lands on a slot or at the end, staying in Inbox', async () => {
    renderRoadmap();
    await ready();
    const slot = rowEl('DKT-2')!.querySelector('[data-roadmap-slot]')!;
    dragTo(within(candEl('GF-3')!).getByRole('button', { name: /^Drag GF-3/ }), slot, 2);
    await waitFor(() => expect(live()).toBe('GF-3 added to the roadmap at global position 3.'));
    expect(lastPost()).toEqual({
      path: 'promote',
      body: { expected_revision: 1, epic_id: 'GF-3', before_id: 'DKT-2' },
    });
    expect(rankedIds()).toEqual(['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2']);
    await waitFor(() => expect(candEl('GF-3')).toBeNull());

    const lane = document.querySelector('[data-roadmap-lane="ranked"]')!;
    box(lane, 0, 800);
    rankedIds().forEach((id, i) => box(rowEl(id!)!, i * 100, 100));
    dragTo(within(candEl('DKT-3')!).getByRole('button', { name: /^Drag DKT-3/ }), lane, 700);
    await waitFor(() => expect(live()).toBe('DKT-3 added to the roadmap at global position 6.'));
    expect(lastPost().body).toEqual({ expected_revision: 2, epic_id: 'DKT-3' });
    expect(server.order.at(-1)).toBe('DKT-3');
  });

  it('conflict-pointer: a drop after another owner moved on refreshes the order, keeps the row and writes once', async () => {
    renderRoadmap();
    await ready();
    box(rowEl('GF-1')!, 100, 100);
    elsewhereMoves();
    dragTo(
      within(rowEl('DKT-1')!).getByRole('button', { name: /^Drag DKT-1/ }),
      rowEl('GF-1')!,
      190,
    );
    await waitFor(() =>
      expect(live()).toBe('The order changed. Review the current list and try again.'),
    );
    expect(server.posts).toHaveLength(1);
    await waitFor(() => expect(rankedIds()).toEqual(['GF-1', 'DKT-2', 'GF-2', 'DKT-1']));
    expect(rowEl('DKT-1')).toBeTruthy();
    expect(toastUndo()).toBeNull();
  });

  it('scale-rank-1001: with more than a thousand committed epics, a move at rank 1001 announces its global rank and Undo restores it', async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `${i % 2 ? 'GF' : 'DKT'}-${i + 1}`);
    server.order = ids;
    server.candidates = [];
    server.rows = new Map(
      ids.map((id) => [
        id,
        {
          id,
          project: id.split('-')[0]!,
          status: 'planning',
          phase: 'planning',
          next_owner: 'producer',
          blockers: 0,
          progress: { done: 0, total: 0 },
        },
      ]),
    );
    renderRoadmap('/roadmap?project=all&limit=100');
    await screen.findByRole('heading', { level: 2, name: 'Committed · 1001' });
    // Page to the last page: ten pages of 100, then the one row at rank 1001.
    for (let page = 1; page <= 10; page++) {
      fireEvent.click(screen.getByRole('button', { name: 'Next committed page' }));
      await waitFor(() => expect(rowEl(ids[page * 100]!)).toBeTruthy());
    }
    expect(rankedIds()).toEqual([ids[1000]]);
    expect(rankOf(ids[1000]!)).toBe('1001');
    fireEvent.click(btn(rowEl(ids[1000]!), /^Move earlier/));
    await waitFor(() => expect(live()).toBe(`${ids[1000]} moved to global position 1000.`));
    expect(lastPost()).toEqual({
      path: 'reorder',
      body: { expected_revision: 1, epic_id: ids[1000], before_id: ids[999] },
    });
    expect(server.order.indexOf(ids[1000]!) + 1).toBe(1000);
    fireEvent.click(toastUndo()!);
    await waitFor(() =>
      expect(live()).toBe(`Undone. ${ids[1000]} is back at global position 1001.`),
    );
    expect(server.order).toEqual(ids);
  }, 90_000);
});
