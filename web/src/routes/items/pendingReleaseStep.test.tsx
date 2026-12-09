// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { ItemDetailResponse, WorkflowState } from '@docket/shared';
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

it('GF-539 shape shows pending Production smoke on item and Work', () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ChecklistTab kind="epic" data={data} />
        <WorkflowLine state={workflow} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByText(/4\/4 passed/)).toBeTruthy();
  expect(screen.getAllByText(/Waiting for: Production smoke/)).toHaveLength(2);
  expect(screen.getAllByText(/merged SHA and deployed version/)).toHaveLength(2);
});
