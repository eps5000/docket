// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { ChatCards } from './ChatCards';

it('separates answered question and planning form titles from their answers', () => {
  const cards = [
    {
      kind: 'question',
      record_id: 'q_answered',
      title: 'Do these outcomes match?',
      href: '/items/TST-1',
      turn_id: 'ct_1',
      source_message_id: null,
      event_seq: 1,
      state: 'answered',
      answer: 'Confirm outcomes',
    },
    {
      kind: 'planning_form',
      record_id: 'f_answered',
      title: 'Approve this planning set?',
      href: '/items/TST-1',
      turn_id: 'ct_1',
      source_message_id: null,
      event_seq: 2,
      state: 'answered',
      answer: 'Approve planning set',
    },
  ] as ComponentProps<typeof ChatCards>['cards'];
  const chat = { item_id: 'TST-1', project_key: 'TST' } as ComponentProps<typeof ChatCards>['chat'];
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ChatCards cards={cards} messages={[]} chat={chat} />
      </QueryClientProvider>
    </MemoryRouter>,
  );

  expect(document.querySelector('[data-record-id="q_answered"]')?.textContent).toBe(
    'You answered: Do these outcomes match? — Answer: Confirm outcomes',
  );
  expect(document.querySelector('[data-record-id="f_answered"]')?.textContent).toBe(
    'You approved: Approve this planning set? — Answer: Approve planning set',
  );
});
