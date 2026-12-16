// @vitest-environment jsdom
/**
 * DKT-656: an answer from a chat card names the version of the question the
 * card read, on the planning choice and on the free-text answer, so Docket
 * refuses it when the question changed since.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type * as QueryClientModule from '../../app/queryClient';
import { ChatCards } from './ChatCards';

const api = vi.hoisted(() => ({ answer: vi.fn(), needsYou: vi.fn() }));
vi.mock('../../app/queryClient', async (original) => ({
  ...(await original<typeof QueryClientModule>()),
  apiClient: { 'items.answer': api.answer, 'needsYou.get': api.needsYou },
}));

afterEach(() => {
  cleanup();
  api.answer.mockReset();
  api.needsYou.mockReset();
});

const row = (form: unknown) => ({
  kind: 'question',
  item_id: 'TST-1',
  title: 'Shared lists',
  project: 'TST',
  question_id: 'q_open',
  asked_by: 'codex',
  text: 'Do these outcomes match?',
  asked_at: '2026-12-16T08:00:00.000Z',
  version: 4,
  form,
});

function show() {
  const cards = [
    {
      kind: 'question',
      record_id: 'q_open',
      title: 'Do these outcomes match?',
      href: '/items/TST-1',
      turn_id: 'ct_1',
      source_message_id: null,
      event_seq: 1,
      state: 'open',
      answer: null,
    },
  ] as ComponentProps<typeof ChatCards>['cards'];
  const chat = { item_id: 'TST-1', project_key: 'TST' } as ComponentProps<typeof ChatCards>['chat'];
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatCards cards={cards} messages={[]} chat={chat} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

it('sends the version the card read with a planning choice', async () => {
  api.needsYou.mockResolvedValue({
    for_you_now: [
      row({
        form: { kind: 'confirm_outcomes', outcomes: 'Lists can be shared.' },
        options: [
          { label: 'Confirm outcomes', description: 'Yes', consequences: 'Planning goes on' },
          { label: 'Request changes', description: 'No', consequences: 'Planning waits' },
        ],
      }),
    ],
  });
  api.answer.mockResolvedValue({ mutation_id: 'mut_1' });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm outcomes' }));
  await waitFor(() =>
    expect(api.answer).toHaveBeenCalledWith({
      params: { id: 'TST-1' },
      body: { question_id: 'q_open', expected_version: 4, option: 'Confirm outcomes' },
    }),
  );
});

it('sends the version the card read with a free-text answer', async () => {
  api.needsYou.mockResolvedValue({ for_you_now: [row(null)] });
  api.answer.mockResolvedValue({ mutation_id: 'mut_2' });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Answer q_open' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Yes, they match.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  await waitFor(() =>
    expect(api.answer).toHaveBeenCalledWith({
      params: { id: 'TST-1' },
      body: { question_id: 'q_open', expected_version: 4, text: 'Yes, they match.' },
    }),
  );
});
