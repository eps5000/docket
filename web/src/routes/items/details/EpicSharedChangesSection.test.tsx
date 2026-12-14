// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { EpicSharedChangesSection } from './EpicSharedChangesSection';

afterEach(cleanup);

describe('epic ticket shared-changes rollup', () => {
  it('shows parts with their tickets and the undeclared count and links', () => {
    const data = {
      epic_shared_changes: {
        parts: [
          { part: 'model:Recipe', tickets: ['RCP-2', 'RCP-3'] },
          { part: 'file:web/src/Editor.tsx', tickets: ['RCP-3'] },
        ],
        undeclared: { count: 1, tickets: ['RCP-4'] },
      },
    } as ItemDetailResponse;
    const { container } = render(
      <MemoryRouter>
        <EpicSharedChangesSection data={data} />
      </MemoryRouter>,
    );
    const section = container.querySelector('[data-section="epic-shared-changes"]')!;
    expect(
      within(section as HTMLElement).getByRole('heading', { name: 'Shared changes' }),
    ).toBeTruthy();
    expect(section.textContent).toContain('model:Recipe · RCP-2, RCP-3');
    expect(
      screen.getByRole('link', { name: 'RCP-2' }).closest('li')?.classList.contains('md'),
    ).toBe(true);
    expect(section.textContent).toContain('Undeclared tickets: 1 · RCP-4');
    expect(screen.getByRole('link', { name: 'RCP-4' }).getAttribute('href')).toBe('/items/RCP-4');
  });
});
