// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { EpicRollup as EpicRollupData } from '@docket/shared';
import { EpicRollup } from './EpicRollup';

afterEach(cleanup);

it('shows each ticket action above the epic tabs and hides an empty roll-up', () => {
  const rollup: Pick<EpicRollupData, 'rows'> = {
    rows: [
      {
        kind: 'question',
        item_id: 'TST-2',
        item_title: 'First ticket',
        text: 'Which option?',
        action_label: 'Answer',
        action_href: '/items/TST-2',
      },
      {
        kind: 'packet',
        item_id: 'TST-3',
        item_title: 'Second ticket',
        text: 'Review ready',
        action_label: 'Open packet',
        action_href: '/review/TST-3',
      },
      {
        kind: 'problem',
        item_id: 'TST-4',
        item_title: 'Third ticket',
        text: 'Lead went stale',
        resolver: 'producer',
        action_label: 'Open problem',
        action_href: '/items/TST-4?problem=stale_run',
      },
    ],
  };
  const view = render(
    <MemoryRouter>
      <EpicRollup rollup={rollup} />
    </MemoryRouter>,
  );
  expect(screen.getByRole('region', { name: 'Across its tickets' })).toBeTruthy();
  expect(screen.getByRole('link', { name: /Answer/ }).getAttribute('href')).toBe('/items/TST-2');
  expect(screen.getByRole('link', { name: /Open packet/ }).getAttribute('href')).toBe(
    '/review/TST-3',
  );
  expect(screen.getByText(/producer/)).toBeTruthy();
  view.rerender(
    <MemoryRouter>
      <EpicRollup rollup={{ rows: [] }} />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('region', { name: 'Across its tickets' })).toBeNull();
});

it('shows one new chat reply in the epic roll-up and clears it when read', () => {
  const view = render(
    <MemoryRouter>
      <EpicRollup rollup={{ rows: [] }} unreadReplies={1} epicId="TST-1" />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: 'Chat · 1 new reply' }).getAttribute('href')).toBe(
    '/items/TST-1?tab=chat',
  );
  view.rerender(
    <MemoryRouter>
      <EpicRollup rollup={{ rows: [] }} unreadReplies={0} epicId="TST-1" />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('link', { name: /new reply/ })).toBeNull();
});
