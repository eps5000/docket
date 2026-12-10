// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { DatesSection } from './DatesSection';

type Item = ItemDetailResponse['item'];

afterEach(cleanup);

function renderWith(fields: Partial<Item>) {
  const data = {
    item: { id: 'TST-1', planned_start: null, planned_end: null, effort: null, ...fields },
  } as unknown as ItemDetailResponse;
  render(
    <MemoryRouter>
      <DatesSection data={data} />
    </MemoryRouter>,
  );
}

describe('Dates and effort estimate line (DKT-365)', () => {
  it('shows no estimate row when none is set', () => {
    renderWith({});
    expect(screen.queryByText('Estimate')).toBeNull();
  });

  it('shows the estimate in one line with who set it', () => {
    renderWith({
      estimate: {
        build: 0.75,
        review: 0.5,
        land: 0.25,
        set_by: 'dkt-359-planner',
        set_at: '2026-12-10T04:00:00.000Z',
        baseline: null,
      },
    });
    expect(screen.getByText('Estimate')).toBeTruthy();
    expect(screen.getByText('build 0.75 h · review 0.5 h · land 0.25 h')).toBeTruthy();
    expect(screen.getByText(/^set by dkt-359-planner, /)).toBeTruthy();
  });

  it('keeps the baseline and shows the re-estimate beside it', () => {
    renderWith({
      estimate: {
        build: 0.75,
        review: 1,
        land: 0.25,
        set_by: 'dkt-359-producer',
        set_at: '2026-12-11T04:00:00.000Z',
        baseline: { build: 0.75, review: 0.5, land: 0.25 },
      },
    });
    expect(screen.getByText('build 0.75 h · review 0.5 h · land 0.25 h')).toBeTruthy();
    expect(screen.getByText(/^re-estimated by dkt-359-producer, .*: review 1 h$/)).toBeTruthy();
  });
});
