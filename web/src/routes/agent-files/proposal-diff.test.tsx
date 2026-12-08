// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DiffView } from './DiffView';

describe('DKT-227 long Workflow proposal', () => {
  it('renders changed Markdown as separate readable lines with real newlines', () => {
    const unchanged = Array.from({ length: 90 }, (_, n) => `Rule ${n}`).join('\n');
    const before = `${unchanged}\n## Dispatch\nReview the owner request.\n`;
    const after = `${unchanged}\n## Dispatch\nReview the owner request.\n### Handoff\nSend the exact result.\n`;
    render(<DiffView from={before} to={after} label="Workflow notes: the proposed change" />);
    const diff = screen.getByRole('region', { name: 'Workflow notes: the proposed change' });
    expect(
      within(diff).getByText('### Handoff').closest('[data-op]')?.getAttribute('data-op'),
    ).toBe('add');
    expect(
      within(diff)
        .getByText('Send the exact result.')
        .closest('[data-op]')
        ?.getAttribute('data-op'),
    ).toBe('add');
    expect(diff.querySelectorAll('[data-op="add"]')).toHaveLength(2);
    expect(diff.textContent).not.toContain('\\n');
    expect(diff.querySelectorAll('.fold').length).toBeGreaterThan(0);
  });
});
