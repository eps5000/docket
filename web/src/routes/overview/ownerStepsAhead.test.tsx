// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { OverviewResponse } from '@docket/shared';
import { OwnerStepsAhead } from './OwnerStepsAhead';

type Batch = OverviewResponse['owner_steps_ahead'];
const row: Batch['rows'][number] = {
  key: 'DKT-193/host_install/tools/docket-sync',
  item_id: 'DKT-193',
  item_title: 'Install sync helper',
  project: 'DKT',
  phase: 'queued',
  kind: 'host_install',
  target: 'tools/docket-sync',
  source: 'declared',
  text: 'Install the sync helper.',
  waits_on: 'DKT-206 to clear.',
};

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it('hides an empty batch', () => {
  const { container } = render(
    <OwnerStepsAhead batch={{ count: 0, queued: 0, in_progress: 0, rows: [] }} />,
  );
  expect(container.childElementCount).toBe(0);
});

it('opens one compact batch with the owning ticket, step and prerequisite', async () => {
  const batch: Batch = {
    count: 2,
    queued: 1,
    in_progress: 1,
    rows: [
      row,
      {
        ...row,
        key: 'DKT-194/release_review/launch',
        item_id: 'DKT-194',
        item_title: 'Release report',
        phase: 'in_progress',
        kind: 'release_review',
        target: 'launch',
        text: 'Review the launch.',
        waits_on: 'the agent to send the review packet.',
      },
    ],
  };
  render(
    <MemoryRouter>
      <OwnerStepsAhead batch={batch} />
    </MemoryRouter>,
  );
  const section = screen.getByRole('region', { name: 'Coming up for you' });
  const toggle = within(section).getByRole('button', {
    name: /Coming up for you.*2 owner steps.*queued.*in-progress/i,
  });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(within(section).queryByRole('link')).toBeNull();
  await userEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(
    within(section)
      .getByRole('link', { name: /DKT-193.*Install sync helper/ })
      .getAttribute('href'),
  ).toBe('/items/DKT-193');
  expect(within(section).getByText('Install the sync helper.')).toBeTruthy();
  expect(within(section).getByText(/Waits for: DKT-206 to clear/)).toBeTruthy();
});

it('groups the coming batch under its epic and the project No epic group', async () => {
  render(
    <MemoryRouter>
      <OwnerStepsAhead
        batch={{
          count: 2,
          queued: 2,
          in_progress: 0,
          rows: [
            { ...row, epic: { id: 'DKT-398', title: 'Epic oversight' } },
            {
              ...row,
              key: 'DKT-194/host_install/other',
              item_id: 'DKT-194',
              epic: { group: 'no-epic', project: 'DKT' },
            },
          ],
        }}
      />
    </MemoryRouter>,
  );
  await userEvent.click(screen.getByRole('button', { name: /Coming up for you/ }));
  expect(screen.getByRole('heading', { name: 'DKT-398 · Epic oversight' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'No epic · DKT' })).toBeTruthy();
});
