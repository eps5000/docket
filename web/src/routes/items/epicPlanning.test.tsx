// @vitest-environment jsdom
/**
 * DKT-153 (DKT-151 T1; FR-005, FR-006; UI_SPEC §6.3 Planning): the epic's
 * Planning section. Unplanned it offers *Start planning* with an optional
 * note; requested it says who asked and offers *Withdraw*; while planning it
 * shows the lead, the planning documents with versions, the epic's steps, the
 * latest readiness result and "n of N tickets Ready". Synthetic data only;
 * axe in both themes is in e2e/dkt153-epic-planning.spec.ts.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpicPlanning as Planning, ItemDetailResponse } from '@docket/shared';
import type * as QueryClientModule from '../../app/queryClient';
import { EpicPlanning } from './EpicPlanning';

const api = vi.hoisted(() => ({ request: vi.fn(), withdraw: vi.fn() }));
vi.mock('../../app/queryClient', async (original) => ({
  ...(await original<typeof QueryClientModule>()),
  apiClient: {
    'items.planningRequest': api.request,
    'items.planningWithdraw': api.withdraw,
  },
}));

afterEach(() => {
  cleanup();
  api.request.mockReset();
  api.withdraw.mockReset();
});

const NOW = new Date().toISOString();

const page = (
  planning: Planning | undefined,
  item: Record<string, unknown> = {},
): ItemDetailResponse =>
  ({
    item: {
      id: 'TST-1',
      project: 'TST',
      type: 'Epic',
      title: 'Synthetic epic',
      status: 'planning',
      version: 7,
      lead: null,
      documents: [],
      checklist: { plan_version: 0, work: [], checks: [], human_review: [] },
      ...item,
    },
    children: [],
    ...(planning ? { epic_planning: planning } : {}),
  }) as unknown as ItemDetailResponse;

const base: Planning = {
  state: 'unplanned',
  request: null,
  can_request: true,
  readiness: null,
  steps: [
    {
      key: 'clarified_spec',
      title: 'Clarified spec',
      state: 'current',
      evidence: 'spec.md is missing',
      by: null,
    },
    {
      key: 'technical_plan',
      title: 'Technical plan',
      state: 'todo',
      evidence: 'plan.md is missing',
      by: null,
    },
    {
      key: 'ticket_breakdown',
      title: 'Ticket breakdown',
      state: 'todo',
      evidence: 'No tickets yet',
      by: null,
    },
    {
      key: 'verification',
      title: 'Verification',
      state: 'todo',
      evidence: 'No readiness check recorded',
      by: null,
    },
  ],
  tickets: { ready: 0, total: 1 },
};

function show(data: ItemDetailResponse) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <EpicPlanning data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const section = () => screen.getByRole('region', { name: 'Planning' });

describe('the epic Planning section (FR-005, FR-006)', () => {
  it('is absent when the read has no epic_planning (a ticket or a canceled epic)', () => {
    show(page(undefined));
    expect(screen.queryByRole('region', { name: 'Planning' })).toBeNull();
  });

  it('unplanned: the notice, an optional note and Start planning sends the request', async () => {
    api.request.mockResolvedValueOnce({ mutation_id: 'mut_1', item: { id: 'TST-1' } });
    show(page(base, { status: 'inbox' }));
    expect(within(section()).getByText('· Not planned yet')).toBeTruthy();
    expect(screen.getByText('This epic hasn’t been planned yet.')).toBeTruthy();
    const note = screen.getByLabelText('Note for the producer (optional)');
    expect(note.getAttribute('maxlength')).toBe('500');
    fireEvent.change(note, { target: { value: '  Start with the import flow  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(api.request).toHaveBeenCalledTimes(1));
    expect(api.request).toHaveBeenCalledWith({
      params: { id: 'TST-1' },
      body: { expected_version: 7, note: 'Start with the import flow' },
    });
    expect(
      screen.getAllByRole('listitem').filter((li) => li.hasAttribute('data-planning-step')),
    ).toHaveLength(4);
  });

  it('requested: who asked and when, the note, and Withdraw', async () => {
    api.withdraw.mockResolvedValueOnce({ mutation_id: 'mut_2', item: { id: 'TST-1' } });
    show(
      page({
        ...base,
        state: 'requested',
        can_request: false,
        request: {
          by: 'owner',
          at: NOW,
          note: 'Import first',
          picked_up_by: null,
          picked_up_at: null,
        },
      }),
    );
    expect(within(section()).getByText('· Requested · waiting for a producer')).toBeTruthy();
    const block = section().querySelector('[data-planning-request="waiting"] p')!;
    expect(block.textContent).toMatch(
      /^Planning requested by you .* ago\. Waiting for a producer\.$/,
    );
    expect(screen.getByText('Your note: Import first')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start planning' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(api.withdraw).toHaveBeenCalledTimes(1));
    expect(api.withdraw).toHaveBeenCalledWith({
      params: { id: 'TST-1' },
      body: { expected_version: 7 },
    });
  });

  it('planning: the pickup, the lead, documents with versions, steps, readiness and n of N', () => {
    const { container } = show(
      page(
        {
          state: 'planning',
          can_request: false,
          request: {
            by: 'owner',
            at: NOW,
            note: null,
            picked_up_by: 'tst-producer',
            picked_up_at: NOW,
          },
          readiness: {
            result: 'pass',
            label: 'tst-verifier',
            at: NOW,
            tickets: [
              { id: 'TST-4', version: 3, current: true },
              { id: 'TST-5', version: 2, current: false },
            ],
          },
          tickets: { ready: 2, total: 3 },
          steps: [
            {
              key: 'clarified_spec',
              title: 'Clarified spec',
              state: 'done',
              evidence: 'spec.md v2; no open owner questions',
              by: null,
            },
            {
              key: 'technical_plan',
              title: 'Technical plan',
              state: 'done',
              evidence: 'plan.md v1',
              by: null,
            },
            {
              key: 'ticket_breakdown',
              title: 'Ticket breakdown',
              state: 'done',
              evidence: '3 shaped tickets',
              by: null,
            },
            {
              key: 'verification',
              title: 'Verification',
              state: 'blocked',
              evidence: 'Tickets not Ready: TST-5',
              by: 'tst-verifier',
            },
          ],
        },
        {
          lead: { client: 'claude', label: 'tst-producer', run_id: 'run_1', run_state: 'live' },
          documents: [
            {
              document_id: 'doc_1',
              name: 'spec.md',
              kind: 'planning',
              latest: {
                document_version_id: 'dv_1',
                version_no: 2,
                mime: 'text/markdown',
                size: 10,
                sha256: 'x',
                created_at: NOW,
                created_by: 'claude · tst-planner',
              },
            },
            {
              document_id: 'doc_2',
              name: 'brief-run_1.md',
              kind: 'brief',
              latest: {
                document_version_id: 'dv_2',
                version_no: 1,
                mime: 'text/markdown',
                size: 10,
                sha256: 'y',
                created_at: NOW,
                created_by: 'claude · tst-producer',
              },
            },
          ],
          checklist: {
            plan_version: 1,
            work: [
              { id: 'wst_1', text: 'Write the spec', state: 'done' },
              { id: 'wst_2', text: 'Readiness check', state: 'current' },
            ],
            checks: [],
            human_review: [],
          },
        },
      ),
    );
    expect(
      within(section()).getByText('· tst-producer planning · 3 of 4 planning steps complete'),
    ).toBeTruthy();
    expect(container.querySelector('[data-planning-request="picked-up"]')!.textContent).toMatch(
      /Your planning request was picked up by tst-producer .* ago\./,
    );
    expect(screen.getByText('tst-producer leads this epic’s planning.')).toBeTruthy();
    // Only planning documents, each with its version.
    const docs = container.querySelectorAll('[data-document]');
    expect([...docs].map((d) => d.getAttribute('data-document'))).toEqual(['spec.md']);
    expect(docs[0]!.textContent).toContain('v2 · claude · tst-planner');
    const steps = container.querySelectorAll('[data-planning-steps] li');
    expect([...steps].map((s) => s.getAttribute('data-planning-step'))).toEqual([
      'clarified_spec',
      'technical_plan',
      'ticket_breakdown',
      'verification',
    ]);
    expect(steps[3]!.textContent).toContain(
      'Blocked: Verification · Tickets not Ready: TST-5 · tst-verifier working',
    );
    expect(container.querySelector('[data-planning-steps]')!.textContent).not.toContain(
      'Write the spec',
    );
    expect(screen.queryByRole('button', { name: 'Start planning' })).toBeNull();
  });

  it('planning with nobody leading offers Start planning again, and says what is missing', () => {
    show(
      page({
        ...base,
        state: 'planning',
        request: {
          by: 'owner',
          at: NOW,
          note: null,
          picked_up_by: 'old-producer',
          picked_up_at: NOW,
        },
        tickets: { ready: 0, total: 0 },
      }),
    );
    expect(
      within(section()).getByText('· In planning · 0 of 4 planning steps complete'),
    ).toBeTruthy();
    expect(screen.getByText('Nobody is planning this epic now.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start planning' })).toBeTruthy();
    expect(screen.getByText('No planning documents yet.')).toBeTruthy();
    expect(screen.getByText(/No readiness check recorded/)).toBeTruthy();
  });

  it('lists undeclared tickets in the Ticket breakdown step', () => {
    show(
      page({
        ...base,
        state: 'planning',
        steps: base.steps.map((step) =>
          step.key === 'ticket_breakdown'
            ? {
                ...step,
                state: 'current',
                evidence: '2 tickets; unshaped: TST-4; undeclared: TST-4',
              }
            : step,
        ),
      }),
    );
    expect(within(section()).getByText(/undeclared: TST-4/)).toBeTruthy();
  });

  it('shows the computed next owner and exact stale verification action', () => {
    show(
      page({
        ...base,
        state: 'planning',
        planning_substatus: {
          stage: 'verification',
          next_owner: 'verifier',
          next_action: 'Readiness is stale: plan.md changed. Run a fresh verifier.',
        },
        steps: base.steps.map((step) =>
          step.key === 'verification'
            ? {
                ...step,
                state: 'blocked',
                reason: 'Readiness is stale: plan.md changed. Run a fresh verifier.',
              }
            : step,
        ),
      }),
    );
    expect(section().querySelector('[data-planning-substatus]')?.textContent).toContain(
      'Next: verifier · Readiness is stale: plan.md changed. Run a fresh verifier.',
    );
    expect(section().querySelector('[data-planning-step="verification"]')?.textContent).toContain(
      'Readiness is stale: plan.md changed. Run a fresh verifier.',
    );
  });

  it('planned: n of N in the summary, no request controls', () => {
    show(
      page(
        { ...base, state: 'planned', can_request: false, tickets: { ready: 4, total: 4 } },
        { status: 'ready' },
      ),
    );
    expect(within(section()).getByText('· 0 of 4 planning steps complete')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start planning' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
  });
});
