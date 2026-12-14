import { describe, expect, it } from 'vitest';
import {
  EMPTY_DRAFT,
  agentOf,
  decidedMessage,
  missingNote,
  outcomeCallout,
  submitLabel,
  tally,
  verdictsOf,
  type Drafts,
} from './decision';

const items = [{ hr_item_id: 'hr_a' }, { hr_item_id: 'hr_b' }];
const data = {
  item: { id: 'RCP-12' } as never,
  unblocks: ['RCP-22', 'RCP-23'],
  packet: { display_id: 'pkt-9c0e', round: 2 },
};
const d = (kinds: (string | undefined)[], extra: Partial<typeof EMPTY_DRAFT> = {}): Drafts =>
  Object.fromEntries(
    kinds.map((k, i) => [
      items[i]!.hr_item_id,
      {
        ...EMPTY_DRAFT,
        ...extra,
        ...(k ? { kind: k as 'approve' } : {}),
        ...(k === 'defer' ? { moveReason: 'Dedicated later pass' } : {}),
      },
    ]),
  );

describe('the primary button names the outcome (UI_SPEC §6.4)', () => {
  it('names built-in Release acceptance as completion separate from Update', () => {
    const complete = tally(items, d(['approve', 'approve']));
    expect(submitLabel(complete, 'codex', true, true)).toBe('Accept review');
    expect(
      outcomeCallout(complete, {
        ...data,
        release_engine: true,
        packet: { ...data.packet, built_from_commit: 'abc1234' },
      }),
    ).toContain('The Update is separate');
  });
  it('does not promise to close a code packet before its merge', () => {
    expect(submitLabel(tally(items, d(['approve', 'approve'])), 'codex', true)).toBe(
      'Approve review',
    );
    expect(
      outcomeCallout(tally(items, d(['approve', 'approve'])), {
        ...data,
        packet: { ...data.packet, built_from_commit: 'abc1234' },
      }),
    ).toContain('stays open until its merge is recorded');
  });
  it.each([
    [[undefined, undefined], 'Decide every item first'],
    [['approve', undefined], 'Decide every item first'],
    [['approve', 'approve'], 'Approve and close ticket'],
    [['approve', 'defer'], 'Close ticket (1 moved)'],
    [['defer', 'defer'], 'Close ticket (2 moved)'],
    [['approve', 'changes'], 'Send back to codex'],
    [['defer', 'changes'], 'Send back to codex'],
  ])('%j → %s', (kinds, label) => {
    expect(submitLabel(tally(items, d(kinds)), 'codex')).toBe(label);
  });

  it('counts decided items', () => {
    expect(tally(items, d(['approve', undefined]))).toMatchObject({
      decided: 1,
      total: 2,
      complete: false,
    });
  });
});

describe('the callout says exactly what will happen', () => {
  it('describes both built-in Release finding paths', () => {
    expect(
      outcomeCallout(tally(items, d(['changes', 'approve'])), {
        ...data,
        release_engine: true,
      }),
    ).toContain('Bug fixes keep Review open; new scope returns RCP-12 to In progress');
  });
  it('approve all names the packet and what it unblocks', () => {
    expect(outcomeCallout(tally(items, d(['approve', 'approve'])), data)).toBe(
      'Approving records your decision on pkt-9c0e and closes RCP-12, which unblocks RCP-22, RCP-23.',
    );
  });
  it('changes: back to In progress, and the next round', () => {
    expect(outcomeCallout(tally(items, d(['changes', 'defer'])), data)).toBe(
      'Each finding becomes a checklist item or a bug. RCP-12 goes back to In progress and you’ll get a round 3 packet. Moved items stay in their named later work.',
    );
  });
  it('moved: closes, never as approved', () => {
    expect(outcomeCallout(tally(items, d(['approve', 'defer'])), data)).toContain(
      '1 item is recorded as not verified here and moved to later work',
    );
  });
  it('nothing until every item is decided', () => {
    expect(outcomeCallout(tally(items, d(['approve', undefined])), data)).toBeNull();
  });
});

describe('verdicts sent to the API', () => {
  it('changes needs a note; the first one missing is found', () => {
    expect(missingNote(items, d(['approve', 'changes']))).toBe('hr_b');
    expect(missingNote(items, d(['approve', 'changes'], { note: 'Too small' }))).toBeNull();
  });
  it('shapes each verdict for its kind', () => {
    const drafts: Drafts = {
      hr_a: { ...EMPTY_DRAFT, kind: 'changes', note: ' Too small ', into: 'bug' },
      hr_b: {
        ...EMPTY_DRAFT,
        kind: 'defer',
        moveReason: 'Dedicated pass',
        destinationMode: 'create',
      },
    };
    expect(verdictsOf(items, drafts)).toEqual([
      { hr_item_id: 'hr_a', kind: 'changes', note: 'Too small', into: 'bug' },
      {
        hr_item_id: 'hr_b',
        kind: 'defer',
        move: { reason: 'Dedicated pass', destination: { create_ticket: true } },
      },
    ]);
    expect(verdictsOf(items, d(['approve', 'approve']))).toEqual([
      { hr_item_id: 'hr_a', kind: 'approve' },
      { hr_item_id: 'hr_b', kind: 'approve' },
    ]);
  });
  it('approve with a note sends the note and where to keep it (owner decision 35)', () => {
    const drafts: Drafts = {
      hr_a: {
        ...EMPTY_DRAFT,
        kind: 'approve',
        note: ' Fixtures go in tests/fixtures/ ',
        keep: 'epic',
      },
      // A blank note sends neither the note nor keep.
      hr_b: { ...EMPTY_DRAFT, kind: 'approve', note: '   ', keep: 'project' },
    };
    expect(verdictsOf(items, drafts)).toEqual([
      { hr_item_id: 'hr_a', kind: 'approve', note: 'Fixtures go in tests/fixtures/', keep: 'epic' },
      { hr_item_id: 'hr_b', kind: 'approve' },
    ]);
    expect(EMPTY_DRAFT.keep).toBe('item');
  });
});

describe('toasts and names', () => {
  it('the agent is the client part of created_by', () => {
    expect(agentOf('codex · orca-w3')).toBe('codex');
    expect(agentOf('claude')).toBe('claude');
  });
  it('a close names what it unblocked; a send-back names the new bug', () => {
    expect(
      decidedMessage(
        { outcome: 'done', unblocked: ['RCP-22'], created: [] },
        'RCP-12',
        tally(items, d(['approve', 'defer'])),
        'codex',
      ),
    ).toBe('RCP-12 closed with 1 moved to later work. RCP-22 unblocked.');
    expect(
      decidedMessage(
        { outcome: 'progress', unblocked: [], created: [{ id: 'RCP-30', kind: 'bug' }] },
        'RCP-12',
        tally(items, d(['changes', 'approve'])),
        'codex',
      ),
    ).toBe('Sent RCP-12 back to codex; created RCP-30.');
    expect(
      decidedMessage(
        { outcome: 'progress', unblocked: [], created: [{ id: 'RCP-31', kind: 'implementation' }] },
        'RCP-12',
        tally(items, d(['changes', 'approve'])),
        'codex',
      ),
    ).toBe('Sent RCP-12 back to codex; created RCP-31.');
  });
});
