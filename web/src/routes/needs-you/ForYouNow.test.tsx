// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { ForYouRow } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { ForYouNow } from './ForYouNow';

afterEach(cleanup);

const question = (provider: string): Extract<ForYouRow, { kind: 'question' }> => ({
  kind: 'question',
  item_id: 'RCP-12',
  title: 'Provider choice',
  project: 'RCP',
  question_id: 'q_1',
  run_id: 'run_live',
  asked_by: 'codex',
  text: 'Which provider should handle this operation?',
  asked_at: '2026-12-02T10:00:00.000Z',
  form: {
    context: 'The current provider cannot supply this action.',
    why_it_matters: 'Changing provider affects the exact target and cost.',
    recommendation_reason: 'Provider B meets the recorded bounds.',
    details: null,
    options: [
      {
        label: 'Provider B',
        description: 'Change provider.',
        consequences: 'Supports the action, with a migration cost.',
        recommended: true,
      },
      {
        label: 'Wait',
        description: 'Keep the current provider.',
        consequences: 'No migration, but the action remains unavailable.',
      },
    ],
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: 'Which provider handles the transfer',
      boundary: `${provider} cannot supply the requested transfer`,
    },
  },
});

it('renders one typed question when the same row appears twice during refresh', () => {
  const client = createAppQueryClient();
  const view = (rows: ForYouRow[]) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ForYouNow rows={rows} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { rerender } = render(view([question('provider-a'), question('provider-a')]));
  expect(screen.getAllByRole('button', { name: 'Answer codex on RCP-12' })).toHaveLength(1);
  expect(screen.getByText('For you now · 1')).toBeTruthy();
  expect(screen.getByText(/Boundary: provider-a cannot supply/)).toBeTruthy();
  rerender(view([question('provider-a')]));
  expect(screen.getAllByRole('button', { name: 'Answer codex on RCP-12' })).toHaveLength(1);
  rerender(view([question('provider-b')]));
  expect(screen.getAllByRole('button', { name: 'Answer codex on RCP-12' })).toHaveLength(1);
  expect(screen.getByText(/Boundary: provider-b cannot supply/)).toBeTruthy();
  expect(screen.queryByText(/Boundary: provider-a cannot supply/)).toBeNull();
  expect(screen.queryByText('Open first:')).toBeNull();
});

it('adds document links without changing the Needs you question count', () => {
  const client = createAppQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ForYouNow
          rows={[
            {
              ...question('planning'),
              item_id: 'RCP-20',
              documents: [
                { name: 'prototype.html', document_version_id: 'dv_proto1', role: 'prototype' },
                { name: 'spec.md', document_version_id: 'dv_spec1', role: 'spec' },
                { name: 'plan.md', document_version_id: 'dv_plan1', role: 'plan' },
              ],
            },
          ]}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText('For you now · 1')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'Prototype' }).closest('[data-planning-document-links]')
      ?.textContent,
  ).toContain('Open first:');
  expect(screen.getByRole('link', { name: 'Prototype' }).getAttribute('href')).toContain(
    'dv_proto1',
  );
  expect(screen.getByRole('link', { name: 'All documents' }).getAttribute('href')).toBe(
    '/items/RCP-20?tab=planning',
  );
});

it('pins planning forms first and collapses questions from ended runs', () => {
  const client = createAppQueryClient();
  const older = { ...question('older'), item_id: 'GF-25', project: 'GF', older: true };
  const outcome = {
    ...question('outcome'),
    item_id: 'GF-1',
    project: 'GF',
    question_id: 'q_outcome',
    run_id: 'run_live',
    form: {
      ...question('outcome').form!,
      form: { kind: 'confirm_outcomes' as const, outcomes: 'Ship the planned result.' },
    },
  };
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ForYouNow rows={[older, outcome]} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const card = screen.getByTestId('for-you-current');
  expect(card.textContent).toContain('GF');
  expect(card.querySelector('[data-item="GF-1"]')).toBeTruthy();
  expect(card.querySelector('[data-item="GF-25"]')).toBeNull();
  const olderGroup = screen.getByText('Older questions · 1').closest('details');
  expect(olderGroup?.open).toBe(false);
  expect(olderGroup?.querySelector('[data-item="GF-25"]')).toBeTruthy();
  expect(olderGroup?.querySelector('button')?.textContent).toContain('Dismiss');
});
