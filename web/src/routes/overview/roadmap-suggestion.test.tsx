// @vitest-environment jsdom
/**
 * DKT-301 (UI_SPEC §6.1; FR-005): Overview's advisory "Next to start" row.
 * It links the suggested epic with its global rank and reason, says an
 * explicit none, renders nothing for an older server, and never looks like an
 * owner action: no badge, no count, no danger or action styling, no button.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { NeedsYouResponse } from '@docket/shared';
import { NextToStart } from './Overview';

afterEach(cleanup);

function show(suggestion: NeedsYouResponse['next_to_start']) {
  const router = createMemoryRouter(
    [{ path: '*', element: <NextToStart suggestion={suggestion} /> }],
    { initialEntries: ['/'] },
  );
  return render(<RouterProvider router={router} />);
}

describe('Next to start on Overview', () => {
  it('links the suggested epic, with its global rank and reason', () => {
    show({ id: 'GF-3', rank: 6, reason: 'needs a producer' });
    const row = document.querySelector('[data-next-to-start]') as HTMLElement;
    expect(row.getAttribute('data-next-to-start')).toBe('GF-3');
    expect(row.textContent).toBe('Next to startGF-3 · rank 6 · needs a producer');
    expect(screen.getByRole('link', { name: 'GF-3' }).getAttribute('href')).toBe('/items/GF-3');
  });

  it('says an explicit none in words', () => {
    show(null);
    const row = document.querySelector('[data-next-to-start]') as HTMLElement;
    expect(row.getAttribute('data-next-to-start')).toBe('none');
    expect(screen.getByText('No committed epic needs a producer.')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('renders nothing when an older server sends no field', () => {
    const { container } = show(undefined);
    expect(container.innerHTML).toBe('');
  });

  it('is advisory: no badge, count, button, alert or action styling', () => {
    show({ id: 'DKT-3', rank: 5, reason: 'needs a producer' });
    const row = document.querySelector('[data-next-to-start]') as HTMLElement;
    expect(row.className).toBe('ov-next-start');
    expect(row.querySelector('.badge, .danger, .red, [data-owner-actions]')).toBeNull();
    expect(row.hasAttribute('data-needs-you-count')).toBe(false);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
