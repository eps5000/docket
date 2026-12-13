// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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

beforeEach(() => {
  decisionCursors = [];
  pageDecisions = decisions;
  extraPage = false;
  sessionStorage.clear();
  localStorage.clear();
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
});
