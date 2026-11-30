// @vitest-environment jsdom
/**
 * DKT-60 FR-107 (DKT-66; UI_SPEC §6.1 Review moves): an agent's proposal to
 * move a human review step to an agent check is a card on Needs you, with
 * the step, "Replaced by:", "Why:", who asked, *Approve* and *Keep as
 * review*; a project with two or more pending moves gets "N review moves in
 * <project>" with *Approve all*. Each action posts its route and toasts.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewMoveRow } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { toasts } from '../../lib/undo';
import { ReviewMoveCards } from './ReviewMoveCards';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const calls: { method: string; path: string; body: unknown }[] = [];

beforeEach(() => {
  toasts.reset();
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).split('?')[0]!;
      const method = init?.method ?? 'GET';
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (path === '/api/bootstrap') {
        return json(200, {
          server_version: '0.0.0',
          server_time: '2026-11-29T10:00:00.000Z',
          projects: [
            {
              key: 'RCP',
              name: 'Recipe App',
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
      if (/^\/api\/review-moves\/[^/]+\/decision$/.test(path)) {
        return json(200, { mutation_id: 'mut_1', move: {}, item: {}, check_id: null });
      }
      if (path === '/api/projects/RCP/review-moves/approve-all') {
        return json(200, { mutation_id: 'mut_2', approved: [] });
      }
      return json(404, { code: 'not_found', message: 'Not here.' });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wrap(children: ReactNode) {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const move = (id: string, over: Partial<ReviewMoveRow> = {}): ReviewMoveRow => ({
  id,
  project: 'RCP',
  item_id: 'RCP-17',
  item_title: 'Week view polish',
  hr_item_id: `hr_${id}`,
  step: 'Walk through the week view on a phone.',
  check: 'Week view e2e passes at 390px',
  reason: 'An agent can run it.',
  state: 'pending',
  requested_by: 'codex · rcp-producer',
  requested_at: '2026-11-29T09:00:00.000Z',
  version: 2,
  ...over,
});

describe('review-move cards', () => {
  it('a card shows the step, its replacement and why; Approve and Keep as review post the decision', async () => {
    const user = userEvent.setup();
    wrap(<ReviewMoveCards moves={[move('rvm_a')]} />);
    const card = document.querySelector('[data-review-move-card="rvm_a"]') as HTMLElement;
    const c = within(card);
    expect(
      c.getByRole('heading', { name: 'Move this review step to an agent check?' }),
    ).toBeTruthy();
    expect(c.getByRole('link', { name: 'RCP-17' }).getAttribute('href')).toBe('/items/RCP-17');
    expect(c.getByText('Week view polish')).toBeTruthy();
    expect(c.getByText('Walk through the week view on a phone.')).toBeTruthy();
    expect(c.getByText('Replaced by:').parentElement!.textContent).toBe(
      'Replaced by: Week view e2e passes at 390px',
    );
    expect(c.getByText('Why:').parentElement!.textContent).toBe('Why: An agent can run it.');
    expect(c.getByText(/Asked by codex · rcp-producer/)).toBeTruthy();
    // One pending move: no Approve all line.
    expect(screen.queryByRole('button', { name: 'Approve all' })).toBeNull();

    await user.click(c.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.find((x) => x.path === '/api/review-moves/rvm_a/decision')?.body).toEqual({
        decision: 'approve',
        expected_version: 2,
      }),
    );
    await waitFor(() =>
      expect(toasts.snapshot().map((t) => t.message)).toContain(
        'Moved “Walk through the week view on a phone.” on RCP-17 to an agent check.',
      ),
    );

    calls.length = 0;
    await user.click(c.getByRole('button', { name: 'Keep as review' }));
    await waitFor(() =>
      expect(calls.find((x) => x.path === '/api/review-moves/rvm_a/decision')?.body).toEqual({
        decision: 'keep',
        expected_version: 2,
      }),
    );
    await waitFor(() =>
      expect(toasts.snapshot().map((t) => t.message)).toContain(
        'Kept “Walk through the week view on a phone.” on RCP-17 as human review.',
      ),
    );
  });

  it('two or more pending moves in a project get one Approve all line for every card shown', async () => {
    const user = userEvent.setup();
    wrap(
      <ReviewMoveCards
        moves={[move('rvm_a'), move('rvm_b', { item_id: 'RCP-18' }), move('rvm_c')]}
      />,
    );
    expect(document.querySelectorAll('[data-review-move-card]')).toHaveLength(3);
    await waitFor(() => expect(screen.getByText('3 review moves in Recipe App')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: 'Approve all' }));
    await waitFor(() =>
      expect(
        calls.find((x) => x.path === '/api/projects/RCP/review-moves/approve-all')?.body,
      ).toEqual({ move_ids: ['rvm_a', 'rvm_b', 'rvm_c'] }),
    );
    await waitFor(() =>
      expect(toasts.snapshot().map((t) => t.message)).toContain(
        'Moved 3 review steps in Recipe App to agent checks.',
      ),
    );
  });

  it('renders nothing without pending moves', () => {
    const { container } = wrap(<ReviewMoveCards moves={[]} />);
    expect(container.textContent).toBe('');
  });
});
