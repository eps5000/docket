// @vitest-environment jsdom
/**
 * The Roadmap page (DKT-302; UI_SPEC §6.1f) against a fake server holding the
 * frozen S3 fixture's base state: ranked DKT-1, GF-1, DKT-2 (a promoted Inbox
 * epic), GF-2 (paused by an owner status pin), candidates GF-3 and DKT-3.
 * Test names carry the fixture's variant IDs. The fake honours the real
 * contract: revision-bound cursors (a stale one is 409, another filter's is
 * validation), `expected_revision` on every write (409 with the current
 * order), `unchanged: true` for a same-place move, and Undo by mutation ID.
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoadmapRow } from '@docket/shared';
import {
  apiClient,
  createAppQueryClient,
  queryClient as appQueryClient,
} from '../../app/queryClient';
import { appRoutes } from '../../app/router';
import { ShellStateProvider } from '../../app/ShellState';
import { STORAGE_KEYS } from '../../lib/persistence';
import { configureUndo, toasts } from '../../lib/undo';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const err = (status: number, code: string, message: string, extra: object = {}) =>
  json(status, { error: { code, message, ...extra } });

// ---- The fake server ----

interface Epic {
  id: string;
  title: string;
  status: RoadmapRow['status'];
  phase: 'inbox' | 'planning' | 'build';
  substatus: string;
  next_owner: string | null;
  blockers: RoadmapRow['blockers']['items'];
  derivedBlockers?: NonNullable<RoadmapRow['derived_blockers']>['items'];
  progress: { done: number; total: number };
  paused: boolean;
  held: boolean;
  unknown: RoadmapRow['unknown'];
  headline?: RoadmapRow['headline'];
  stalled?: string;
}

interface State {
  revision: number;
  order: string[];
  candidates: string[];
  epics: Record<string, Epic>;
  pausedProjects: string[];
  next: string | null;
  undo: Map<string, { order: string[]; candidates: string[]; revision: number }>;
}

const epic = (id: string, over: Partial<Epic> = {}): Epic => ({
  id,
  title: `Epic ${id}`,
  status: 'planning',
  phase: 'planning',
  substatus: 'shaping',
  next_owner: 'producer',
  blockers: [],
  progress: { done: 0, total: 0 },
  paused: false,
  held: false,
  unknown: [],
  ...over,
});

/** The frozen fixture's base state (pilot-s3-fixture.json `ranked` and `candidates`). */
function baseState(): State {
  const epics = [
    epic('DKT-1', { progress: { done: 0, total: 3 } }),
    epic('GF-1', {
      status: 'ready',
      phase: 'build',
      substatus: 'queued',
      next_owner: 'implementer',
      progress: { done: 2, total: 6 },
      blockers: [{ id: 'DKT-1', title: 'Epic DKT-1', status: 'planning', satisfied_when: 'done' }],
      derivedBlockers: [
        {
          id: 'DKT-1',
          title: 'Epic DKT-1',
          status: 'planning',
          ticket_pairs: [{ from: 'DKT-10', to: 'GF-10', link_id: 'ticket-link', cleared: false }],
        },
      ],
    }),
    epic('DKT-2', {
      status: 'inbox',
      phase: 'inbox',
      substatus: 'not_started',
      next_owner: 'owner',
    }),
    epic('GF-2', { progress: { done: 0, total: 2 }, paused: true, held: true }),
    epic('GF-3', { status: 'inbox', phase: 'inbox' }),
    epic('DKT-3', { status: 'inbox', phase: 'inbox' }),
  ];
  return {
    revision: 1,
    order: ['DKT-1', 'GF-1', 'DKT-2', 'GF-2'],
    candidates: ['GF-3', 'DKT-3'],
    epics: Object.fromEntries(epics.map((e) => [e.id, e])),
    pausedProjects: [],
    next: 'DKT-1',
    undo: new Map(),
  };
}

let state: State;
let requests: { method: string; path: string; body?: Record<string, unknown> }[];
let nextMutation = 1;
/** A refused write that names only the current revision, not the order. */
let conflictOmitsOrder = false;

const projectOf = (id: string) => id.slice(0, id.lastIndexOf('-'));

function row(id: string): RoadmapRow {
  const e = state.epics[id]!;
  return {
    id,
    project: projectOf(id),
    title: e.title,
    rank: state.order.indexOf(id) + 1,
    status: e.status,
    workflow_state: e.unknown.includes('workflow_state')
      ? null
      : { phase: e.phase, substatus: e.substatus, next_owner: e.next_owner, next_action: null },
    blockers: { total: e.blockers.length, items: e.blockers },
    derived_blockers: { total: e.derivedBlockers?.length ?? 0, items: e.derivedBlockers ?? [] },
    progress: { ...e.progress, active: 0, queued: 0, blocked: 0 },
    producer: { state: 'none' },
    paused: e.paused || state.pausedProjects.includes(projectOf(id)),
    held: e.held,
    unknown: e.unknown,
    headline: e.headline,
    stalled: e.stalled,
  };
}

/** Fake opaque cursors: `kind.revision.offset.project`. */
function page<T>(
  kind: 'r' | 'c',
  all: string[],
  project: string,
  cursor: string | null,
  limit: number,
  map: (id: string) => T,
) {
  let start = 0;
  if (cursor) {
    const [k, rev, at, proj] = cursor.split('.');
    if (k !== kind)
      return { error: err(400, 'validation', 'Not a cursor.', { details: { field: 'cursor' } }) };
    if (proj !== project)
      return {
        error: err(400, 'validation', 'Cursor from another filter.', {
          details: { field: 'cursor', cursor_project: proj, project },
        }),
      };
    if (Number(rev) !== state.revision)
      return {
        error: err(409, 'conflict', 'The roadmap changed; start again.', {
          current: { revision: state.revision },
        }),
      };
    start = Number(at);
  }
  const rows = all.slice(start, start + limit);
  const more = start + limit < all.length;
  return {
    total: all.length,
    rows: rows.map(map),
    next_cursor: more ? `${kind}.${state.revision}.${start + limit}.${project}` : null,
  };
}

function getRoadmap(url: URL): Response {
  const q = url.searchParams;
  const project = q.get('project') ?? 'all';
  const visible = (ids: string[]) =>
    project === 'all' ? ids : ids.filter((id) => projectOf(id) === project);
  const ranked = page(
    'r',
    visible(state.order),
    project,
    q.get('cursor'),
    Number(q.get('limit') ?? 20),
    row,
  );
  if ('error' in ranked) return ranked.error!;
  const candidates = page(
    'c',
    visible(state.candidates),
    project,
    q.get('candidate_cursor'),
    Number(q.get('candidate_limit') ?? 20),
    (id) => ({
      id,
      project: projectOf(id),
      title: state.epics[id]!.title,
      status: 'inbox',
      rank: null,
    }),
  );
  if ('error' in candidates) return candidates.error!;
  const next =
    state.next && (project === 'all' || projectOf(state.next) === project)
      ? { id: state.next, rank: state.order.indexOf(state.next) + 1, reason: 'needs a producer' }
      : null;
  return json(200, { revision: state.revision, project, ranked, candidates, next_to_start: next });
}

function place(order: string[], body: { epic_id: string; before_id?: string; after_id?: string }) {
  const rest = order.filter((id) => id !== body.epic_id);
  if (body.before_id) rest.splice(rest.indexOf(body.before_id), 0, body.epic_id);
  else if (body.after_id) rest.splice(rest.indexOf(body.after_id) + 1, 0, body.epic_id);
  else rest.push(body.epic_id);
  return rest;
}

function write(kind: 'reorder' | 'promote', body: Record<string, unknown>): Response {
  const b = body as {
    expected_revision: number;
    epic_id: string;
    before_id?: string;
    after_id?: string;
  };
  if (b.expected_revision !== state.revision) {
    return err(409, 'conflict', 'The roadmap changed since you read it.', {
      current: conflictOmitsOrder
        ? { revision: state.revision }
        : { revision: state.revision, order: state.order },
    });
  }
  if (kind === 'promote' && !state.candidates.includes(b.epic_id)) {
    return err(400, 'validation', `${b.epic_id} is already on the roadmap.`, {
      details: { field: 'epic_id' },
    });
  }
  const next = place(state.order, b);
  if (next.join() === state.order.join()) {
    return json(200, {
      unchanged: true,
      epic_id: b.epic_id,
      rank: next.indexOf(b.epic_id) + 1,
      revision: state.revision,
      order: state.order,
    });
  }
  const id = `mut_${nextMutation++}`;
  state.undo.set(id, {
    order: state.order,
    candidates: state.candidates,
    revision: state.revision + 1,
  });
  state.order = next;
  state.candidates = state.candidates.filter((c) => c !== b.epic_id);
  state.revision += 1;
  return json(200, {
    mutation_id: id,
    epic_id: b.epic_id,
    rank: next.indexOf(b.epic_id) + 1,
    revision: state.revision,
    order: state.order,
  });
}

function bootstrap() {
  return {
    server_version: '0.0.0',
    server_time: '2026-12-08T00:00:00.000Z',
    projects: ['DKT', 'GF'].map((key) => ({
      key,
      name: key === 'DKT' ? 'Docket' : 'Gameflow',
      short_name: key === 'DKT' ? 'Docket' : 'Gameflow',
      color: '#336699',
      default_satisfied_when: 'done',
      version: 1,
      created_by: null,
      paused: state.pausedProjects.includes(key),
    })),
    labels: [],
    counts: { for_you: 0, problems: 0, planning: 0, runs: {} },
    settings: { live_window_s: 180, stale_after_s: 900, lease_s: 1800, undo_window_s: 30 },
    health: { status: 'ready', checks: {} },
  };
}

beforeEach(() => {
  state = baseState();
  requests = [];
  nextMutation = 1;
  conflictOmitsOrder = false;
  sessionStorage.clear();
  localStorage.clear();
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(String(input), 'http://docket.test');
      const method = init?.method ?? 'GET';
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      requests.push({ method, path: `${url.pathname}${url.search}`, ...(body ? { body } : {}) });
      const route = url.pathname;
      if (route === '/api/bootstrap') return json(200, bootstrap());
      if (route === '/api/roadmap') return getRoadmap(url);
      if (route === '/api/roadmap/reorder') return write('reorder', body!);
      if (route === '/api/roadmap/promote') return write('promote', body!);
      const undo = route.match(/^\/api\/mutations\/([^/]+)\/undo$/);
      if (undo) {
        const m = state.undo.get(undo[1]!);
        if (!m || m.revision !== state.revision)
          return err(409, 'conflict', 'Too late to undo: the roadmap changed since.');
        state.order = m.order;
        state.candidates = m.candidates;
        state.revision += 1;
        state.undo.delete(undo[1]!);
        return json(200, { undone: true });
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let queryClient: QueryClient;
function renderAt(path: string) {
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  queryClient = createAppQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <ShellStateProvider>
        <RouterProvider router={router} />
      </ShellStateProvider>
    </QueryClientProvider>,
  );
  return router;
}

/** Advance the revision as another owner tab would, without changing the order. */
function anotherOwnerWrites() {
  state.revision += 1;
}

const rowEl = (id: string) => document.querySelector<HTMLElement>(`[data-roadmap-row="${id}"]`)!;
const rankedIds = () =>
  Array.from(document.querySelectorAll('[data-roadmap-row]')).map((e) =>
    e.getAttribute('data-roadmap-row'),
  );
const candidateIds = () =>
  Array.from(document.querySelectorAll('[data-roadmap-candidate]')).map((e) =>
    e.getAttribute('data-roadmap-candidate'),
  );
const ranks = () =>
  Array.from(document.querySelectorAll('[data-roadmap-row]')).map((e) =>
    e.getAttribute('data-rank'),
  );
const live = () => document.querySelector('[data-roadmap-live]')!.textContent;
const writes = () => requests.filter((r) => r.method === 'POST');
const control = (id: string, name: RegExp | string) =>
  within(rowEl(id)).getByRole('button', { name });
/** A ranked row's one compact Move button (DKT-323). */
const moveButton = (id: string) => control(id, `Move ${id}`);
const menuItem = (name: string) => screen.getByRole('menuitem', { name });
/** Open a row's Move menu with the pointer and choose an entry. */
async function chooseMove(user: ReturnType<typeof userEvent.setup>, id: string, entry: string) {
  await user.click(moveButton(id));
  await user.click(menuItem(entry));
}
const described = (el: HTMLElement) =>
  document.getElementById(el.getAttribute('aria-describedby')!)!.textContent;

async function loaded(ids: string[]) {
  await waitFor(() => expect(rankedIds()).toEqual(ids));
}

describe('Roadmap read (A1, P1, P4)', () => {
  it.each([
    ['needs_you', 'Needs you'],
    ['stuck', 'Stuck'],
    ['waiting', 'Waiting'],
    ['agents_on_it', 'Agents on it'],
    ['not_started', 'Not started'],
    ['done', 'Done'],
  ] as const)(
    'uses both server headlines for %s and drops repeated row status',
    async (verdict, word) => {
      for (const [index, label] of ['Harbor', 'Cedar'].entries()) {
        state.epics['GF-1']!.headline = {
          verdict,
          verdict_word: word,
          text: `${label} decision ${index + 2} belongs to GF-1.`,
          at_epic: 'DKT-1',
        };
        state.epics['GF-1']!.stalled = 'Stalled: old duplicate status';
        renderAt('/roadmap?project=all');
        await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
        const target = rowEl('GF-1');
        expect(target.querySelector('[data-epic-headline][data-size="row"]')).not.toBeNull();
        expect(target.querySelector('.epic-headline-verdict')?.textContent).toBe(word);
        expect(target.querySelector('[data-epic-sentence]')?.textContent).toBe(
          `${label} decision ${index + 2} belongs to GF-1.`,
        );
        expect(target.textContent).not.toContain('Build · queued · implementer next');
        expect(target.textContent).not.toContain('Waits on:');
        expect(target.querySelector('[data-roadmap-stalled]')).toBeNull();
        cleanup();
      }
    },
  );

  it('global-read: four ranked rows at global ranks 1–4, two candidates, row facts and the next suggestion', async () => {
    renderAt('/roadmap?project=all');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(ranks()).toEqual(['1', '2', '3', '4']);
    expect(candidateIds()).toEqual(['GF-3', 'DKT-3']);
    // Both lists' first pages come from one read (the cold-load cost, scale-render).
    expect(requests.filter((r) => r.path.startsWith('/api/roadmap?'))).toEqual([
      { method: 'GET', path: '/api/roadmap?project=all&limit=20&candidate_limit=20' },
    ]);
    expect(screen.getByRole('heading', { level: 2, name: 'Committed · 4' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Candidates · 2' })).toBeTruthy();
    expect(rowEl('DKT-1').textContent).toContain('Planning · shaping · producer next');
    expect(rowEl('DKT-1').textContent).toContain('No open epic blockers');
    expect(rowEl('DKT-1').textContent).toContain('0/3 tickets done');
    expect(rowEl('GF-1').textContent).toContain('Build · queued · implementer next');
    expect(rowEl('GF-1').textContent).toContain('Waits on: DKT-1 (until done)');
    expect(rowEl('GF-1').textContent).toContain('through ticket links');
    expect(rowEl('GF-1').textContent).toContain('DKT-10 → GF-10');
    expect(rowEl('GF-1').textContent).toContain('2/6 tickets done');
    expect(rowEl('DKT-2').textContent).toContain('Committed · Planning not started');
    expect(rowEl('GF-2').textContent).toContain('Paused · status pinned by you');
    expect(document.querySelector('[data-roadmap-next]')!.textContent).toBe(
      'Next to startDKT-1 · global position 1 · needs a producer',
    );
    // The handles and controls are named; the rank says it is global.
    expect(within(rowEl('GF-1')).getByRole('img', { name: 'Drag GF-1 to reorder' })).toBeTruthy();
    expect(rowEl('GF-1').querySelector('.rm-rank')!.textContent).toBe('Global position 2');
    // DKT-323: one compact Move menu button per ranked row, no visible per-row order buttons.
    const move = moveButton('GF-1');
    expect(move.getAttribute('aria-haspopup')).toBe('menu');
    expect(move.getAttribute('aria-expanded')).toBe('false');
    expect(move.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown');
    expect(within(rowEl('GF-1')).getAllByRole('button')).toEqual([move]);
    expect(screen.queryAllByRole('button', { name: /^Move (earlier|later|to…)$/ })).toEqual([]);
    // Candidates keep a single Add to roadmap… control.
    const cand = document.querySelector<HTMLElement>('[data-roadmap-candidate="GF-3"]')!;
    expect(
      within(cand)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Add to roadmap…']);
    // The page help lists the menu and the shortcuts.
    const help = document.querySelector('[data-roadmap-help]')!.textContent;
    expect(help).toContain('Move to top, Move up, Move down or Move to position…');
    expect(help).toContain('Alt+Up');
    expect(help).toContain('Alt+Down');
  });

  it('filtered-read: DKT shows ranks 1 and 3, GF shows 2 and 4, candidates filter independently, nothing renumbers', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap?project=DKT');
    await loaded(['DKT-1', 'DKT-2']);
    expect(ranks()).toEqual(['1', '3']);
    expect(candidateIds()).toEqual(['DKT-3']);
    expect(sessionStorage.getItem(STORAGE_KEYS.scope)).toBe('DKT');
    expect(screen.getByText('Showing DKT only · positions stay global')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Project'), 'GF');
    await loaded(['GF-1', 'GF-2']);
    expect(ranks()).toEqual(['2', '4']);
    expect(candidateIds()).toEqual(['GF-3']);
    expect(sessionStorage.getItem(STORAGE_KEYS.scope)).toBe('GF');
    // filter-cursor: no request ever carried a cursor across filters.
    expect(requests.filter((r) => /cursor=/.test(r.path))).toEqual([]);
  });

  it('independent-lanes: each list pages on its own; the pressed button keeps focus', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap?per_page=1');
    await loaded(['DKT-1']);
    expect(candidateIds()).toEqual(['GF-3']);
    const nextRanked = screen.getByRole('button', { name: 'Next committed page' });
    await user.click(nextRanked);
    await loaded(['GF-1']);
    expect(candidateIds()).toEqual(['GF-3']);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Next committed page' }),
    );
    expect(screen.getByRole('navigation', { name: 'Committed pages' }).textContent).toContain(
      '2–2 of 4',
    );
    await user.click(screen.getByRole('button', { name: 'Next candidates page' }));
    await waitFor(() => expect(candidateIds()).toEqual(['DKT-3']));
    expect(rankedIds()).toEqual(['GF-1']);
    // The last candidates page: Next explains itself instead of vanishing.
    const nextCand = screen.getByRole('button', { name: 'Next candidates page' });
    expect(nextCand.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(nextCand.getAttribute('aria-describedby')!)!.textContent).toBe(
      'This is the last page.',
    );
    await user.click(screen.getByRole('button', { name: 'Previous committed page' }));
    await loaded(['DKT-1']);
    expect(candidateIds()).toEqual(['DKT-3']);
  });

  it('unknown-row: an unknown workflow state is said outright; the other rows stay usable', async () => {
    state.epics['GF-1']!.unknown = ['workflow_state'];
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(rowEl('GF-1').textContent).toContain('Workflow state unknown');
    expect(rowEl('GF-1').textContent).not.toContain('Build');
    expect(rowEl('DKT-1').textContent).toContain('Planning · shaping · producer next');
    await userEvent.setup().click(moveButton('GF-1'));
    expect(menuItem('Move down').getAttribute('aria-disabled')).toBeNull();
  });

  it('stale-cursor: a cursor another write made stale is refused; the lane says so and shows the current order', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap?per_page=1');
    await loaded(['DKT-1']);
    await user.click(screen.getByRole('button', { name: 'Next committed page' }));
    await loaded(['GF-1']);
    // Another owner moves GF-2 first; the page refreshes on the stream.
    state.order = ['GF-2', 'DKT-1', 'GF-1', 'DKT-2'];
    anotherOwnerWrites();
    await act(() => queryClient.invalidateQueries());
    await loaded(['DKT-1']);
    expect(rowEl('DKT-1').getAttribute('data-rank')).toBe('2');
    expect(screen.getByText(/The order changed while you were paging/)).toBeTruthy();
    const stale = requests.filter((r) => /cursor=r\.1\.1/.test(r.path));
    expect(stale.length).toBeGreaterThan(0);
  });

  it('empty-none-paused: empty lists and no suggestion say so; a paused project says it in words', async () => {
    state = { ...baseState(), order: [], candidates: [], next: null };
    renderAt('/roadmap');
    expect(await screen.findByText('No committed epics yet.')).toBeTruthy();
    expect(screen.getByText('No Inbox epics to add.')).toBeTruthy();
    expect(document.querySelector('[data-roadmap-next]')!.textContent).toBe(
      'Next to startNone. No committed epic needs a producer.',
    );
    cleanup();
    state = baseState();
    state.pausedProjects = ['GF'];
    renderAt('/roadmap?project=GF');
    await loaded(['GF-1', 'GF-2']);
    expect(document.querySelector('[data-roadmap-paused="GF"]')!.textContent).toContain(
      'Gameflow (GF) is paused',
    );
    expect(rowEl('GF-1').textContent).toContain('Paused · project paused');
    // all-ineligible: none suggested, no red owner-action styling, row facts still say why.
    expect(document.querySelector('[data-roadmap-next]')!.getAttribute('data-roadmap-next')).toBe(
      'none',
    );
    expect(document.querySelector('.roadmap .badge, .roadmap [role="alert"]')).toBeNull();
  });

  it('disabled-explanation: the first and last rows explain their unavailable moves in text', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await user.click(moveButton('DKT-1'));
    const up = menuItem('Move up');
    expect(up.getAttribute('aria-disabled')).toBe('true');
    expect(described(up)).toBe(
      'DKT-1 is first in this view. Use Move to position… to place it among other projects.',
    );
    const top = menuItem('Move to top');
    expect(top.getAttribute('aria-disabled')).toBe('true');
    expect(described(top)).toBe('DKT-1 is already at global position 1.');
    expect(menuItem('Move down').getAttribute('aria-disabled')).toBeNull();
    // Choosing an unavailable entry writes nothing and keeps the menu open.
    await user.click(up);
    await user.click(top);
    expect(writes()).toEqual([]);
    expect(screen.getByRole('menu', { name: 'Move DKT-1' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(moveButton('GF-2'));
    const down = menuItem('Move down');
    expect(down.getAttribute('aria-disabled')).toBe('true');
    expect(described(down)).toBe(
      'GF-2 is last in this view. Use Move to position… to place it among other projects.',
    );
  });
});

describe('Roadmap keyboard gestures (A3, P2, P3)', () => {
  it('keyboard-move-menu: Move up and Move down by keyboard, global neighbour anchor, polite position, focus kept, Undo', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    const move = moveButton('DKT-2');
    move.focus();
    await user.keyboard('{Enter}');
    // The menu opens on its first entry, in this order.
    const menu = screen.getByRole('menu', { name: 'Move DKT-2' });
    expect(move.getAttribute('aria-expanded')).toBe('true');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Move to top', 'Move up', 'Move down', 'Move to position…']);
    expect(document.activeElement).toBe(menuItem('Move to top'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(menuItem('Move up'));
    await user.keyboard('{Enter}');
    await loaded(['DKT-1', 'DKT-2', 'GF-1', 'GF-2']);
    expect(writes()).toEqual([
      {
        method: 'POST',
        path: '/api/roadmap/reorder',
        body: { expected_revision: 1, epic_id: 'DKT-2', before_id: 'GF-1' },
      },
    ]);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(live()).toBe('DKT-2 moved to global position 2.');
    await waitFor(() => expect(document.activeElement).toBe(moveButton('DKT-2')));
    expect(toasts.snapshot().at(-1)).toMatchObject({
      message: 'DKT-2 moved to global position 2.',
    });
    expect(toasts.snapshot().at(-1)!.onUndo).toBeTypeOf('function');
    // Space opens it too; ArrowUp wraps to the last entry, then up again to Move down.
    await user.keyboard(' ');
    expect(document.activeElement).toBe(menuItem('Move to top'));
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(document.activeElement).toBe(menuItem('Move down'));
    await user.keyboard('{Enter}');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(writes()[1]!.body).toEqual({ expected_revision: 2, epic_id: 'DKT-2', after_id: 'GF-1' });
    expect(live()).toBe('DKT-2 moved to global position 3.');
    await waitFor(() => expect(document.activeElement).toBe(moveButton('DKT-2')));
  });

  it('menu-keyboard: ArrowDown/ArrowUp open it at either end, Home and End move, Escape and Tab close it', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    const move = moveButton('GF-1');
    move.focus();
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(menuItem('Move to position…'));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(menuItem('Move to top'));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(menuItem('Move to position…'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(move);
    expect(move.getAttribute('aria-expanded')).toBe('false');
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(menuItem('Move to top'));
    await user.tab();
    expect(screen.queryByRole('menu')).toBeNull();
    // A click outside closes it too; nothing was written.
    await user.click(move);
    expect(screen.getByRole('menu', { name: 'Move GF-1' })).toBeTruthy();
    await user.click(screen.getByRole('heading', { level: 1, name: 'Roadmap' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('alt-shortcuts: Alt+Up and Alt+Down move the focused row, announce, keep focus on the same control and offer Undo', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    moveButton('DKT-2').focus();
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    await loaded(['DKT-1', 'DKT-2', 'GF-1', 'GF-2']);
    expect(writes()[0]!.body).toEqual({
      expected_revision: 1,
      epic_id: 'DKT-2',
      before_id: 'GF-1',
    });
    expect(live()).toBe('DKT-2 moved to global position 2.');
    await waitFor(() => expect(document.activeElement).toBe(moveButton('DKT-2')));
    expect(toasts.snapshot().at(-1)!.onUndo).toBeTypeOf('function');
    // From the row's ID link: focus stays on the link.
    const link = () => within(rowEl('DKT-2')).getByRole('link', { name: 'DKT-2' });
    link().focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(writes()[1]!.body).toEqual({ expected_revision: 2, epic_id: 'DKT-2', after_id: 'GF-1' });
    expect(live()).toBe('DKT-2 moved to global position 3.');
    await waitFor(() => expect(document.activeElement).toBe(link()));
    // Undo puts it back and refocuses the same control.
    await act(async () => toasts.snapshot().at(-1)!.onUndo!());
    await loaded(['DKT-1', 'DKT-2', 'GF-1', 'GF-2']);
    await waitFor(() => expect(live()).toBe('Undone. DKT-2 is back at global position 2.'));
    await waitFor(() => expect(document.activeElement).toBe(link()));
    // The first row can't go up: it says why, writes nothing and keeps focus.
    moveButton('DKT-1').focus();
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(live()).toBe(
      'DKT-1 is first in this view. Use Move to position… to place it among other projects.',
    );
    // Two moves and one Undo so far: nothing more.
    expect(writes()).toHaveLength(3);
    expect(document.activeElement).toBe(moveButton('DKT-1'));
    // Plain arrows and other modifiers don't move a row.
    within(rowEl('GF-1')).getByRole('link', { name: 'GF-1' }).focus();
    await user.keyboard(
      '{ArrowDown}{Control>}{ArrowDown}{/Control}{Shift>}{Alt>}{ArrowDown}{/Alt}{/Shift}',
    );
    expect(writes()).toHaveLength(3);
  });

  it('move-to-top: under GF, Move to top names the hidden global first epic and announces position 1; Undo restores', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap?project=GF');
    await loaded(['GF-1', 'GF-2']);
    await chooseMove(user, 'GF-2', 'Move to top');
    await waitFor(() => expect(live()).toBe('GF-2 moved to global position 1.'));
    expect(writes()[0]!.body).toEqual({
      expected_revision: 1,
      epic_id: 'GF-2',
      before_id: 'DKT-1',
    });
    expect(state.order).toEqual(['GF-2', 'DKT-1', 'GF-1', 'DKT-2']);
    await loaded(['GF-2', 'GF-1']);
    expect(ranks()).toEqual(['1', '3']);
    await waitFor(() => expect(document.activeElement).toBe(moveButton('GF-2')));
    await act(async () => toasts.snapshot().at(-1)!.onUndo!());
    await waitFor(() => expect(live()).toBe('Undone. GF-2 is back at global position 4.'));
    await loaded(['GF-1', 'GF-2']);
    await waitFor(() => expect(document.activeElement).toBe(moveButton('GF-2')));
  });

  it('filtered-move-global-anchor: under DKT, Move up on rank 3 names DKT-1 and announces the global rank', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap?project=DKT');
    await loaded(['DKT-1', 'DKT-2']);
    await chooseMove(user, 'DKT-2', 'Move up');
    await loaded(['DKT-2', 'DKT-1']);
    expect(writes()[0]!.body).toEqual({
      expected_revision: 1,
      epic_id: 'DKT-2',
      before_id: 'DKT-1',
    });
    expect(state.order).toEqual(['DKT-2', 'DKT-1', 'GF-1', 'GF-2']);
    expect(ranks()).toEqual(['1', '2']);
    expect(live()).toBe('DKT-2 moved to global position 1.');
    // First now: focus stays on its Move button, whose Move up explains why it is unavailable.
    await waitFor(() => expect(document.activeElement).toBe(moveButton('DKT-2')));
    await user.keyboard('{Enter}');
    expect(menuItem('Move up').getAttribute('aria-disabled')).toBe('true');
  });

  it('keyboard-destination: under DKT, choosing hidden GF-1 for DKT-1 sends a global anchor and keeps focus', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap?project=DKT');
    await loaded(['DKT-1', 'DKT-2']);
    await chooseMove(user, 'DKT-1', 'Move to position…');
    const dialog = await screen.findByRole('dialog', { name: 'Move DKT-1' });
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(5));
    expect(
      within(select).getByRole('option', { name: /^1 · DKT-1 \(its current position\)/ }),
    ).toHaveProperty('disabled', true);
    await user.selectOptions(select, 'GF-1');
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()[0]!.body).toEqual({ expected_revision: 1, epic_id: 'DKT-1', after_id: 'GF-1' });
    expect(state.order).toEqual(['GF-1', 'DKT-1', 'DKT-2', 'GF-2']);
    await waitFor(() => expect(ranks()).toEqual(['2', '3']));
    expect(live()).toBe('DKT-1 moved to global position 2.');
    await waitFor(() => expect(document.activeElement).toBe(moveButton('DKT-1')));
  });

  it('dialog-cancel-focus: cancelling Move to position… returns focus to the row’s Move button', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    moveButton('GF-1').focus();
    await user.keyboard('{ArrowUp}{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Move GF-1' });
    expect(screen.queryByRole('menu')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(moveButton('GF-1'));
    expect(writes()).toEqual([]);
  });

  it('keyboard-promote: Add to roadmap… places GF-3 at a chosen slot (before_id) and offers Undo; the end appends', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await user.click(
      within(document.querySelector('[data-roadmap-candidate="GF-3"]')!).getByRole('button', {
        name: 'Add to roadmap…',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Add GF-3 to the roadmap' });
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() =>
      expect(
        within(select).getByRole('option', { name: '5 · the end of the roadmap' }),
      ).toBeTruthy(),
    );
    await user.selectOptions(select, 'DKT-2');
    await user.click(within(dialog).getByRole('button', { name: 'Add here' }));
    await loaded(['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2']);
    expect(writes()[0]).toEqual({
      method: 'POST',
      path: '/api/roadmap/promote',
      body: { expected_revision: 1, epic_id: 'GF-3', before_id: 'DKT-2' },
    });
    expect(candidateIds()).toEqual(['DKT-3']);
    expect(live()).toBe('GF-3 added to the roadmap at global position 3.');
    await waitFor(() => expect(document.activeElement).toBe(moveButton('GF-3')));
    expect(toasts.snapshot().at(-1)!.onUndo).toBeTypeOf('function');
    // pointer-promote-append, by keyboard: the end sends no anchor.
    await user.click(
      within(document.querySelector('[data-roadmap-candidate="DKT-3"]')!).getByRole('button', {
        name: 'Add to roadmap…',
      }),
    );
    const d2 = await screen.findByRole('dialog', { name: 'Add DKT-3 to the roadmap' });
    const s2 = within(d2).getByLabelText('Global position (all projects)');
    await waitFor(() =>
      expect(within(s2).getByRole('option', { name: '6 · the end of the roadmap' })).toBeTruthy(),
    );
    await user.selectOptions(s2, '__end');
    await user.click(within(d2).getByRole('button', { name: 'Add here' }));
    await loaded(['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2', 'DKT-3']);
    expect(writes()[1]!.body).toEqual({ expected_revision: 2, epic_id: 'DKT-3' });
    expect(screen.getByText('No Inbox epics to add.')).toBeTruthy();
  });

  it('conflict-keyboard: a stale revision refreshes, keeps the choice, focus and dialog; retry uses the current revision', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await chooseMove(user, 'GF-2', 'Move to position…');
    const dialog = await screen.findByRole('dialog', { name: 'Move GF-2' });
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(5));
    await user.selectOptions(select, 'GF-1');
    anotherOwnerWrites();
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await waitFor(() =>
      expect(
        within(dialog).getByText('The order changed. Review the current list and try again.'),
      ).toBeTruthy(),
    );
    expect(writes()).toHaveLength(1);
    expect(state.order).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(screen.getByRole('dialog', { name: 'Move GF-2' })).toBeTruthy();
    expect(
      (within(dialog).getByLabelText('Global position (all projects)') as HTMLSelectElement).value,
    ).toBe('GF-1');
    expect(toasts.snapshot().some((t) => t.onUndo)).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await loaded(['DKT-1', 'GF-2', 'GF-1', 'DKT-2']);
    expect(writes()[1]!.body).toEqual({ expected_revision: 2, epic_id: 'GF-2', before_id: 'GF-1' });
    expect(live()).toBe('GF-2 moved to global position 2.');
  });

  it('conflict-retry (DKT-755): a refused move re-reads the picker once, before Move here is usable again', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await chooseMove(user, 'GF-2', 'Move to position…');
    const dialog = await screen.findByRole('dialog', { name: 'Move GF-2' });
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(5));
    await user.selectOptions(select, 'GF-1');
    anotherOwnerWrites();
    const pickerReads = () =>
      requests.filter((r) => r.method === 'GET' && /[?&]limit=100&candidate_limit=1/.test(r.path))
        .length;
    const before = pickerReads();
    const moveHere = within(dialog).getByRole('button', { name: 'Move here' });
    await user.click(moveHere);
    await waitFor(() => expect(writes()).toHaveLength(1));
    await waitFor(() => expect(moveHere.getAttribute('aria-disabled')).toBeNull());
    // Once Move here is usable, the picker's order must not be wiped or read again:
    // a second read left the button disabled under a fast retry (DKT-755).
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(pickerReads() - before).toBe(1);
    expect(moveHere.getAttribute('aria-disabled')).toBeNull();
    await user.click(moveHere);
    await loaded(['DKT-1', 'GF-2', 'GF-1', 'DKT-2']);
    expect(writes()[1]!.body).toEqual({ expected_revision: 2, epic_id: 'GF-2', before_id: 'GF-1' });
  });

  it('undo: Undo restores the order, announces the restored global position and refocuses the row', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await chooseMove(user, 'DKT-2', 'Move up');
    await loaded(['DKT-1', 'DKT-2', 'GF-1', 'GF-2']);
    await act(async () => toasts.snapshot().at(-1)!.onUndo!());
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(
      requests.some((r) => r.method === 'POST' && r.path === '/api/mutations/mut_1/undo'),
    ).toBe(true);
    await waitFor(() => expect(live()).toBe('Undone. DKT-2 is back at global position 3.'));
    await waitFor(() => expect(document.activeElement).toBe(moveButton('DKT-2')));
  });

  it('undo-slow-unrelated (DKT-326): Undo announces and shows the restored order without waiting for a slow Needs You refetch', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await waitFor(() =>
      expect(requests.some((r) => r.path.startsWith('/api/needs-you'))).toBe(true),
    );
    await chooseMove(user, 'DKT-2', 'Move up');
    await loaded(['DKT-1', 'DKT-2', 'GF-1', 'GF-2']);
    // From here the shell's Needs You read (an unrelated active query) hangs until released.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fake = vi.mocked(fetch);
    const serve = fake.getMockImplementation()!;
    fake.mockImplementation(async (input, init) => {
      const res = serve(input, init);
      if (new URL(String(input), 'http://docket.test').pathname === '/api/needs-you') await gate;
      return res;
    });
    const needsYouBefore = requests.filter((r) => r.path.startsWith('/api/needs-you')).length;
    // Undo refetches through the page's own query client, as in the app.
    configureUndo({ client: apiClient, queryClient });
    try {
      await act(async () => toasts.snapshot().at(-1)!.onUndo!());
      await waitFor(() => expect(live()).toBe('Undone. DKT-2 is back at global position 3.'));
      await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
      expect(toasts.snapshot().some((t) => t.message === 'Undone.')).toBe(true);
      // The unrelated query was still invalidated, and its refetch is still pending.
      expect(requests.filter((r) => r.path.startsWith('/api/needs-you')).length).toBeGreaterThan(
        needsYouBefore,
      );
    } finally {
      release();
      configureUndo({ client: apiClient, queryClient: appQueryClient });
    }
  });

  it('undo-promote-focus: Undo of a promotion pages the candidates back to it, announces it and focuses its Add control', async () => {
    const user = userEvent.setup();
    // One row per page: DKT-3 is the second candidate, on the candidates' second page.
    renderAt('/roadmap?per_page=1');
    await waitFor(() => expect(candidateIds()).toEqual(['GF-3']));
    await user.click(screen.getByRole('button', { name: 'Next candidates page' }));
    await waitFor(() => expect(candidateIds()).toEqual(['DKT-3']));
    await user.click(
      within(document.querySelector('[data-roadmap-candidate="DKT-3"]')!).getByRole('button', {
        name: 'Add to roadmap…',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Add DKT-3 to the roadmap' });
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(4));
    await user.selectOptions(select, 'GF-1');
    await user.click(within(dialog).getByRole('button', { name: 'Add here' }));
    await waitFor(() => expect(live()).toBe('DKT-3 added to the roadmap at global position 2.'));
    // One candidate is left, so the lane shows its first page.
    await waitFor(() => expect(candidateIds()).toEqual(['GF-3']));
    await act(async () => toasts.snapshot().at(-1)!.onUndo!());
    await waitFor(() => expect(live()).toBe('Undone. DKT-3 is back in the candidates.'));
    expect(state.candidates).toEqual(['GF-3', 'DKT-3']);
    await waitFor(() => expect(candidateIds()).toEqual(['DKT-3']));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(document.querySelector('[data-roadmap-candidate="DKT-3"]')!).getByRole('button', {
          name: 'Add to roadmap…',
        }),
      ),
    );
  });

  it('undo-promote-fallback: when the restored candidate is not where it was, focus lands on the Candidates heading', async () => {
    const user = userEvent.setup();
    state.epics['GF-9'] = epic('GF-9', { status: 'inbox', phase: 'inbox' });
    renderAt('/roadmap?per_page=1');
    await waitFor(() => expect(candidateIds()).toEqual(['GF-3']));
    await user.click(
      within(document.querySelector('[data-roadmap-candidate="GF-3"]')!).getByRole('button', {
        name: 'Add to roadmap…',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Add GF-3 to the roadmap' });
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(4));
    await user.selectOptions(select, 'DKT-1');
    await user.click(within(dialog).getByRole('button', { name: 'Add here' }));
    await waitFor(() => expect(live()).toBe('GF-3 added to the roadmap at global position 1.'));
    // Meanwhile a newer Inbox epic sorts ahead of it, so it comes back on the next page.
    state.undo.get('mut_1')!.candidates = ['GF-9', 'GF-3', 'DKT-3'];
    await act(async () => toasts.snapshot().at(-1)!.onUndo!());
    await waitFor(() => expect(live()).toBe('Undone. GF-3 is back in the candidates.'));
    await waitFor(() => expect(candidateIds()).toEqual(['GF-9']));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { level: 2, name: /^Candidates · / }),
      ),
    );
  });

  it('undo-after-conflict-retry: Undo after a retried move announces and pages to the rank the epic had after the conflict', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap?per_page=2');
    await loaded(['DKT-1', 'GF-1']);
    await chooseMove(user, 'DKT-1', 'Move to position…');
    const dialog = await screen.findByRole('dialog', { name: 'Move DKT-1' });
    expect(dialog.textContent).toContain('now at global position 1');
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(5));
    await user.selectOptions(select, 'DKT-2');
    // Another owner moves DKT-1 to global position 4.
    state.order = ['GF-1', 'DKT-2', 'GF-2', 'DKT-1'];
    state.revision += 1;
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await waitFor(() =>
      expect(
        within(dialog).getByText('The order changed. Review the current list and try again.'),
      ).toBeTruthy(),
    );
    await waitFor(() => expect(dialog.textContent).toContain('now at global position 4'));
    // The retry takes DKT-2's place (now global position 2).
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()[1]!.body).toEqual({
      expected_revision: 2,
      epic_id: 'DKT-1',
      before_id: 'DKT-2',
    });
    expect(state.order).toEqual(['GF-1', 'DKT-1', 'DKT-2', 'GF-2']);
    await waitFor(() => expect(live()).toBe('DKT-1 moved to global position 2.'));
    await act(async () => toasts.snapshot().at(-1)!.onUndo!());
    expect(state.order).toEqual(['GF-1', 'DKT-2', 'GF-2', 'DKT-1']);
    await waitFor(() => expect(live()).toBe('Undone. DKT-1 is back at global position 4.'));
    await loaded(['GF-2', 'DKT-1']);
    await waitFor(() => expect(document.activeElement).toBe(moveButton('DKT-1')));
  });

  it('already-ranked-refusal: promoting a candidate ranked meanwhile is refused, refreshed, with no Undo', async () => {
    const user = userEvent.setup();
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await user.click(
      within(document.querySelector('[data-roadmap-candidate="GF-3"]')!).getByRole('button', {
        name: 'Add to roadmap…',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Add GF-3 to the roadmap' });
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(4));
    await user.selectOptions(select, 'DKT-1');
    // Elsewhere, GF-3 was promoted without a revision change visible here (a stale candidate list).
    state.candidates = ['DKT-3'];
    state.order = [...state.order, 'GF-3'];
    await user.click(within(dialog).getByRole('button', { name: 'Add here' }));
    await waitFor(() => expect(candidateIds()).toEqual(['DKT-3']));
    expect(writes()).toHaveLength(1);
    expect(document.querySelector('[data-roadmap-notice]')!.textContent).toBe(
      'GF-3 is already on the roadmap. The current order is shown.',
    );
    expect(toasts.snapshot().some((t) => t.onUndo)).toBe(false);
    expect(state.order.filter((id) => id === 'GF-3')).toHaveLength(1);
  });

  it('scale-rank-1001: pages to rank 1001, moves it earlier across a page edge, and Undo restores it', async () => {
    const user = userEvent.setup();
    const ids = Array.from(
      { length: 1005 },
      (_, i) => `PX${String.fromCharCode(65 + (i % 20))}-${i + 1}`,
    );
    state = { ...baseState(), order: ids, candidates: [], next: null };
    for (const id of ids) state.epics[id] = epic(id);
    renderAt('/roadmap?per_page=100');
    await waitFor(() => expect(rankedIds()).toHaveLength(100));
    for (let p = 0; p < 10; p++) {
      await user.click(screen.getByRole('button', { name: 'Next committed page' }));
      await waitFor(() => expect(ranks()[0]).toBe(String(p * 100 + 101)));
    }
    expect(ranks()).toEqual(['1001', '1002', '1003', '1004', '1005']);
    const target = ids[1000]!;
    await chooseMove(user, target, 'Move up');
    await waitFor(() => expect(live()).toBe(`${target} moved to global position 1000.`));
    expect(writes()[0]!.body).toEqual({
      expected_revision: 1,
      epic_id: target,
      before_id: ids[999],
    });
    // It is on the previous page now, focused there.
    await waitFor(() => expect(document.activeElement).toBe(moveButton(target)));
    expect(rowEl(target).getAttribute('data-rank')).toBe('1000');
    await act(async () => toasts.snapshot().at(-1)!.onUndo!());
    await waitFor(() => expect(live()).toBe(`Undone. ${target} is back at global position 1001.`));
    await waitFor(() => expect(rowEl(target).getAttribute('data-rank')).toBe('1001'));
  }, 60_000);

  /**
   * Rank 1001 of 1,005, beyond the 100 rows the picker loads: another owner
   * moves it to 1000, the owner's move to 1 is refused and retried, then Undo.
   */
  async function scaleConflictUndo(orderOnConflict = true) {
    const user = userEvent.setup();
    const ids = Array.from(
      { length: 1005 },
      (_, i) => `PX${String.fromCharCode(65 + (i % 20))}-${i + 1}`,
    );
    state = { ...baseState(), order: ids, candidates: [], next: null };
    for (const id of ids) state.epics[id] = epic(id);
    renderAt('/roadmap?per_page=100');
    await waitFor(() => expect(rankedIds()).toHaveLength(100));
    for (let p = 0; p < 10; p++) {
      await user.click(screen.getByRole('button', { name: 'Next committed page' }));
      await waitFor(() => expect(ranks()[0]).toBe(String(p * 100 + 101)));
    }
    const target = ids[1000]!;
    await chooseMove(user, target, 'Move to position…');
    const dialog = await screen.findByRole('dialog', { name: `Move ${target}` });
    const select = within(dialog).getByLabelText('Global position (all projects)');
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(100));
    await user.selectOptions(select, ids[0]!);
    // Another owner moves it from 1001 to 1000, beyond the 100 rows the picker has loaded.
    state.order = place(state.order, { epic_id: target, before_id: ids[999] });
    state.revision += 1;
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await waitFor(() =>
      expect(
        within(dialog).getByText('The order changed. Review the current list and try again.'),
      ).toBeTruthy(),
    );
    if (orderOnConflict) {
      await waitFor(() => expect(dialog.textContent).toContain('now at global position 1000'));
    }
    // Never the rank it had when the dialog opened.
    expect(dialog.textContent).not.toContain('now at global position 1001');
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(live()).toBe(`${target} moved to global position 1.`));
    await act(async () => toasts.snapshot().at(-1)!.onUndo!());
    expect(state.order.indexOf(target)).toBe(999);
    await waitFor(() => expect(live()).toBe(`Undone. ${target} is back at global position 1000.`));
    await waitFor(() => expect(rowEl(target).getAttribute('data-rank')).toBe('1000'));
    await waitFor(() => expect(document.activeElement).toBe(moveButton(target)));
    return target;
  }

  it('scale-conflict-undo: past the picker rows, Undo after a retried move follows the rank the server restores', async () => {
    await scaleConflictUndo();
  }, 60_000);

  it('scale-conflict-undo-located: with no order read at the move revision, Undo reads where the epic is', async () => {
    conflictOmitsOrder = true;
    const target = await scaleConflictUndo(false);
    // The restored rank was read from the server: the epic's project list, 100 rows a page.
    expect(
      requests.some((r) =>
        r.path.startsWith(`/api/roadmap?project=${target.slice(0, 3)}&limit=100&candidate_limit=1`),
      ),
    ).toBe(true);
  }, 60_000);
});

describe('Roadmap pointer gestures (A2)', () => {
  /** Drag a handle onto a row's lower (after) or upper (before) half, or onto the end slot. */
  function drag(id: string, to: string | 'end', side: 'before' | 'after' = 'after') {
    const handle = document.querySelector<HTMLElement>(
      `[data-roadmap-row="${id}"] .rm-handle, [data-roadmap-candidate="${id}"] .rm-handle`,
    )!;
    fireEvent.dragStart(handle, { dataTransfer: { setData() {}, effectAllowed: 'move' } });
    const target =
      to === 'end' ? document.querySelector<HTMLElement>('[data-roadmap-endslot]')! : rowEl(to);
    // jsdom rows have no height: a negative Y is the upper half, a positive one the lower.
    const clientY = side === 'before' ? -1 : 1;
    // jsdom has no DragEvent, so the pointer's Y is set on the event by hand.
    for (const make of [createEvent.dragOver, createEvent.drop]) {
      const ev = make(target, { dataTransfer: { dropEffect: 'move' } });
      Object.defineProperty(ev, 'clientY', { value: clientY });
      fireEvent(target, ev);
    }
  }

  it('pointer-reorder: DKT-1 dropped after GF-1 sends after_id GF-1, rank 2, focus and Undo', async () => {
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    drag('DKT-1', 'GF-1', 'after');
    await loaded(['GF-1', 'DKT-1', 'DKT-2', 'GF-2']);
    expect(writes()[0]!.body).toEqual({ expected_revision: 1, epic_id: 'DKT-1', after_id: 'GF-1' });
    expect(live()).toBe('DKT-1 moved to global position 2.');
    await waitFor(() => expect(document.activeElement).toBe(rowEl('DKT-1')));
    expect(toasts.snapshot().at(-1)!.onUndo).toBeTypeOf('function');
  });

  it('pointer-promote-slot and append: GF-3 before DKT-2, then DKT-3 on the end slot with no anchor', async () => {
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    drag('GF-3', 'DKT-2', 'before');
    await loaded(['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2']);
    expect(writes()[0]).toEqual({
      method: 'POST',
      path: '/api/roadmap/promote',
      body: { expected_revision: 1, epic_id: 'GF-3', before_id: 'DKT-2' },
    });
    drag('DKT-3', 'end');
    await loaded(['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2', 'DKT-3']);
    expect(writes()[1]!.body).toEqual({ expected_revision: 2, epic_id: 'DKT-3' });
    expect(live()).toBe('DKT-3 added to the roadmap at global position 6.');
  });

  it('conflict-pointer: a drop on a stale revision refreshes, keeps focus on the row, and writes once', async () => {
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    anotherOwnerWrites();
    drag('DKT-1', 'GF-1', 'after');
    await waitFor(() =>
      expect(document.querySelector('[data-roadmap-notice]')?.textContent).toBe(
        'The order changed. Review the current list and try again.',
      ),
    );
    expect(writes()).toHaveLength(1);
    expect(state.order).toEqual(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await waitFor(() => expect(document.activeElement).toBe(rowEl('DKT-1')));
    expect(toasts.snapshot().some((t) => t.onUndo)).toBe(false);
    // Retry from the current revision.
    drag('DKT-1', 'GF-1', 'after');
    await loaded(['GF-1', 'DKT-1', 'DKT-2', 'GF-2']);
    expect(writes()[1]!.body).toMatchObject({ expected_revision: 2 });
  });

  it('same-place-noop: a drop that changes nothing says so and offers no Undo', async () => {
    renderAt('/roadmap');
    await loaded(['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    drag('DKT-1', 'GF-1', 'before');
    await waitFor(() =>
      expect(live()).toBe('DKT-1 is already at global position 1. Nothing changed.'),
    );
    expect(writes()).toHaveLength(1);
    expect(toasts.snapshot().at(-1)).toEqual(
      expect.objectContaining({
        message: 'DKT-1 is already at global position 1. Nothing changed.',
      }),
    );
    expect(toasts.snapshot().at(-1)!.onUndo).toBeUndefined();
    expect(state.revision).toBe(1);
  });
});
