// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { EpicCard, EpicRollup } from '@docket/shared';
import { EpicBoard } from './EpicLayouts';

afterEach(cleanup);

const rollup: EpicRollup = {
  counts: {
    question: 1,
    packet: 0,
    owner_step: 0,
    known_gap: 1,
    problem: 1,
    outside_blocker: 1,
    partial_exit: 0,
  },
  rows: [
    {
      kind: 'question',
      item_id: 'TST-30',
      item_title: 'Task',
      text: 'Choose a route?',
      action_label: 'Answer',
      action_href: '/items/TST-30',
    },
    {
      kind: 'problem',
      item_id: 'TST-31',
      item_title: 'Task',
      text: 'Lead quiet',
      action_label: 'Open',
      action_href: '/items/TST-31',
    },
    {
      kind: 'outside_blocker',
      item_id: 'TST-32',
      item_title: 'Task',
      text: 'Waits on outside work',
      action_label: 'Open',
      action_href: '/items/TST-32',
    },
    {
      kind: 'known_gap',
      item_id: 'TST-33',
      item_title: 'Task',
      text: 'Owner approval needed',
      action_label: 'Open',
      action_href: '/items/TST-33',
    },
  ],
};

const card = (id: string, status: EpicCard['status'] = 'inbox'): EpicCard =>
  ({
    id,
    title: `Epic ${id}`,
    type: 'Epic',
    status,
    children: {
      total: 4,
      done: 1,
      by_status: { inbox: 3, done: 1 },
      for_you: 0,
      queued: 0,
      blocked: 0,
    },
    rollup,
  }) as EpicCard;

function show(element: React.ReactNode) {
  return render(<MemoryRouter>{element}</MemoryRouter>);
}

describe('DKT-403 epic Work layouts', () => {
  it('shows five of 25 Inbox epics, then expands, with the full roll-up in the tile description', () => {
    show(<EpicBoard epics={Array.from({ length: 25 }, (_, n) => card(`TST-${n + 1}`))} />);
    const column = screen.getByRole('region', { name: 'Inbox' });
    expect(within(column).getAllByRole('link')).toHaveLength(5);
    const first = within(column).getByRole('link', { name: /Epic TST-1/ });
    expect(first.getAttribute('href')).toBe('/items/TST-1?tab=map');
    const tooltip = first.getAttribute('title') ?? '';
    const description =
      document.getElementById(first.getAttribute('aria-describedby')!)?.textContent ?? '';
    for (const words of [
      '1 for you',
      '1 problem',
      '1 wait',
      '1 not ready',
      'TST-30: Choose a route?',
    ]) {
      expect(tooltip).toContain(words);
      expect(description).toContain(words);
    }
    fireEvent.click(within(column).getByRole('button', { name: 'Show all 25' }));
    expect(within(column).getAllByRole('link')).toHaveLength(25);
  });
});
