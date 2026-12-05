import { describe, expect, it } from 'vitest';
import {
  itemActivityPageQuery,
  itemActivityPageResponse,
  itemDetailResponse,
} from '../src/api/read.js';
import { workflowSchema, workflowVersionSchema } from '../src/api/agent-setup.js';
import { getDigestOutput } from '../src/mcp/digest.js';
import { addNoteInput, askOwnerOutput } from '../src/mcp/review.js';

describe('DKT-119 additive follow-up contracts', () => {
  it('keeps existing records available for type-aware details', () => {
    const item = itemDetailResponse.shape.item.shape;
    expect(item.documents).toBeDefined();
    expect(item.decisions).toBeDefined();
    expect(item.open_question).toBeDefined();
    expect(item.checklist.shape.checks).toBeDefined();
    expect(item.checklist.shape.human_review).toBeDefined();
  });

  it('accepts a producer-directed note and rejects unknown recipients', () => {
    expect(
      addNoteInput.safeParse({ id: 'DKT-1', text: 'Review this', to: 'producer' }).success,
    ).toBe(true);
    expect(addNoteInput.safeParse({ id: 'DKT-1', text: 'Review this', to: 'owner' }).success).toBe(
      false,
    );
  });

  it('describes a bounded settled-source response without a stored question', () => {
    const settled = {
      matches: [
        {
          kind: 'decision',
          id: 'dec_1',
          title: 'Existing choice',
          excerpt: 'Use the approved path.',
        },
      ],
      next: 'Narrow the question if this does not settle it.',
    };
    expect(askOwnerOutput.safeParse({ settled }).success).toBe(true);
    expect(askOwnerOutput.safeParse({ question_id: 'q_1' }).success).toBe(true);
    expect(
      askOwnerOutput.safeParse({
        settled: { ...settled, matches: Array(4).fill(settled.matches[0]) },
      }).success,
    ).toBe(false);
  });

  it('keeps the first item activity page and defines a stable older-page cursor', () => {
    expect(itemDetailResponse.shape.activity).toBeDefined();
    expect(itemActivityPageQuery.safeParse({ cursor: '40129', limit: 100 }).success).toBe(true);
    expect(itemActivityPageQuery.safeParse({ limit: 201 }).success).toBe(false);
    expect(itemActivityPageResponse.safeParse({ activity: [], next_cursor: null }).success).toBe(
      true,
    );
  });

  it('omits the retired unstarted epic flag', () => {
    expect(itemDetailResponse.shape).not.toHaveProperty('unstarted_active_epic');
  });

  it('distinguishes current default from each workflow version basis', () => {
    expect(
      workflowSchema.shape.current_default_version.safeParse('Docket default 1.1').success,
    ).toBe(true);
    expect(
      workflowVersionSchema.shape.based_on_version.safeParse('Docket default 1.0').success,
    ).toBe(true);
    expect(
      workflowVersionSchema.shape.default_version.safeParse('Docket default 1.0').success,
    ).toBe(true);
  });

  it('caps the producer-note digest section', () => {
    const row = {
      item_id: 'DKT-1',
      title: 'Ticket',
      text: 'Review this',
      at: '2026-11-30T00:00:00Z',
    };
    expect(getDigestOutput.shape.producer_notes.safeParse({ total: 1, rows: [row] }).success).toBe(
      true,
    );
    expect(
      getDigestOutput.shape.producer_notes.safeParse({
        total: 5,
        rows: Array(5).fill(row),
      }).success,
    ).toBe(false);
  });
});
