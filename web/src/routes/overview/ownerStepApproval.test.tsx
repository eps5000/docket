// @vitest-environment jsdom
/** DKT-352: approving an eligible future step is one bounded owner click. */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OwnerStepAheadRow } from '@docket/shared';
import { OwnerStepApproval } from './OwnerStepApproval';

const row: OwnerStepAheadRow = {
  key: 'DKT-193/host_install/tools/docket-sync',
  item_id: 'DKT-193',
  item_title: 'Install sync helper',
  project: 'DKT',
  phase: 'queued',
  kind: 'host_install',
  target: 'tools/docket-sync',
  text: 'Install the reviewed sync helper.',
  source: 'declared',
  declared_at: '2026-12-09T12:00:00.000Z',
  waits_on: 'the reviewed change to merge.',
  preapproval: 'eligible',
};

let bodies: unknown[];
beforeEach(() => {
  bodies = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ mutation_id: 'mut_1', grant: { id: 'grt_1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows the plain narrow grant summary and approves with one click while details stay closed', async () => {
  render(<OwnerStepApproval row={row} />);
  const summary = screen.getByText(/agent may install.*tools\/docket-sync/i);
  expect(summary.textContent).toMatch(/Docket host.*once.*seven days/i);
  expect(screen.getByText(/after the ticket.s reviewed PR merges/i)).toBeTruthy();
  const details = screen.getByText('Grant details');
  expect(details.closest('details')?.open).toBe(false);

  await userEvent.click(screen.getByRole('button', { name: 'Approve once' }));
  await waitFor(() => expect(screen.getByText('Preapproved')).toBeTruthy());
  expect(document.activeElement).toBe(screen.getByText('Preapproved'));
  expect(bodies).toEqual([
    {
      kind: 'host_install',
      target: 'tools/docket-sync',
      declared_at: '2026-12-09T12:00:00.000Z',
    },
  ]);
});

it('shows an already approved step without another approval button', () => {
  render(<OwnerStepApproval row={{ ...row, preapproval: 'approved' }} />);
  expect(screen.getByText('Preapproved')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();
});
