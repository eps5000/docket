// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { ActivityRow, ItemDetailResponse } from '@docket/shared';
import { HistorySection } from './HistorySection';

afterEach(cleanup);

it('shows only bounded delegated-choice provenance from the merged activity contract', () => {
  const activity: ActivityRow = {
    cursor: '1',
    at: '2026-12-02T10:00:00.000Z',
    actor: 'codex',
    actor_kind: 'agent',
    item_id: 'RCP-14',
    project: 'RCP',
    type: 'grant.choice_recorded',
    summary: 'codex recorded a routine choice',
    grant_choice: { grant_id: 'grt_17', grant_version: 2, reason_code: 'reversibility' },
  };
  const data = {
    item: { id: 'RCP-14' },
    activity: [activity],
    notes_unread: 0,
    decisions: [],
  } as unknown as ItemDetailResponse;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <HistorySection kind="ticket" data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const line = screen.getByText(/Routine choice under grant grt_17 v2/);
  expect(line.textContent).toContain('Reason: reversibility');
  expect(document.body.textContent).not.toMatch(/private|scratch|secret|raw target/);
});
