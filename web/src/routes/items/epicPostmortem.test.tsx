// @vitest-environment jsdom
/**
 * DKT-89 (DKT-60 FR-405; UI_SPEC §6.3 Postmortem): the epic page's postmortem
 * section, not written yet and written, with each lesson's proposal state, the
 * recurring mark and the planning-miss answers. Synthetic data only.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { EpicPostmortem as Postmortem, ItemDetailResponse } from '@docket/shared';
import { EpicPostmortem } from './EpicPostmortem';

afterEach(cleanup);

const page = (pm: Postmortem | null | undefined, release = 'progress') =>
  ({
    item: { id: 'TST-1', project: 'TST', type: 'Epic' },
    release: { id: 'TST-2', title: 'Release', status: release, left: [], open_bugs: [] },
    ...(pm !== undefined ? { epic_postmortem: pm } : {}),
  }) as unknown as ItemDetailResponse;

const show = (data: ItemDetailResponse) =>
  render(
    <MemoryRouter>
      <EpicPostmortem data={data} />
    </MemoryRouter>,
  );

const written: Postmortem = {
  epic: 'TST-1',
  midflight: { planning_miss: 2, known_gap: 1 },
  coverage_gaps: 1,
  signals: { partial_exits: 2, 'refusals.lead_held': 1 },
  lessons: [
    {
      id: 'lsn_1',
      text: 'Synthetic: the plan missed the units seam.',
      cause_step: 'plan',
      tags: ['seams'],
      evidence: ['TST-5', 'TST-0'],
      route: 'note',
      proposal_id: null,
      proposal_state: null,
      proposal_target: null,
      recurring: true,
      recurring_in: ['TST-0'],
    },
    {
      id: 'lsn_2',
      text: 'Synthetic: readiness passed a ticket with no error state.',
      cause_step: 'readiness_check',
      tags: [],
      evidence: [],
      route: 'project',
      proposal_id: 'afp_1',
      proposal_state: 'pending',
      proposal_target: 'workflow',
      recurring: false,
    },
  ],
  answers: [],
  planning_misses: [
    { item: 'TST-5', note: 'The plan missed the units seam.' },
    { item: 'TST-6', note: 'A findable fact was missed.' },
  ],
  unanswered: ['TST-6'],
  set_by: 'claude · tst-producer',
  set_at: '2026-11-30T08:00:00.000Z',
};

describe('the epic postmortem section (FR-405)', () => {
  it('is hidden before the epic starts, and says the Release waits while not written', () => {
    show(page(undefined));
    expect(screen.queryByText('Postmortem')).toBeNull();
    cleanup();
    show(page(null));
    expect(screen.getByText('· Not written yet · holding the Release')).toBeTruthy();
    expect(
      screen.getByText(
        'The producer writes this during the Release run. The Release waits for it.',
      ),
    ).toBeTruthy();
  });

  it('shows the counts, each lesson with its proposal state and the recurring mark, and the answers', () => {
    const { container } = show(page(written));
    expect(
      screen.getByText('· 2 lessons · 1 planning miss answered · 1 not answered'),
    ).toBeTruthy();
    expect(container.querySelector('[data-pm-midflight]')!.textContent).toBe(
      'Mid-flight: 2 planning miss · 1 known gap',
    );
    expect(container.querySelector('[data-pm-signals]')!.textContent).toBe(
      'Signals: 1 coverage-gap bug · partial exits 2 · refused claims (lead held) 1',
    );
    const [note, project] = container.querySelectorAll('li[data-lesson]');
    expect(within(note as HTMLElement).getByText('Kept as a note')).toBeTruthy();
    expect(note!.querySelector('[data-pm-recurring]')!.textContent).toBe(
      ' · Recurring · also in TST-0',
    );
    expect(
      within(note!.querySelector('[data-pm-recurring]') as HTMLElement).getByRole('link', {
        name: 'TST-0',
      }),
    ).toBeTruthy();
    expect(project!.textContent).toContain('Proposed to TST: Workflow notes');
    const state = within(project as HTMLElement).getByRole('link', { name: 'Pending' });
    expect(state.getAttribute('href')).toBe('/agent-files?project=TST&file=workflow');
    expect(project!.getAttribute('data-recurring')).toBeNull();

    const answers = container.querySelectorAll('li[data-pm-answer]');
    expect(answers[0]!.textContent).toContain('Covered by lesson 1');
    expect(answers[1]!.getAttribute('data-pm-answer')).toBe('none');
    expect(answers[1]!.textContent).toContain('Not answered yet');
  });

  it('says Nothing to report for an empty postmortem', () => {
    show(
      page({
        ...written,
        midflight: {},
        signals: {},
        coverage_gaps: 0,
        lessons: [],
        planning_misses: [],
        unanswered: [],
      }),
    );
    expect(screen.getByText('· Nothing to report')).toBeTruthy();
    expect(screen.getByText('No lessons.')).toBeTruthy();
  });
});
