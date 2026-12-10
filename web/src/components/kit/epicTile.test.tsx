// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpicCard as EpicCardData } from '@docket/shared';
import { EpicCard, fitEpicSignals } from './Cards';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const epic = (over: Partial<EpicCardData> = {}) =>
  ({
    id: 'STR-3',
    title: 'A long-running epic',
    type: 'Epic',
    status: 'progress',
    children: {
      total: 13,
      done: 9,
      by_status: { done: 9, progress: 4 },
      for_you: 2,
      blocked: 3,
      queued: 4,
    },
    ...over,
  }) as EpicCardData;

describe('compact epic tile (DKT-377)', () => {
  it('has three fixed lines and all attention signals in design order', () => {
    const { container } = render(
      <MemoryRouter>
        <EpicCard
          epic={epic({
            child_activity: {
              kind: 'live',
              live: true,
              line1: { text: 'Live' },
              line2: [{ text: 'Child progress' }],
              details: [],
            },
            waits_on: [{ epic: 'STR-9', title: 'Other epic', tickets: 2 }],
            readiness: {
              state: 'not_ready',
              unshaped: [{ id: 'STR-10', title: 'Shape me', status: 'planning' }],
            } as never,
            midflight: { untriaged: 2, added: [] } as never,
            release: { id: 'STR-20', open_bugs: 2, left: 2 } as never,
            workflow_state: {
              pending_steps: [
                { kind: 'production_smoke', label: 'Production smoke', satisfied_by: 'Run smoke' },
              ],
            } as never,
            github: {
              item_id: 'STR-9',
              repo: 'eps5000/docket',
              number: 99,
              state: 'open',
              checks_status: 'failed',
              workflow_runs: [],
              stale: false,
            },
          })}
        />
      </MemoryRouter>,
    );
    const card = container.querySelector('a.epiccard')!;
    expect(card.querySelectorAll('[data-epic-line]')).toHaveLength(3);
    expect(card.querySelector('[data-epic-line="progress"]')?.textContent).toContain('STR-3');
    expect(card.querySelector('[data-epic-line="progress"]')?.textContent).toContain(
      '9/13 · In progress',
    );
    expect(screen.getByRole('img', { name: '9 of 13 done' })).toBeTruthy();
    expect(
      [...card.querySelectorAll('[data-epic-signal]')].map((node) => node.textContent),
    ).toEqual([
      '2 for you',
      'Live',
      'Blocked 3',
      'Release waits on 2 bugs',
      'Waiting for: Production smoke',
      '2 untriaged',
      'Not ready: 1 unshaped',
      'Waits on 1 epic',
      'PR checks failed',
      'Queued 4',
    ]);
    expect(card.getAttribute('title')).toContain('Production smoke');
    const describedBy = card.getAttribute('aria-describedby')!;
    expect(container.querySelector(`[id="${describedBy}"]`)?.textContent).toContain(
      'Waiting for: Production smoke (Run smoke)',
    );
    expect(card.textContent).not.toContain('Child progress');
    expect(container.textContent).not.toContain('PR run');
    expect(container.textContent).not.toContain('Details');
  });

  it('drops complete trailing signals and counts the hidden signals', () => {
    expect(fitEpicSignals([60, 80, 90, 55], 210, 25, 8)).toEqual({ visible: 2, hidden: 2 });
    expect(fitEpicSignals([60, 80], 210, 25, 8)).toEqual({ visible: 2, hidden: 0 });
  });

  it('shows +N in the third line when whole signals do not fit', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.getAttribute('data-epic-line') === 'attention' ? 165 : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const width = this.hasAttribute('data-epic-signal')
        ? 80
        : this.classList.contains('epiccard-plus-measure')
          ? 24
          : 0;
      return { width } as DOMRect;
    });
    const { container } = render(
      <MemoryRouter>
        <EpicCard epic={epic()} />
      </MemoryRouter>,
    );
    const line = container.querySelector('[data-epic-line="attention"]')!;
    expect(line.querySelector('.epiccard-plus')?.textContent).toBe('+2');
    expect(line.querySelectorAll('[data-fit-hidden="true"]')).toHaveLength(2);
  });

  it('leads with a matched filter count without repeating the matching signal', () => {
    const { container } = render(
      <MemoryRouter>
        <EpicCard epic={epic()} matched={{ count: 3, word: 'blocked' }} />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-epic-line="attention"]')?.textContent).toContain(
      '3 blocked',
    );
    expect(container.querySelectorAll('[data-epic-signal="blocked"]')).toHaveLength(0);
  });

  it('shows On hold for a held epic without repeating its activity lines', () => {
    const { container } = render(
      <MemoryRouter>
        <EpicCard
          epic={epic({
            activity: {
              kind: 'on_hold',
              live: false,
              line1: { text: 'On hold · coordinator' },
              line2: [{ text: 'Waiting for capacity' }],
              details: [],
            },
          })}
        />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-epic-signal="on-hold"]')?.textContent).toBe('On hold');
    expect(container.querySelector('a.epiccard')?.textContent).not.toContain('coordinator');
    expect(container.querySelector('a.epiccard')?.getAttribute('title')).toContain('coordinator');
  });
});
