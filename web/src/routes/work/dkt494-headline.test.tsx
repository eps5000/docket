// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import type { EpicCard, EpicListHeadline } from '@docket/shared';
import { EpicCard as EpicTile } from '../../components/kit/Cards';
import { EpicHeadline } from '../../components/kit/EpicHeadline';
import { EpicListLayout } from './ListLayout';

afterEach(cleanup);

const cases: Array<[EpicListHeadline['verdict'], string]> = [
  ['needs_you', 'Needs you'],
  ['stuck', 'Stuck'],
  ['waiting', 'Waiting'],
  ['agents_on_it', 'Agents on it'],
  ['not_started', 'Not started'],
  ['done', 'Done'],
];

function epic(index: number, headline?: EpicListHeadline): EpicCard {
  return {
    id: `STR-${100 + index}`,
    project: 'STR',
    title: `Creator workspace and release planning for team ${index}`,
    type: 'Epic',
    status: 'progress',
    children: { total: 7, done: 2, by_status: { progress: 5, done: 2 }, for_you: 1 },
    rollup: {
      counts: {
        question: 1,
        packet: 0,
        owner_step: 0,
        known_gap: 0,
        problem: 1,
        outside_blocker: 0,
        partial_exit: 0,
      },
      rows: [],
      stalled: 'Stalled: duplicate old signal',
    },
    waits_on: [{ epic: 'STR-77', title: 'Earlier epic', tickets: 2 }],
    headline,
  } as unknown as EpicCard;
}

for (const [verdict, word] of cases) {
  for (const variant of [1, 2]) {
    it(`uses the server ${verdict} headline in the page, tile and row (${variant})`, () => {
      const headline: EpicListHeadline = {
        verdict,
        verdict_word: word,
        text: `Team ${variant} ${verdict} needs a decision about its long creator workspace release sequence.`,
        at_epic: `STR-${80 + variant}`,
      };
      const card = epic(variant, headline);
      render(
        <MemoryRouter>
          <EpicHeadline size="page" headline={headline as never} />
          <EpicTile epic={card} />
          <EpicListLayout epics={[card]} />
        </MemoryRouter>,
      );
      const parts = document.querySelectorAll('[data-epic-headline]');
      expect(parts).toHaveLength(3);
      for (const part of parts) {
        expect(part.textContent).toContain(word);
        expect(part.textContent).toContain(headline.text);
      }
      const tile = document.querySelector('a.epiccard')!;
      expect(tile.querySelector('[data-epic-stalled]')).toBeNull();
      expect(tile.querySelector('[data-epic-signal]')).toBeNull();
      expect(tile.getAttribute('title')).toContain(headline.text);
      expect(tile.getAttribute('title')).toContain(card.title);
      expect(tile.querySelector('[data-epic-line="progress"] > span:last-child')?.textContent).toBe(
        '2/7',
      );
      expect(tile.querySelector('[data-epic-sentence]')?.getAttribute('tabindex')).toBe('0');
      expect(document.querySelector('[data-layout="list"] th:nth-child(4)')?.textContent).toBe(
        'Where it stands',
      );
      expect(screen.queryByRole('columnheader', { name: 'Waits on' })).toBeNull();
      const row = screen.getByRole('row', { name: new RegExp(card.id) });
      expect(within(row).getByText(headline.text).getAttribute('title')).toBe(headline.text);
    });
  }
}

it('does not reserve an empty headline line when an older response has none', () => {
  const card = epic(3);
  render(
    <MemoryRouter>
      <EpicTile epic={card} />
      <EpicListLayout epics={[card]} />
    </MemoryRouter>,
  );
  expect(document.querySelector('a.epiccard [data-epic-headline]')).toBeNull();
  expect(
    screen.getByRole('row', { name: /STR-103/ }).querySelector('[data-epic-headline]'),
  ).toBeNull();
});

it('shows only No tickets on the second line when a headline has no tickets', () => {
  const card = {
    ...epic(5, {
      verdict: 'not_started',
      verdict_word: 'Not started',
      text: 'Planning can begin when the owner asks for it.',
      at_epic: 'STR-105',
    }),
    children: { total: 0, done: 0, by_status: {}, for_you: 0 },
  } as EpicCard;
  const { container } = render(
    <MemoryRouter>
      <EpicTile epic={card} />
    </MemoryRouter>,
  );
  expect(
    container.querySelector('[data-epic-line="progress"] > span:last-child')?.textContent,
  ).toBe('No tickets');
});

it('keeps the matching filter count without repeating the owner attention signal', () => {
  const card = epic(4, {
    verdict: 'waiting',
    verdict_word: 'Waiting',
    text: 'An earlier epic needs the owner to choose its next step.',
    at_epic: 'STR-77',
  });
  const { container } = render(
    <MemoryRouter>
      <EpicTile epic={card} matched={{ count: 3, word: 'blocked' }} />
    </MemoryRouter>,
  );
  const tile = container.querySelector('a.epiccard')!;
  expect(tile.querySelector('[data-epic-match]')?.textContent).toBe('3 blocked');
  expect(tile.textContent).toContain('Waiting');
  expect(tile.textContent).not.toContain('1 for you');
  expect(tile.querySelector('[data-epic-stalled]')).toBeNull();
});
