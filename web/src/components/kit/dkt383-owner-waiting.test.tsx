// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { EpicCard as EpicCardData, WorkflowState } from '@docket/shared';
import { EpicCard } from './Cards';
import { WorkflowLine } from './WorkflowLine';

afterEach(cleanup);

const release: WorkflowState = {
  phase: 'release',
  status: 'progress',
  substatus: 'release_checks',
  next_owner: 'producer',
  next_action: 'Pass Production smoke.',
  pending_steps: [
    {
      kind: 'production_smoke',
      label: 'Production smoke',
      satisfied_by: 'Pass a smoke check.',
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
  definition: { id: 'docket-default', version: 18 },
  token: 'ws1.18.GF-538.1',
};

const epic = (state: WorkflowState): EpicCardData =>
  ({
    id: 'GF-538',
    type: 'Epic',
    title: 'Finished build',
    status: 'progress',
    children: { total: 2, done: 2, by_status: { done: 2 }, for_you: 0, queued: 0, blocked: 0 },
    workflow_state: state,
    lead: null,
  }) as EpicCardData;

it('shows the GF-538 producer smoke hold and vacant role on Work and the epic page', () => {
  const { container } = render(
    <MemoryRouter>
      <EpicCard epic={epic(release)} />
      <WorkflowLine state={release} assigned={false} />
    </MemoryRouter>,
  );
  expect(container.querySelector('.epiccard-progress')?.textContent).toContain('Built');
  expect(screen.getAllByText(/Production smoke.*producer.*none assigned/i).length).toBeGreaterThan(
    0,
  );
  expect(container.textContent).not.toContain('Waiting for you');
});

it('names the declared owner prerequisite and its action on Work and the epic page', () => {
  const withOwnerStep = {
    ...release,
    owner_step: {
      kind: 'release_review',
      target: 'production_smoke',
      text: 'Accept the production release.',
      source: 'declared',
    },
  } as WorkflowState;
  const { container } = render(
    <MemoryRouter>
      <EpicCard epic={epic(withOwnerStep)} />
      <WorkflowLine state={withOwnerStep} assigned={false} />
    </MemoryRouter>,
  );
  expect(container.querySelector('.epiccard-progress')?.textContent).toContain('Built');
  expect(
    screen.getAllByText(/Waiting for you: Accept the production release/i).length,
  ).toBeGreaterThan(0);
});

it('routes a pending owner-actor step to the owner without a declaration', () => {
  const ownerPending = {
    ...release,
    pending_steps: [
      {
        kind: 'release_acceptance',
        label: 'Accept the release',
        satisfied_by: 'Record owner acceptance.',
        actor: 'owner',
      },
    ],
  } as WorkflowState;
  render(
    <MemoryRouter>
      <WorkflowLine state={ownerPending} />
    </MemoryRouter>,
  );
  expect(screen.getByText('Waiting for you: Accept the release')).toBeTruthy();
});
