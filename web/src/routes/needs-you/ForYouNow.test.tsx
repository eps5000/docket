// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { ForYouRow } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { ForYouNow } from './ForYouNow';

afterEach(cleanup);

const question = (provider: string): ForYouRow => ({
  kind: 'question',
  item_id: 'RCP-12',
  title: 'Provider choice',
  project: 'RCP',
  question_id: 'q_1',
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

it('replays one question on refresh and updates a changed provider boundary from typed data', () => {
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
});
