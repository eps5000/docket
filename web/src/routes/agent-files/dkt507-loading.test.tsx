// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../../app/queryClient';
import { AgentFiles } from './AgentFiles';

vi.mock('../../app/ShellState', () => ({
  useShell: () => ({ scope: 'all', setScope: vi.fn() }),
}));
vi.mock('../../app/useBootstrap', () => ({
  useBootstrap: () => ({
    data: { projects: [{ key: 'RCP', short_name: 'Recipe App' }] },
    isSuccess: true,
  }),
}));
vi.mock('../../help/HelpLink', () => ({ HelpLink: () => null }));
vi.mock('./install-common', () => ({ usePushTarget: () => ({ data: null }) }));
vi.mock('./AgentInstall', () => ({
  InstallDialog: () => null,
  InstallLog: () => null,
  InstallStateCard: () => null,
  SetUpPushLink: () => null,
}));
vi.mock('./InstallScope', () => ({ InstallOverviewCard: () => null }));
vi.mock('./WorkflowNotes', () => ({ WorkflowNotes: () => null }));
vi.mock('./Drift', () => ({
  DriftChip: () => null,
  DriftSection: () => null,
  driftCounts: () => new Map(),
  useOpenDrift: () => ({ data: null }),
}));
vi.mock('./Proposals', () => ({
  ProposalChip: () => null,
  ProposalsSection: () => null,
  proposalCounts: () => new Map(),
  usePendingProposals: () => ({ data: null }),
}));
vi.mock('./mutations', () => ({
  useResetDefault: () => vi.fn(),
  useSwitchToDefault: () => vi.fn(),
}));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const file = {
  key: 'skill:perf-0',
  kind: 'skill',
  name: 'perf-0',
  effective_layer: 'bundled',
  effective: {
    id: 'afv_1',
    version_no: 1,
    sha256: 'x'.repeat(64),
    author: 'Docket',
    note: null,
    created_at: '2026-12-13T00:00:00Z',
  },
  layers: {
    bundled: {
      id: 'afv_1',
      version_no: 1,
      sha256: 'x'.repeat(64),
      author: 'Docket',
      note: null,
      created_at: '2026-12-13T00:00:00Z',
    },
    service: null,
    project: null,
  },
  bundled_updated: false,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DKT-507 Agent files loading', () => {
  it('shows a kit loading state above the page content, then an error with Retry', async () => {
    let failFirst: (response: Response) => void = () => {};
    const first = new Promise<Response>((resolve) => {
      failFirst = resolve;
    });
    let requests = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (!String(url).startsWith('/api/agent-files')) return Promise.resolve(json(404, {}));
        requests++;
        return requests === 1
          ? first
          : Promise.resolve(
              json(200, {
                project: null,
                files: [file],
                customized_in: { 'skill:perf-0': ['RCP'] },
              }),
            );
      }),
    );
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <MemoryRouter>
          <AgentFiles />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const loading = await screen.findByRole('status', { name: 'Loading agent files' });
    const launch = screen.getByText('Start a session with Docket connected');
    expect(loading.compareDocumentPosition(launch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    failFirst(json(500, { error: { code: 'internal', message: 'Try again later.' } }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert').textContent).toContain('Try again later.');
    fireEvent.click(retry);
    await waitFor(() => expect(requests).toBe(2));
    expect(await screen.findByRole('link', { name: 'Recipe App' })).toBeTruthy();
    expect(
      (fetch as ReturnType<typeof vi.fn>).mock.calls.every(
        ([url]) => !String(url).includes('?project='),
      ),
    ).toBe(true);
  });

  it('times out a stalled list request and offers Retry', async () => {
    let aborted = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      ),
    );
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <MemoryRouter>
          <AgentFiles />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const retry = await screen.findByRole('button', { name: 'Retry' }, { timeout: 9_000 });
    expect(aborted).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain(
      'Agent files took too long to load. Try again.',
    );
    expect(retry).toBeTruthy();
  }, 10_000);
});
