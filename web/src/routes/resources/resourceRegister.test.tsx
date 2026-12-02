// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegisterRow } from '@docket/shared';
import { ResourceRegister } from './ResourceRegister';

const api = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../app/queryClient', () => ({ apiClient: { 'resourceRegister.list': api.list } }));
vi.mock('../../app/ShellState', () => ({ useBreadcrumb: () => undefined }));

const now = '2026-12-02T12:00:00.000Z';
const row = (id: string, over: Partial<RegisterRow> = {}): RegisterRow => ({
  id,
  request_key: `request_${id}`,
  item_id: 'DKT-176',
  run_id: 'run_176',
  pending_transfer_key: null,
  dispatch_id: null,
  kind: 'worktree',
  state: 'active',
  custody: 'exact',
  host_id: 'local',
  identity: null,
  receipt_boundary: 'before_use',
  lease_holder: 'run_176',
  lease_expires_at: '2026-12-02T13:00:00.000Z',
  lease_recheck_due: false,
  observed_at: '2026-12-02T11:59:00.000Z',
  observation_source: 'host_helper',
  measure_bytes: 2_097_152,
  measure_at: '2026-12-02T11:59:00.000Z',
  hold_reason: null,
  released_at: null,
  created_at: '2026-12-02T11:00:00.000Z',
  updated_at: '2026-12-02T11:59:00.000Z',
  version: 1,
  next_action: 'await_pruner',
  ...over,
});

const rows: RegisterRow[] = [
  row('exact'),
  row('declared', {
    kind: 'dev_server',
    custody: 'declared',
    observation_source: 'agent_declaration',
    measure_bytes: null,
    measure_at: null,
    next_action: 'producer_triage',
  }),
  row('held', {
    kind: 'worker',
    state: 'unknown',
    custody: 'held',
    observation_source: 'client_claim',
    observed_at: null,
    measure_bytes: null,
    measure_at: null,
    next_action: 'producer_triage',
    hold_reason: 'C:\\private\\token',
  }),
  row('stale', {
    kind: 'process',
    observed_at: '2026-12-01T10:00:00.000Z',
    measure_bytes: null,
    measure_at: null,
    lease_recheck_due: true,
    next_action: 'fresh_host_recheck',
  }),
  row('unknown', {
    kind: 'port',
    state: 'pending',
    observed_at: null,
    observation_source: null,
    measure_bytes: null,
    measure_at: null,
    next_action: 'await_host_receipt',
  }),
  row('container', { kind: 'container' }),
  row('temp', { kind: 'temp_dir' }),
  row('session', { kind: 'session' }),
  row('other', { kind: 'other' }),
];

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/resources']}>
        <Routes>
          <Route path="/resources" element={<ResourceRegister />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(now));
  api.list.mockReset();
  api.list.mockResolvedValue({ rows, next_cursor: null });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { status: 200 })),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('private resource register', () => {
  it('shows every kind and exact, declared, held, stale and unknown evidence without host identity', async () => {
    const { container } = show();
    await screen.findByText('Unmanaged creation coverage: not reported yet');
    expect(container.querySelectorAll('[data-resource-row]')).toHaveLength(9);
    for (const kind of [
      'Worktree',
      'Worker',
      'Process',
      'Port',
      'Container',
      'Temp folder',
      'Dev server',
      'Session',
      'Other',
    ])
      expect(
        [...container.querySelectorAll('.register-main strong')].some(
          (node) => node.textContent === kind,
        ),
      ).toBe(true);
    expect(
      within(container.querySelector('[data-resource-row="exact"]')!).getByText('Exact'),
    ).toBeTruthy();
    expect(screen.getByText('Declared')).toBeTruthy();
    expect(screen.getByText('Held')).toBeTruthy();
    expect(
      within(container.querySelector('[data-resource-row="stale"]')!).getByText(/Stale/),
    ).toBeTruthy();
    expect(screen.getAllByText('Unknown').length).toBeGreaterThan(0);
    expect(
      within(container.querySelector('[data-resource-row="exact"]')!).getByText(/2 MiB/),
    ).toBeTruthy();
    expect(
      within(container.querySelector('[data-resource-row="declared"]')!).getByText('Unknown size'),
    ).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'DKT-176' })[0]?.getAttribute('href')).toBe(
      '/items/DKT-176',
    );
    expect(container.textContent).not.toContain('request_exact');
    expect(container.textContent).not.toContain('local');
    expect(container.textContent).not.toContain('C:\\private\\token');
  });

  it('filters by ticket, run, kind and state without choosing a default state', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    show();
    await screen.findByText('Unmanaged creation coverage: not reported yet');
    expect(api.list.mock.calls[0]?.[0].query.state).toBeUndefined();
    await user.type(screen.getByRole('textbox', { name: 'Ticket' }), 'DKT-176');
    await user.type(screen.getByRole('textbox', { name: 'Run' }), 'run_176');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind' }), 'worker');
    await user.selectOptions(screen.getByRole('combobox', { name: 'State' }), 'unknown');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(api.list).toHaveBeenLastCalledWith({
      query: {
        item_id: 'DKT-176',
        run_id: 'run_176',
        kind: 'worker',
        state: 'unknown',
        limit: 100,
      },
    });
  });

  it('shows a private empty state and offers retry after an error', async () => {
    api.list.mockResolvedValueOnce({ rows: [], next_cursor: null });
    const { unmount } = show();
    expect(await screen.findByText('No resources match these filters.')).toBeTruthy();
    expect(screen.getByText('Unmanaged creation coverage: not reported yet')).toBeTruthy();
    unmount();
    api.list.mockRejectedValueOnce(new Error('C:\\private\\token unavailable'));
    show();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText(/C:\\private\\token/)).toBeNull();
  });

  it('keeps a host-observed held row visible and loads later pages', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api.list.mockResolvedValueOnce({
      rows: [row('discovery', { custody: 'held', observation_source: 'host_helper' })],
      next_cursor: 'page_2',
    });
    api.list.mockResolvedValueOnce({ rows: [row('later')], next_cursor: null });
    const { container } = show();
    expect(await screen.findByText('Unmanaged creation coverage: not reported yet')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Load more resources' }));
    expect(container.querySelectorAll('[data-resource-row]')).toHaveLength(2);
    expect(api.list.mock.calls[1]?.[0].query.cursor).toBe('page_2');
  });

  it('shows host coverage holds with source, completeness, age and next actor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              rows: [
                {
                  kind: 'worker',
                  source: 'orca',
                  observed_at: '2026-12-02T11:50:00.000Z',
                  complete: false,
                  unmatched_count: 3,
                  next_actor: 'coordinator',
                  held: true,
                },
              ],
            }),
            { status: 200 },
          ),
      ),
    );
    show();
    const coverage = await screen.findByText(/3 unmatched/);
    expect(coverage.textContent).toContain('Worker · Orca · Held · Incomplete scan');
    expect(coverage.textContent).toContain('10m ago');
    expect(coverage.textContent).toContain('Next: Coordinator');
    expect(screen.queryByText('Unmanaged creation coverage: not reported yet')).toBeNull();
  });
});
