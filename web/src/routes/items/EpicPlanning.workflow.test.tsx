// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import type * as QueryClientModule from '../../app/queryClient';
import { EpicPlanning } from './EpicPlanning';

const api = vi.hoisted(() => ({ answer: vi.fn() }));
vi.mock('../../app/queryClient', async (original) => ({
  ...(await original<typeof QueryClientModule>()),
  apiClient: { 'items.answer': api.answer },
}));

afterEach(() => {
  cleanup();
  api.answer.mockReset();
});

const steps = [
  { key: 'clarified_spec', title: 'Clarify', state: 'done', evidence: 'confirmed', by: null },
  { key: 'technical_plan', title: 'Spec + plan', state: 'done', evidence: 'drafted', by: null },
  { key: 'ticket_breakdown', title: 'Breakdown', state: 'todo', evidence: '', by: null },
  { key: 'verification', title: 'Verify', state: 'todo', evidence: '', by: null },
];

function show(approval = true, change?: (data: ItemDetailResponse) => void) {
  const data = {
    item: {
      id: 'TST-5',
      type: 'Epic',
      project: 'TST',
      status: 'planning',
      lead: null,
      version: 2,
      documents: [],
      open_question: approval ? { id: 'q_approval', text: 'Approve this planning set?' } : null,
      workflow_state: {
        phase: 'planning',
        substatus: 'awaiting_approval',
        next_owner: 'owner',
        next_action: 'Approve the planning set',
        flags: {
          owner_waits: 1,
          problems: 0,
          pinned: false,
          disagrees: false,
          grandfathered: false,
          planning_historical: false,
          planning_legacy: false,
        },
      },
    },
    epic_planning: {
      state: 'planning',
      request: null,
      can_request: false,
      readiness: null,
      steps,
      tickets: { ready: 0, total: 0 },
    },
    question_version: approval ? { question_id: 'q_approval', version: 3 } : null,
    question_form: approval
      ? {
          context: 'Approve the exact planning versions.',
          why_it_matters: 'Build can start.',
          options: [
            {
              label: 'Approve planning set',
              description: 'Proceed',
              consequences: 'Pins versions',
            },
            { label: 'Request changes', description: 'Revise', consequences: 'Keeps Planning' },
          ],
          recommendation_reason: 'The set is ready.',
          details: null,
          form: {
            kind: 'approve_planning_set',
            documents: [
              { name: 'spec.md', document_version_id: 'dv_spec1' },
              { name: 'plan.md', document_version_id: 'dv_plan2' },
            ],
          },
        }
      : null,
  } as unknown as ItemDetailResponse;
  change?.(data);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <EpicPlanning data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('epic Planning workflow', () => {
  it('shows the loop and the exact pinned versions, then answers the approval question', async () => {
    api.answer.mockResolvedValue({ mutation_id: 'mut_approval' });
    show();
    expect(screen.getByText('Explore / prototype')).toBeTruthy();
    expect(screen.getByText(/spec\.md.*dv_spec1/)).toBeTruthy();
    expect(screen.getByText(/plan\.md.*dv_plan2/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve set' }));
    await waitFor(() =>
      expect(api.answer).toHaveBeenCalledWith({
        params: { id: 'TST-5' },
        // DKT-656: it names the version it read, so an older one is refused.
        body: { question_id: 'q_approval', expected_version: 3, option: 'Approve planning set' },
      }),
    );
  });

  it('does not offer approval without a current approval question', () => {
    show(false);
    expect(screen.queryByRole('button', { name: 'Approve set' })).toBeNull();
  });

  it('shows a grandfathered epic as historical without invented current work', () => {
    show(false, (data) => {
      data.item.workflow_state = {
        ...data.item.workflow_state!,
        phase: 'build',
        substatus: 'building',
        flags: {
          ...data.item.workflow_state!.flags,
          grandfathered: true,
          planning_historical: true,
          planning_legacy: true,
        },
      };
      data.epic_planning!.steps = [
        { ...steps[0]!, state: 'current' },
        ...steps.slice(1),
      ] as NonNullable<ItemDetailResponse['epic_planning']>['steps'];
    });
    expect(screen.getByText('Planned before the workflow model')).toBeTruthy();
    expect(screen.queryByText(/0 of 4 planning steps complete/)).toBeNull();
    expect(screen.queryByText(/Current:/)).toBeNull();
    expect(screen.queryByText('No planning set submitted yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve set' })).toBeNull();
  });

  it('shows a post-approval epic as completed planning without approval controls', () => {
    show(true, (data) => {
      data.item.workflow_state = {
        ...data.item.workflow_state!,
        phase: 'build',
        substatus: 'approved',
        flags: {
          ...data.item.workflow_state!.flags,
          grandfathered: false,
          planning_historical: true,
          planning_legacy: false,
        },
      };
      data.epic_planning!.state = 'planned';
      // DKT-292: the current ticket has changed during Build, but these steps
      // describe the pass that made the epic Ready.
      data.epic_planning!.readiness = {
        result: 'pass',
        label: 'verifier',
        at: '2026-12-07T22:43:00.000Z',
        tickets: [
          { id: 'TST-6', version: 4, current: false },
          { id: 'TST-7', version: 5, current: false },
        ],
      };
      data.epic_planning!.steps = [
        { ...steps[0]!, state: 'done', evidence: 'spec.md v2; clarified at Ready' },
        { ...steps[1]!, state: 'done', evidence: 'plan.md v3; recorded at Ready' },
        { ...steps[2]!, state: 'done', evidence: '2 shaped tickets at Ready' },
        {
          ...steps[3]!,
          state: 'done',
          evidence:
            'Passed by verifier · run_ready · Dec 7, 2026, 10:43:00 PM UTC · 2 ticket versions checked',
        },
      ] as NonNullable<ItemDetailResponse['epic_planning']>['steps'];
      data.planning_set = {
        documents: [
          { name: 'spec.md', document_version_id: 'dv_spec1' },
          { name: 'plan.md', document_version_id: 'dv_plan2' },
        ],
        approved: true,
        current: true,
      };
    });
    expect(screen.getByText(/Planning complete/)).toBeTruthy();
    expect(screen.queryByText(/Current:/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve set' })).toBeNull();
    expect(screen.getByText(/spec\.md.*dv_spec1/)).toBeTruthy();
    const recorded = screen.getByText('Recorded planning steps').nextElementSibling!;
    expect(recorded.querySelectorAll(':scope > li')).toHaveLength(4);
    expect(recorded.textContent).toContain(
      'Done: Verify · Passed by verifier · run_ready · Dec 7, 2026, 10:43:00 PM UTC · 2 ticket versions checked',
    );
    expect(screen.getByText('Ticket versions (2)')).toBeTruthy();
    expect(recorded.textContent).toContain('TST-6 v4');
    expect(recorded.textContent).toContain('TST-7 v5');
  });
});
