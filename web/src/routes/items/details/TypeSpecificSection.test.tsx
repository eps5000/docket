// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ItemDetailResponse } from '@docket/shared';
import { TypeSpecificSection } from './TypeSpecificSection';

type Item = ItemDetailResponse['item'];

afterEach(cleanup);

function item(type: Item['type'], fields: Partial<Item> = {}): Item {
  return {
    id: 'TST-1',
    type,
    status: 'progress',
    documents: [],
    checklist: { work: [], checks: [], human_review: [] },
    recent_events: [],
    open_question: null,
    ...fields,
  } as Item;
}

const document = (name: string) => ({
  document_id: `doc-${name}`,
  name,
  kind: 'planning' as const,
  latest: {
    document_version_id: `dv-${name}`,
    version_no: 2,
    mime: 'text/markdown',
    size: 10,
    sha256: 'a'.repeat(64),
    created_at: '2026-11-30T10:00:00.000Z',
    created_by: 'agent',
  },
});

describe('type-specific detail projections', () => {
  it('shows only explicit Exploration findings and its recorded closing recommendation', () => {
    render(
      <TypeSpecificSection
        item={item('Exploration', {
          documents: [document('findings-and-recommendation.md')],
          recent_events: [
            {
              cursor: '4',
              at: '2026-11-30T10:00:00.000Z',
              actor: 'agent',
              item_id: 'TST-1',
              type: 'item.status_changed',
              summary: 'agent moved TST-1 from progress to done: Recommend the narrow option.',
            },
          ],
        })}
      />,
    );
    expect(screen.getByText('findings-and-recommendation.md')).toBeTruthy();
    expect(screen.getByText('Recommend the narrow option.')).toBeTruthy();
  });

  it('does not invent Exploration findings when no source exists', () => {
    render(<TypeSpecificSection item={item('Exploration')} />);
    expect(screen.getByText(/No findings document or closing record/)).toBeTruthy();
  });

  it('shows Design documents, owner requests, and the latest question answer', () => {
    render(
      <TypeSpecificSection
        item={item('Design', {
          documents: [document('design.md')],
          checklist: {
            work: [],
            checks: [],
            human_review: [{ id: 'hr-1', text: 'Approve the design' }],
          } as unknown as Item['checklist'],
          open_question: {
            id: 'q-1',
            text: 'Which layout?',
            asked_at: '2026-11-30T10:00:00.000Z',
            answer: 'Compact',
            answered_at: '2026-11-30T10:01:00.000Z',
          },
        })}
      />,
    );
    expect(screen.getByText('design.md')).toBeTruthy();
    expect(screen.getByText('Approve the design')).toBeTruthy();
    expect(screen.getByText('Which layout?')).toBeTruthy();
    expect(screen.getByText('Compact')).toBeTruthy();
  });

  it('shows truthful empty states for Design', () => {
    render(<TypeSpecificSection item={item('Design')} />);
    expect(screen.getByText('No design documents recorded.')).toBeTruthy();
    expect(screen.getByText('No owner decision requested.')).toBeTruthy();
    expect(screen.getByText('No question recorded.')).toBeTruthy();
  });

  it('shows Release journey checks and their coverage result without inferring success', () => {
    render(
      <TypeSpecificSection
        item={item('Release', {
          checklist: {
            work: [{ id: 'w', text: 'Smoke checkout journey', state: 'done' }],
            human_review: [],
            checks: [
              {
                id: 'a',
                text: 'Integrated signup journey',
                state: 'pass',
                evidence: 'CI run 1',
                provenance: 'ci',
              },
              {
                id: 'b',
                text: 'FR coverage',
                state: 'fail',
                evidence: '2 gaps',
                provenance: 'agent',
              },
            ],
          } as unknown as Item['checklist'],
        })}
      />,
    );
    expect(screen.getByText('Integrated signup journey')).toBeTruthy();
    expect(screen.getByText('Smoke checkout journey')).toBeTruthy();
    expect(screen.getByText('FR coverage')).toBeTruthy();
    const coverage = globalThis.document.querySelector('[data-release-detail-check="b"]');
    expect(coverage?.textContent).toContain('Failed');
    expect(coverage?.querySelector('[data-check-evidence]')?.textContent).toBe('2 gaps');
  });

  it('shows missing Release evidence explicitly', () => {
    render(<TypeSpecificSection item={item('Release')} />);
    expect(screen.getByText('No integrated journey check recorded.')).toBeTruthy();
    expect(screen.getByText('No coverage result recorded.')).toBeTruthy();
  });

  it('does not add a type section to Epic or Implementation details', () => {
    const epic = render(<TypeSpecificSection item={item('Epic')} />);
    expect(epic.container.innerHTML).toBe('');
    epic.rerender(<TypeSpecificSection item={item('Implementation')} />);
    expect(epic.container.innerHTML).toBe('');
  });
});
