// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { ItemDetailResponse, WorkItem, WorkflowState } from '@docket/shared';
import { TicketCard } from '../../components/kit/Cards';
import { WorkflowLine } from '../../components/kit/WorkflowLine';
import { ChecklistTab } from './ChecklistTab';

afterEach(cleanup);

const nextAction =
  'For GF-539, pass check "Production smoke" with evidence like "commit 2b7dd6b2; deployed version 0.4.1-dev.626+g2b7dd6b" (use its merged SHA and deployed version); finish release checks and the engine closes it';

const workflow: WorkflowState = {
  phase: 'release',
  status: 'progress',
  substatus: 'release_checks',
  next_owner: 'producer',
  next_action: nextAction,
  pending_steps: [
    {
      kind: 'production_smoke',
      label: 'Production smoke',
      satisfied_by:
        'Pass a Production smoke check with evidence naming the merged commit and deployed version or image digest.',
      actor: 'producer',
    },
  ],
  blocking: [],
  flags: {
    owner_waits: 0,
    problems: 0,
    pinned: false,
    disagrees: false,
    grandfathered: true,
    planning_historical: true,
    planning_legacy: true,
  },
  definition: { id: 'docket-default', version: 9 },
  token: 'ws1.9.GF-539.139410',
};

const data = {
  item: {
    id: 'GF-539',
    status: 'progress',
    workflow_state: workflow,
    checklist: {
      plan_version: 1,
      work: [],
      checks: Array.from({ length: 4 }, (_, n) => ({
        id: `check-${n}`,
        text: `Release check ${n + 1}`,
        state: 'pass',
        evidence: 'verified',
        provenance: 'agent',
        after_review: false,
        added_by: 'agent',
      })),
      human_review: [],
      reviewed_with_epic: null,
    },
  },
  plan_history: [],
  open_packet: null,
} as unknown as ItemDetailResponse;

const workItem = {
  id: 'GF-539',
  project: 'GF',
  type: 'Epic',
  title: 'Documents groundwork',
  status: 'progress',
  priority: 1,
  epic: null,
  labels: [],
  blocked: false,
  blocked_by: [],
  lead: null,
  human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
  archived: false,
  for_you: false,
  packet_ready: false,
  workflow_state: workflow,
} as unknown as WorkItem;

it('GF-539 shape shows pending Production smoke on item and Work', () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ChecklistTab kind="epic" data={data} />
        <TicketCard item={workItem} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByText(/4\/4 passed/)).toBeTruthy();
  expect(screen.getByText(/1 release step pending/)).toBeTruthy();
  expect(screen.getAllByText(/Waiting for: Production smoke/)).toHaveLength(2);
  expect(screen.getAllByText(/merged commit and deployed version/)).toHaveLength(2);
});

it('clears the pending line when the engine advances from release checks', () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const advanced = {
    ...workflow,
    status: 'done' as const,
    substatus: 'released' as const,
    phase: 'closed' as const,
    next_owner: null,
    next_action: null,
    pending_steps: [],
  };
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ChecklistTab
          kind="epic"
          data={{ ...data, item: { ...data.item, workflow_state: advanced } }}
        />
        <TicketCard item={{ ...workItem, workflow_state: advanced }} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.queryByText(/Waiting for:/)).toBeNull();
});

it('keeps the pending release requirement beside an owner action', () => {
  render(
    <MemoryRouter>
      <WorkflowLine
        state={workflow}
        ownerAction={{ text: 'Review this item', target: '/items/GF-539' }}
      />
    </MemoryRouter>,
  );
  expect(
    screen.getByText('Waiting for: Production smoke (producer, assignment unknown)'),
  ).toBeTruthy();
  expect(screen.getByText('next: you · Review this item')).toBeTruthy();
});
