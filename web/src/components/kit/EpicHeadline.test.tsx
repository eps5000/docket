// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import type { EpicHeadline as HeadlineData } from '@docket/shared';
import { EpicHeadline, type EpicHeadlineWithEntries } from './EpicHeadline';
import { EPIC_HEADLINE_STATES } from '@docket/shared';
import { HEADLINE_EXAMPLES } from '../../routes/dev/kit';

afterEach(cleanup);

const base: EpicHeadlineWithEntries = {
  state: 'many',
  verdict: 'needs_you',
  verdict_word: 'Needs you',
  text: '3 things need you.',
  detail: 'The first one holds up the most work.',
  owner_rows: [
    {
      target: 'DKT-432',
      text: 'Try the chat page: 2 things to check, about 10 minutes',
      action: { label: 'Open review', href: '/review/DKT-432' },
      tickets: 1,
    },
    {
      target: 'DKT-431',
      text: 'Should chats be kept after an epic closes?',
      action: { label: 'Answer', href: '/items/DKT-431' },
      tickets: 1,
    },
    {
      target: 'DKT-434',
      text: 'Accept 1 open point: the length limit for long messages',
      action: { label: 'Review', href: '/items/DKT-434' },
      tickets: 1,
    },
    {
      target: 'DKT-435',
      text: 'Ready for you to try.',
      action: { label: 'Open review', href: '/items/DKT-435' },
      tickets: 1,
    },
  ],
  counts: { later: 1, problems: 2, waiting_epics: 1 },
  entries: {
    later: [
      {
        target: 'DKT-430',
        text: 'Install the chat helper on your PC, for 6 tickets. Docket asks you when it’s time.',
        action: { label: 'Open', href: '/items/DKT-430' },
        tickets: 6,
      },
    ],
    problems: [
      {
        target: 'DKT-436',
        title: 'Two branches change the same files.',
        text: 'The coordinator is checking it.',
      },
      {
        target: 'DKT-437',
        title: 'A ticket has waited longer than usual.',
        text: 'The coordinator is checking it.',
      },
    ],
    waiting_epics: [{ target: 'DKT-470', title: 'Epic header' }],
  },
};

describe('EpicHeadline (DKT-491)', () => {
  it('has one real-word example for every shared state key', () => {
    expect(Object.keys(HEADLINE_EXAMPLES).sort()).toEqual([...EPIC_HEADLINE_STATES].sort());
    for (const key of EPIC_HEADLINE_STATES) {
      expect(HEADLINE_EXAMPLES[key].text).toBeTruthy();
      expect(HEADLINE_EXAMPLES[key].verdict_word).toBeTruthy();
    }
  });
  it('shows the server word and sentence in page, tile and row sizes without choosing another state', () => {
    for (const size of ['page', 'tile', 'row'] as const) {
      const { unmount, container } = render(<EpicHeadline size={size} headline={base} />);
      expect(container.querySelector('[data-epic-headline]')?.getAttribute('data-size')).toBe(size);
      expect(screen.getByText('Needs you')).toBeTruthy();
      expect(screen.getByText('3 things need you.')).toBeTruthy();
      unmount();
    }
    const altered = { ...base, verdict_word: 'Waiting' };
    render(<EpicHeadline size="row" headline={altered} />);
    expect(screen.getByText('Waiting')).toBeTruthy();
  });

  it('keeps one main action, second line and document-link slot in the page strip', () => {
    const headline = {
      ...base,
      action: { label: 'Review the plan', href: '/items/DKT-431', primary: true },
    };
    render(
      <EpicHeadline
        size="page"
        headline={headline}
        documents={<a href="/documents/v1">Prototype</a>}
      />,
    );
    expect(screen.getByText('The first one holds up the most work.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Review the plan' }).getAttribute('href')).toBe(
      '/items/DKT-431',
    );
    expect(screen.getByRole('link', { name: 'Prototype' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Review the plan' })).toHaveLength(1);
  });

  it('uses the server action label for an in-page button and preserves focus while saving', async () => {
    const onAction = vi.fn();
    const headline = {
      ...base,
      action: { label: 'Start planning', href: '/items/DKT-432', primary: true },
    };
    const { rerender } = render(
      <EpicHeadline size="page" headline={headline} onAction={onAction} />,
    );
    const button = screen.getByRole('button', { name: 'Start planning' });
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(onAction).toHaveBeenCalledOnce();
    rerender(<EpicHeadline size="page" headline={headline} onAction={onAction} actionBusy />);
    expect(button).toBe(document.activeElement);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('link', { name: 'Start planning' })).toBeNull();
  });

  it('turns only a selected owner row into an in-page button', async () => {
    const onAnswer = vi.fn();
    render(
      <EpicHeadline
        size="page"
        headline={base}
        rowAction={(row) => (row.target === 'DKT-431' ? onAnswer : undefined)}
      />,
    );
    expect(screen.getByRole('link', { name: 'Open review' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(onAnswer).toHaveBeenCalledOnce();
  });

  it('shows three owner rows first, then Show all for the fourth; later stays in its count', () => {
    render(<EpicHeadline size="page" headline={base} />);
    expect(screen.getAllByTestId('epic-owner-row')).toHaveLength(3);
    expect(screen.queryByText('Ready for you to try.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getAllByTestId('epic-owner-row')).toHaveLength(4);
    expect(screen.getByText('Ready for you to try.')).toBeTruthy();
    expect(screen.queryByText(/Install the chat helper/)).toBeNull();
  });

  it('opens nonzero counts in place by keyboard and click, and hides zero counts', async () => {
    const { rerender } = render(<EpicHeadline size="page" headline={base} />);
    expect(screen.getByRole('button', { name: '1 thing for you later' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '2 problems agents are handling' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 epic waits for this' })).toBeTruthy();
    const later = screen.getByRole('button', { name: '1 thing for you later' });
    later.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByText(/Install the chat helper/)).toBeTruthy();
    fireEvent.click(later);
    expect(screen.queryByText(/Install the chat helper/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '2 problems agents are handling' }));
    expect(screen.getByText(/Two branches change the same files/)).toBeTruthy();
    rerender(
      <EpicHeadline
        size="page"
        headline={{ ...base, counts: { later: 0, problems: 0, waiting_epics: 0 } }}
      />,
    );
    expect(
      screen.queryByRole('button', { name: /thing for you later|problems agents|epic waits/ }),
    ).toBeNull();
  });

  it('shows legacy counts as plain text when the server omits entries', () => {
    const headline: HeadlineData = { ...base, entries: undefined } as HeadlineData;
    render(<EpicHeadline size="page" headline={headline} />);
    expect(screen.getByText('1 thing for you later')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '1 thing for you later' })).toBeNull();
  });

  it('keeps the full tile sentence available to pointer, focus and screen readers', () => {
    const long = "Can't start until you release two finished epics.";
    const { container } = render(<EpicHeadline size="tile" headline={{ ...base, text: long }} />);
    const sentence = screen.getByText(long);
    expect(sentence.getAttribute('title')).toBe(long);
    expect(sentence.getAttribute('tabindex')).toBe('0');
    expect(sentence.textContent).toBe(long);
    expect(container.querySelector('[data-epic-sentence]')).toBe(sentence);
  });

  it('announces a changed sentence once and does not reannounce the same sentence', async () => {
    const { rerender } = render(<EpicHeadline size="page" headline={base} />);
    const live = screen.getByRole('status');
    expect(live.textContent).toBe('');
    const changes: string[] = [];
    const observer = new MutationObserver(() => changes.push(live.textContent ?? ''));
    observer.observe(live, { childList: true, characterData: true, subtree: true });
    await act(async () =>
      rerender(<EpicHeadline size="page" headline={{ ...base, text: 'Ready for you to try.' }} />),
    );
    expect(live.textContent).toBe('Ready for you to try.');
    expect(changes).toEqual(['Ready for you to try.']);
    await act(async () =>
      rerender(<EpicHeadline size="page" headline={{ ...base, text: 'Ready for you to try.' }} />),
    );
    expect(changes).toEqual(['Ready for you to try.']);
    observer.disconnect();
  });

  it('marks the strip by verdict, keeps documents in the copy, and stresses only the first owner action', () => {
    const { container } = render(
      <EpicHeadline
        size="page"
        headline={{ ...base, action: { label: 'Review', href: '/items/DKT-431', primary: true } }}
        documents={<a href="/documents/v1">Prototype</a>}
      />,
    );
    expect(container.querySelector('.epic-headline-strip')?.getAttribute('data-verdict')).toBe(
      'needs_you',
    );
    expect(container.querySelector('.epic-headline-copy a')?.textContent).toBe('Prototype');
    expect(container.querySelector('.epic-headline-actions a')?.textContent).toBe('Review');
    const ownerActions = [...container.querySelectorAll('.epic-headline-owner-list li .btn')];
    expect(ownerActions[0]!.classList.contains('primary')).toBe(true);
    expect(ownerActions[1]!.classList.contains('primary')).toBe(false);
  });

  it('shows a canceled state as neutral with the dashed circle at every size', () => {
    const canceled: EpicHeadlineWithEntries = {
      ...base,
      state: 'canceled',
      verdict: 'done',
      verdict_word: 'Closed',
      text: 'The pier move was canceled.',
    };
    for (const size of ['page', 'tile', 'row'] as const) {
      const { container, unmount } = render(<EpicHeadline size={size} headline={canceled} />);
      expect(container.querySelector('.epic-headline-verdict-neutral')).toBeTruthy();
      expect(container.querySelector('.epic-headline-verdict-ok')).toBeNull();
      expect(
        container.querySelector('.epic-headline-verdict svg circle[stroke-dasharray]'),
      ).toBeTruthy();
      if (size === 'page')
        expect(container.querySelector('.epic-headline-strip')?.getAttribute('data-verdict')).toBe(
          'canceled',
        );
      unmount();
    }
  });

  it('opens a full-width count with plain entries, a linked target, and a bold problem title', () => {
    const { container } = render(<EpicHeadline size="page" headline={base} epicId="DKT-470" />);
    fireEvent.click(screen.getByRole('button', { name: '2 problems agents are handling' }));
    const openCount = container.querySelector('.epic-headline-count[data-open="true"]');
    expect(openCount).toBeTruthy();
    expect(openCount?.querySelector('a')?.textContent).toBe('DKT-436');
    expect(openCount?.querySelector('a')?.getAttribute('href')).toBe('/items/DKT-436');
    expect(openCount?.querySelector('strong')?.textContent).toBe(
      'Two branches change the same files.',
    );
    expect(openCount?.querySelector('li')?.textContent).toContain(
      'The coordinator is checking it.',
    );
    expect(openCount?.querySelectorAll('li a')).toHaveLength(2);
  });

  it('uses bare verdicts and supports stacked and inline rows', () => {
    const tile = render(<EpicHeadline size="tile" headline={base} />);
    expect(tile.container.querySelector('.chip')).toBeNull();
    expect(tile.container.querySelector('.epic-headline-verdict')).toBeTruthy();
    tile.unmount();
    const row = render(<EpicHeadline size="row" headline={base} />);
    expect(row.container.querySelector('.chip')).toBeNull();
    expect(row.container.querySelector('.epic-headline-row-inline')).toBeNull();
    row.unmount();
    const inline = render(<EpicHeadline size="row" layout="inline" headline={base} />);
    expect(inline.container.querySelector('.epic-headline-row-inline')).toBeTruthy();
  });

  it('omits the current epic ID and leading space from an opened count entry', () => {
    const { container } = render(<EpicHeadline size="page" headline={base} epicId="DKT-430" />);
    fireEvent.click(screen.getByRole('button', { name: '1 thing for you later' }));
    expect(container.querySelector('.epic-headline-count-panel li')?.textContent).toBe(
      'Install the chat helper on your PC, for 6 tickets. Docket asks you when it’s time.',
    );
  });

  it('keeps distinct owner rows and problem entries when they share a target', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const duplicateRows = [base.owner_rows[0]!, base.owner_rows[0]!];
      const headline: EpicHeadlineWithEntries = {
        ...base,
        owner_rows: duplicateRows,
        entries: {
          ...base.entries!,
          problems: [
            { target: 'DKT-436', title: 'First problem.', text: 'The coordinator is checking it.' },
            { target: 'DKT-436', title: 'Second problem.', text: 'Agents are handling it.' },
          ],
        },
      };
      render(<EpicHeadline size="page" headline={headline} />);
      expect(screen.getAllByTestId('epic-owner-row')).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: '2 problems agents are handling' }));
      expect(screen.getByText('First problem.')).toBeTruthy();
      expect(screen.getByText('Second problem.')).toBeTruthy();
      expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    } finally {
      errors.mockRestore();
    }
  });
});
