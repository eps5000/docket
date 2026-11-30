// @vitest-environment jsdom
/**
 * DKT-88 (DKT-60 FR-306, FR-401, FR-405; UI_SPEC §6.1, §6.3): a ticket added
 * mid-flight and readied by its creator is a Needs you card with
 * *Acknowledge*, *Back to Planning* and *Cancel…*, each posting its route;
 * the epic page's mid-flight line shows each ticket's reason (or "no reason
 * yet"), the self-readied mark with *Acknowledge*, and how many hold the
 * Release.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EpicMidflight, SelfReadiedRow } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { EpicMidflightLine } from '../../components/kit/EpicMidflight';
import { toasts } from '../../lib/undo';
import { AcknowledgeSelfReady, SelfReadyCards } from './SelfReadyCards';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const calls: { method: string; path: string; body: unknown }[] = [];
const item = { id: 'RCP-40', title: 'Synthetic', status: 'ready', version: 4 };

beforeEach(() => {
  toasts.reset();
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).split('?')[0]!;
      const method = init?.method ?? 'GET';
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (method === 'GET') return json(404, { code: 'not_found', message: 'Not here.' });
      return json(200, { mutation_id: 'mut_1', item });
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

const row = (over: Partial<SelfReadiedRow> = {}): SelfReadiedRow => ({
  item_id: 'RCP-40',
  title: 'Synthetic export button',
  project: 'RCP',
  epic: 'RCP-1',
  label: 'rcp-producer',
  readied_at: '2026-11-29T09:00:00.000Z',
  version: 4,
  status: 'ready',
  lead: null,
  ...over,
});
const posted = (path: string) => calls.find((x) => x.method !== 'GET' && x.path === path);

describe('self-readied cards', () => {
  it('shows the ticket, its epic and who readied it; Acknowledge, Back to Planning and Cancel post their routes', async () => {
    const user = userEvent.setup();
    wrap(<SelfReadyCards rows={[row()]} />);
    const c = within(document.querySelector('[data-self-ready-card="RCP-40"]') as HTMLElement);
    expect(
      c.getByRole('heading', { name: 'Added mid-flight and readied by its creator' }),
    ).toBeTruthy();
    expect(c.getByRole('link', { name: 'RCP-40' }).getAttribute('href')).toBe('/items/RCP-40');
    expect(c.getByRole('link', { name: 'RCP-1' })).toBeTruthy();
    expect(c.getByText(/Created and readied by rcp-producer/)).toBeTruthy();

    await user.click(c.getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() =>
      expect(posted('/api/items/RCP-40/self-ready/acknowledge')?.body).toEqual({
        expected_version: 4,
      }),
    );
    await waitFor(() =>
      expect(toasts.snapshot().map((t) => t.message)).toContain('Acknowledged RCP-40.'),
    );

    await user.click(c.getByRole('button', { name: 'Back to Planning' }));
    await waitFor(() =>
      expect(posted('/api/items/RCP-40')?.body).toEqual({
        expected_version: 4,
        status: 'planning',
      }),
    );

    await user.click(c.getByRole('button', { name: 'Cancel…' }));
    expect(document.activeElement).toBe(c.getByRole('button', { name: 'Keep item' }));
    await user.type(c.getByLabelText(/Cancel RCP-40\?/), 'Not this epic');
    await user.click(c.getByRole('button', { name: 'Cancel item' }));
    await waitFor(() =>
      expect(posted('/api/items/RCP-40/cancel')?.body).toEqual({
        expected_version: 4,
        reason: 'Not this epic',
      }),
    );
  });

  it('a ticket already In progress says who is working on it and offers no Back to Planning', () => {
    wrap(<SelfReadyCards rows={[row({ status: 'progress', lead: 'codex' })]} />);
    expect(screen.getByText(/codex is working on it/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back to Planning' })).toBeNull();
  });

  it('renders nothing without rows', () => {
    const { container } = wrap(<SelfReadyCards rows={[]} />);
    expect(container.textContent).toBe('');
  });
});

describe('the epic page mid-flight line', () => {
  const midflight: EpicMidflight = {
    started_at: '2026-11-28T09:00:00.000Z',
    untriaged: 1,
    unclassified: 1,
    added: [
      {
        id: 'RCP-40',
        title: 'Synthetic export',
        type: 'Task',
        status: 'ready',
        added_at: '2026-11-29T08:00:00.000Z',
        untriaged: false,
        reason: 'planning_miss',
        note: 'The plan missed the export seam.',
        self_readied: { label: 'rcp-producer', readied_at: '2026-11-29T09:00:00.000Z' },
      },
      {
        id: 'RCP-41',
        title: 'Synthetic crash',
        type: 'Bug',
        status: 'inbox',
        added_at: '2026-11-29T08:30:00.000Z',
        untriaged: true,
      },
    ],
  };

  it('shows each reason with its note, "no reason yet", the self-readied mark and the Release hold', async () => {
    const user = userEvent.setup();
    wrap(
      <EpicMidflightLine
        midflight={midflight}
        acknowledge={(t) => <AcknowledgeSelfReady id={t.id} />}
      />,
    );
    const line = document.querySelector('[data-epic-midflight]') as HTMLElement;
    const reason = line.querySelector('[data-midflight-reason="planning_miss"]') as HTMLElement;
    expect(reason.textContent).toBe('planning miss');
    expect(reason.getAttribute('title')).toBe('The plan missed the export seam.');
    expect(line.querySelector('[data-midflight-reason=""]')!.textContent).toBe('no reason yet');
    expect(line.querySelector('[data-self-readied="RCP-40"]')!.textContent).toContain(
      'readied by its creator',
    );
    expect(line.textContent).toContain('· 1 without a reason, holding the Release');

    await user.click(within(line).getByRole('button', { name: 'Acknowledge RCP-40' }));
    await waitFor(() =>
      expect(posted('/api/items/RCP-40/self-ready/acknowledge')?.body).toEqual({}),
    );
  });
});
