// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DecisionRecord } from '@docket/shared';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../../app/queryClient';
import { ShellStateProvider } from '../../app/ShellState';
import { LabelPage } from './LabelPage';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const decisions: DecisionRecord[] = Array.from({ length: 30 }, (_, index) => ({
  id: `dec_${index + 1}`,
  project: 'RCP',
  scope: { kind: 'label', id: 'launch' },
  title: `Decision ${index + 1}`,
  decision_md: `Text for decision ${index + 1}.`,
  rationale_md: null,
  authority: 'agent',
  author: 'codex',
  status: 'active',
  supersedes_id: null,
  superseded_by_id: null,
  created_at: '2026-12-12T10:00:00.000Z',
  confirmed_at: null,
  version: 1,
}));

let decisionCursors: (string | null)[];
let pageDecisions: DecisionRecord[];
let extraPage: boolean;
let failPage2: boolean;
let pausePage2: boolean;
let releasePage2: (() => void) | undefined;

/** The page moves focus on a frame. Frames come late here, so a check that doesn't wait fails. */
const FRAME_MS = 60;

beforeEach(() => {
  decisionCursors = [];
  pageDecisions = decisions;
  extraPage = false;
  failPage2 = false;
  pausePage2 = false;
  releasePage2 = undefined;
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) =>
    window.setTimeout(() => run(performance.now()), FRAME_MS),
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const request = new URL(String(url), 'http://localhost');
      if (request.pathname === '/api/labels/RCP/launch') {
        return json({
          label: { project: 'RCP', name: 'launch', brief_md: null, brief_by: null, brief_at: null },
          counts: { total: 0, done: 0, planning: 0 },
          by_epic: [],
          decisions: [],
        });
      }
      if (request.pathname === '/api/decisions') {
        expect(request.searchParams.get('project')).toBe('RCP');
        expect(request.searchParams.get('scope_kind')).toBe('label');
        expect(request.searchParams.get('scope_id')).toBe('launch');
        const cursor = request.searchParams.get('cursor');
        decisionCursors.push(cursor);
        if (cursor === 'page_2' && pausePage2)
          await new Promise<void>((resolve) => {
            releasePage2 = resolve;
          });
        if (cursor === 'page_2' && failPage2)
          return new Response(
            JSON.stringify({ error: { code: 'bad_cursor', message: 'Later page failed.' } }),
            {
              status: 400,
              headers: { 'content-type': 'application/json' },
            },
          );
        if (cursor === 'page_3')
          return json({
            items: [{ ...decisions[0]!, id: 'dec_31', title: 'Decision 31' }],
            next_cursor: null,
          });
        return json(
          cursor === 'page_2'
            ? { items: pageDecisions.slice(25), next_cursor: extraPage ? 'page_3' : null }
            : { items: pageDecisions.slice(0, 25), next_cursor: 'page_2' },
        );
      }
      throw new Error(`Unexpected request: ${request.pathname}`);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderAt(path: string) {
  const router = createMemoryRouter([{ path: '/labels/:project/:name', element: <LabelPage /> }], {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <ShellStateProvider>
        <RouterProvider router={router} />
      </ShellStateProvider>
    </QueryClientProvider>,
  );
}

describe('label page decisions', () => {
  it('loads one bounded page first, then makes every decision reachable through paging', async () => {
    const user = userEvent.setup();
    renderAt('/labels/RCP/launch');
    expect(await screen.findByText('Decision 25')).toBeTruthy();
    expect(decisionCursors).toEqual([null]);
    expect(screen.queryByText('Decision 30')).toBeNull();
    expect(
      screen.getByRole('region', { name: 'Decisions' }).querySelector('.sechead')?.textContent,
    ).toContain('25 shown');

    await user.click(screen.getByRole('button', { name: 'Load more decisions' }));
    expect(await screen.findByText('Decision 30')).toBeTruthy();
    expect(decisionCursors).toEqual([null, 'page_2']);
    expect(
      screen.getByRole('region', { name: 'Decisions' }).querySelector('.sechead')?.textContent,
    ).toContain('30 in scope');
    expect(screen.queryByRole('button', { name: 'Load more decisions' })).toBeNull();
  });

  it('follows a deep link to the 30th decision and focuses it', async () => {
    extraPage = true;
    renderAt('/labels/RCP/launch?decision=dec_30');
    await waitFor(() => {
      const target = document.querySelector<HTMLElement>('[data-decision="dec_30"]');
      expect(target).toBeTruthy();
      expect(document.activeElement).toBe(target);
      expect(target!.classList.contains('focused')).toBe(true);
    });
    expect(decisionCursors).toEqual([null, 'page_2']);
    expect(screen.queryByText('Decision 31')).toBeNull();
  });

  it('reveals an inactive linked decision on a later page', async () => {
    pageDecisions = [...decisions.slice(0, 29), { ...decisions[29]!, status: 'withdrawn' }];
    renderAt('/labels/RCP/launch?decision=dec_30');
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('[data-decision="dec_30"]')),
    );
    expect(
      screen.getByRole('button', { name: /^Hide retired, withdrawn and superseded/ }),
    ).toBeTruthy();
    expect(decisionCursors).toEqual([null, 'page_2']);
  });

  it('stops at the end while resolving an unknown linked decision', async () => {
    extraPage = true;
    renderAt('/labels/RCP/launch?decision=dec_unknown');
    await waitFor(() => expect(decisionCursors).toEqual([null, 'page_2', 'page_3']));
    expect(screen.queryByText('Decision 30')).toBeTruthy();
  });

  it('stops a failed link walk until Retry, keeping the first page visible', async () => {
    failPage2 = true;
    const user = userEvent.setup();
    renderAt('/labels/RCP/launch?decision=dec_30');
    expect(await screen.findByText('Decision 25')).toBeTruthy();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('More decisions could not load'),
    );
    expect(screen.getByText('Decision 25')).toBeTruthy();
    expect(decisionCursors).toEqual([null, 'page_2']);

    failPage2 = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('[data-decision="dec_30"]')),
    );
    expect(decisionCursors).toEqual([null, 'page_2', 'page_2']);
  });

  it('keeps loaded records visible and offers Retry when Load more fails', async () => {
    failPage2 = true;
    const user = userEvent.setup();
    renderAt('/labels/RCP/launch');
    await screen.findByText('Decision 25');
    await user.click(screen.getByRole('button', { name: 'Load more decisions' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('More decisions could not load'),
    );
    expect(screen.getByText('Decision 25')).toBeTruthy();
    expect(decisionCursors).toEqual([null, 'page_2']);

    failPage2 = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Decision 30')).toBeTruthy();
    expect(decisionCursors).toEqual([null, 'page_2', 'page_2']);
  });

  it('keeps Load more focused while loading and focuses the first new record when it disappears', async () => {
    pausePage2 = true;
    const user = userEvent.setup();
    renderAt('/labels/RCP/launch');
    await screen.findByText('Decision 25');
    const more = screen.getByRole('button', { name: 'Load more decisions' });
    await user.click(more);
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute('aria-disabled')).toBe('true');
    releasePage2?.();
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('[data-decision="dec_26"]')),
    );
    expect(screen.queryByRole('button', { name: 'Load more decisions' })).toBeNull();
  });

  it.each([false, true])(
    'keeps focus in a decision form when a pending page arrives (more pages: %s)',
    async (hasExtraPage) => {
      extraPage = hasExtraPage;
      pausePage2 = true;
      const user = userEvent.setup();
      renderAt('/labels/RCP/launch');
      await screen.findByText('Decision 25');
      await user.click(screen.getByRole('button', { name: 'Load more decisions' }));
      await user.click(screen.getByRole('button', { name: '+ Record a decision' }));
      const title = screen.getByRole('textbox', { name: /Title/ });
      await user.type(title, 'Draft title');
      expect(document.activeElement).toBe(title);
      releasePage2?.();
      await screen.findByText('Decision 30');
      // The page decides on its own frame, asked for before this one.
      await new Promise(requestAnimationFrame);
      expect(document.activeElement).toBe(title);
      expect(title).toHaveProperty('value', 'Draft title');
    },
  );

  it('labels partial inactive and empty active lists as shown, not complete totals', async () => {
    pageDecisions = decisions.map((record) => ({ ...record, status: 'withdrawn' }));
    renderAt('/labels/RCP/launch');
    expect(await screen.findByText('No active decisions shown yet.')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Show retired, withdrawn and superseded (25 shown)' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load more decisions' })).toBeTruthy();
  });

  it('focuses the first visible new decision when the first new one is withdrawn', async () => {
    pageDecisions = [
      ...decisions.slice(0, 25),
      { ...decisions[25]!, status: 'withdrawn' },
      ...decisions.slice(26),
    ];
    const user = userEvent.setup();
    renderAt('/labels/RCP/launch');
    await screen.findByText('Decision 25');
    await user.click(screen.getByRole('button', { name: 'Load more decisions' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('[data-decision="dec_27"]')),
    );
  });

  it('focuses the inactive toggle when the final page has no visible new decision', async () => {
    pageDecisions = [
      ...decisions.slice(0, 25),
      ...decisions.slice(25).map((record) => ({ ...record, status: 'withdrawn' as const })),
    ];
    const user = userEvent.setup();
    renderAt('/labels/RCP/launch');
    await screen.findByText('Decision 25');
    await user.click(screen.getByRole('button', { name: 'Load more decisions' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: /^Show retired, withdrawn and superseded/ }),
      ),
    );
  });

  it('moves focus to Load more after Retry succeeds with another page remaining', async () => {
    extraPage = true;
    failPage2 = true;
    const user = userEvent.setup();
    renderAt('/labels/RCP/launch');
    await screen.findByText('Decision 25');
    await user.click(screen.getByRole('button', { name: 'Load more decisions' }));
    await screen.findByRole('alert');
    failPage2 = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Decision 30');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Load more decisions' }),
      ),
    );
    expect(decisionCursors).toEqual([null, 'page_2', 'page_2']);
  });

  // React Query draws new rows from a timer, so a browser frame can come before them (DKT-685).
  it.each([
    { last: 'active', focus: 'the first new record' },
    { last: 'withdrawn', focus: 'the inactive toggle' },
  ] as const)(
    'focuses $focus when a frame comes before the new rows are drawn',
    async ({ last }) => {
      vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
        queueMicrotask(() => run(performance.now()));
        return 0;
      });
      pageDecisions = [
        ...decisions.slice(0, 25),
        ...decisions.slice(25).map((record) => ({ ...record, status: last })),
      ];
      const user = userEvent.setup();
      renderAt('/labels/RCP/launch');
      await screen.findByText('Decision 25');
      await user.click(screen.getByRole('button', { name: 'Load more decisions' }));
      await waitFor(() =>
        expect(document.activeElement).toBe(
          last === 'active'
            ? document.querySelector('[data-decision="dec_26"]')
            : screen.getByRole('button', { name: /^Show retired, withdrawn and superseded/ }),
        ),
      );
    },
  );

  it('guards Retry against repeated clicks while its page is loading', async () => {
    failPage2 = true;
    const user = userEvent.setup();
    renderAt('/labels/RCP/launch');
    await screen.findByText('Decision 25');
    await user.click(screen.getByRole('button', { name: 'Load more decisions' }));
    await screen.findByRole('alert');
    failPage2 = false;
    pausePage2 = true;
    const retry = screen.getByRole('button', { name: 'Retry' });
    await user.click(retry);
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(decisionCursors).toEqual([null, 'page_2', 'page_2']);
    releasePage2?.();
    expect(await screen.findByText('Decision 30')).toBeTruthy();
  });
});
