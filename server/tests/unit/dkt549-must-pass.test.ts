import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { pendingReviewMoves } from '../../src/domain/human-review.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { declare, hrOf, newTicket, owner, submit, undo } from '../us3-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ env: { DOCKET_ENGINE_WRITES: '' } });
});
afterEach(() => d.cleanup());

function marked() {
  const ticket = newTicket(d);
  const [h] = d.write(ticket.agent, (w, s) =>
    s.humanReview.declare(w, {
      id: ticket.id,
      items: [{ text: 'Owner must try the review journey.', must_pass_reason: 'Release safety' }],
    } as In<'declare_human_review'>),
  );
  return { ticket, h: h! };
}

describe('DKT-549 Must pass before release', () => {
  it('keeps existing ordinary review items unmarked after the migration', () => {
    const ticket = newTicket(d);
    const [h] = declare(d, ticket, ['Try the ordinary path.']);
    expect(hrOf(d, ticket.id)[0]).toMatchObject({
      id: h!.id,
      must_pass_before_release: 0,
      must_pass_reason: null,
    });
  });

  it('keeps an agent-marked item and its reason from declaration, before Ready', () => {
    const { ticket, h } = marked();
    expect(h).toMatchObject({ must_pass_before_release: true, must_pass_reason: 'Release safety' });
    const read = hrOf(d, ticket.id)[0]!;
    expect(read).toMatchObject({ must_pass_before_release: 1, must_pass_reason: 'Release safety' });
    for (const change of [
      { remove: true },
      { text: 'Easier journey.' },
      { move_to_check: { check: 'Agent smoke', reason: 'Automate it' } },
      { must_pass_before_release: false },
    ]) {
      const refusal = d.fails(
        ticket.agent,
        (w, s) =>
          s.humanReview.update(w, {
            id: ticket.id,
            hr_item_id: h.id,
            expected_version: h.version,
            ...change,
          } as In<'update_human_review'>),
        'review_item_protected',
      );
      expect(refusal.message).toMatch(/Must pass before release/);
    }
    expect(hrOf(d, ticket.id)).toHaveLength(1);
  });

  it('lets the owner mark and unmark an existing item while approving the plan', () => {
    const ticket = newTicket(d);
    const [h] = declare(d, ticket, ['Try the mobile flow.']);
    const marked = d.write(OWNER_ACTOR, (w, s) =>
      s.humanReview.ownerUpdate(w, {
        id: ticket.id,
        hrId: h!.id,
        expected_version: h!.version,
        must_pass_before_release: true,
        must_pass_reason: 'Required product judgment',
      }),
    );
    expect(marked).toMatchObject({
      must_pass_before_release: true,
      must_pass_reason: 'Required product judgment',
    });
    expect(
      d.write(OWNER_ACTOR, (w, s) =>
        s.humanReview.ownerUpdate(w, {
          id: ticket.id,
          hrId: h!.id,
          expected_version: marked.version,
          must_pass_before_release: false,
        }),
      ),
    ).toMatchObject({ must_pass_before_release: false, must_pass_reason: null });
  });

  it('refuses moving a marked item in the owner packet and keeps the packet open', () => {
    const { ticket, h } = marked();
    submit(d, ticket);
    expect(d.services.packets.screen(d.read(), { id: ticket.id }).packet.items[0]).toMatchObject({
      hr_item_id: h.id,
      must_pass_before_release: true,
      must_pass_reason: 'Release safety',
    });
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.decide(w, {
          id: ticket.id,
          round: 1,
          verdicts: [
            {
              hr_item_id: h.id,
              kind: 'defer',
              move: { reason: 'Later scope', destination: { create_ticket: true } },
            },
          ],
        }),
      'validation',
    );
    expect(refusal.message).toMatch(/Must pass before release/);
    expect(hrOf(d, ticket.id)[0]).toMatchObject({ state: 'ready' });
  });

  it('refuses approving an old pending move after the owner marks its review item', () => {
    const ticket = newTicket(d);
    const [h] = declare(d, ticket, ['Try the export on a phone.']);
    d.write(ticket.agent, (w, s) =>
      s.humanReview.update(w, {
        id: ticket.id,
        hr_item_id: h!.id,
        expected_version: h!.version,
        move_to_check: { check: 'Automated export check', reason: 'Proposed replacement' },
      } as In<'update_human_review'>),
    );
    const move = d.row<{ id: string }>('SELECT id FROM review_moves WHERE hr_item_id = ?', h!.id)!;
    d.write(OWNER_ACTOR, (w, s) =>
      s.humanReview.ownerUpdate(w, {
        id: ticket.id,
        hrId: h!.id,
        expected_version: h!.version,
        must_pass_before_release: true,
        must_pass_reason: 'Owner judgment',
      }),
    );
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) => s.humanReview.decideMove(w, { moveId: move.id, decision: 'approve' }),
      'conflict',
    );
    expect(refusal.message).toMatch(/already kept as review/);
  });

  it.each([false, true])(
    'refuses rehoming a Must pass copy, with packet history = %s',
    (withHistory) => {
      const source = newTicket(d);
      const first = newTicket(d);
      const second = newTicket(d);
      const [h] = declare(d, source, ['Try the later journey.']);
      submit(d, source);
      owner(d, (w, s) =>
        s.reviewDecisions.decide(w, {
          id: source.id,
          round: 1,
          verdicts: [
            {
              hr_item_id: h!.id,
              kind: 'defer',
              move: { reason: 'Later work', destination: { item_id: first.id } },
            },
          ],
        }),
      );
      const [copy] = hrOf(d, first.id);
      if (withHistory) {
        submit(d, first);
        d.sql.prepare("UPDATE packets SET state='withdrawn' WHERE item_id=?").run(first.id);
        d.sql.prepare("UPDATE hr_items SET state='declared' WHERE id=?").run(copy!.id);
      }
      owner(d, (w, s) =>
        s.humanReview.ownerUpdate(w, {
          id: first.id,
          hrId: copy!.id,
          expected_version: d.row<{ version: number }>(
            'SELECT version FROM hr_items WHERE id=?',
            copy!.id,
          )!.version,
          must_pass_before_release: true,
          must_pass_reason: 'Owner judgment stays required',
        }),
      );
      const refusal = d.fails(
        OWNER_ACTOR,
        (w, s) =>
          s.reviewDecisions.createFollowUp(w, {
            hr_item_id: h!.id,
            replace_existing: true,
            move: { reason: 'Another home', destination: { item_id: second.id } },
          }),
        'conflict',
      );
      expect(refusal.message).toContain(
        `Remove the Must pass mark on ${copy!.id} on ${first.id} first`,
      );
      expect(hrOf(d, first.id)[0]).toMatchObject({
        id: copy!.id,
        state: 'declared',
        must_pass_before_release: 1,
        must_pass_reason: 'Owner judgment stays required',
      });
      expect(hrOf(d, second.id)).toHaveLength(0);
    },
  );

  it.each(['open', 'approved'] as const)(
    'names the possible next action when rehoming a Must pass copy in %s review',
    (packetState) => {
      const source = newTicket(d);
      const oldHome = newTicket(d);
      const newHome = newTicket(d);
      const [original] = declare(d, source, ['Try the later journey.']);
      submit(d, source);
      owner(d, (w, s) =>
        s.reviewDecisions.decide(w, {
          id: source.id,
          round: 1,
          verdicts: [
            {
              hr_item_id: original!.id,
              kind: 'defer',
              move: { reason: 'Later work', destination: { item_id: oldHome.id } },
            },
          ],
        }),
      );
      const [copy] = hrOf(d, oldHome.id);
      owner(d, (w, s) =>
        s.humanReview.ownerUpdate(w, {
          id: oldHome.id,
          hrId: copy!.id,
          expected_version: copy!.version,
          must_pass_before_release: true,
          must_pass_reason: 'Owner judgment stays required',
        }),
      );
      submit(d, oldHome);
      if (packetState === 'approved')
        owner(d, (w, s) =>
          s.reviewDecisions.decide(w, {
            id: oldHome.id,
            round: 1,
            verdicts: [{ hr_item_id: copy!.id, kind: 'approve' }],
          }),
        );
      const packetBefore = d.row<{ state: string }>(
        'SELECT state FROM packets WHERE item_id = ? AND round = 1',
        oldHome.id,
      );
      const originalBefore = d.row<{ follow_up_item_id: string | null }>(
        'SELECT follow_up_item_id FROM hr_items WHERE id = ?',
        original!.id,
      );

      const refusal = d.fails(
        OWNER_ACTOR,
        (w, s) =>
          s.reviewDecisions.createFollowUp(w, {
            hr_item_id: original!.id,
            replace_existing: true,
            move: { reason: 'Another home', destination: { item_id: newHome.id } },
          }),
        'conflict',
      );
      expect(refusal.message).toContain(copy!.id);
      expect(refusal.message).toContain(oldHome.id);
      if (packetState === 'open') {
        expect(refusal.message).toContain('round 1');
        expect(refusal.message).toMatch(/Decide or withdraw.*packet/);
      } else {
        expect(refusal.message).toMatch(/verified.*old home|verified.*on /);
        expect(refusal.message).toMatch(/needs no new home/);
      }
      expect(refusal.message).not.toMatch(/Remove the Must pass mark/);
      expect(hrOf(d, oldHome.id)[0]).toMatchObject({
        id: copy!.id,
        state: packetState === 'open' ? 'ready' : 'approved',
        must_pass_before_release: 1,
      });
      expect(hrOf(d, newHome.id)).toHaveLength(0);
      expect(
        d.row('SELECT state FROM packets WHERE item_id = ? AND round = 1', oldHome.id),
      ).toEqual(packetBefore);
      expect(d.row('SELECT follow_up_item_id FROM hr_items WHERE id = ?', original!.id)).toEqual(
        originalBefore,
      );
    },
  );

  it('settles pending move cards when the owner marks an item, so approve-all can continue', () => {
    const first = newTicket(d);
    const second = newTicket(d);
    const [firstHr] = declare(d, first, ['Try the first flow.']);
    const [secondHr] = declare(d, second, ['Try the second flow.']);
    for (const [ticket, h] of [
      [first, firstHr!],
      [second, secondHr!],
    ] as const)
      d.write(ticket.agent, (w, s) =>
        s.humanReview.update(w, {
          id: ticket.id,
          hr_item_id: h.id,
          expected_version: h.version,
          move_to_check: { check: 'Automate the flow', reason: 'Repeatable' },
        } as In<'update_human_review'>),
      );
    const moves = d.rows<{ id: string; hr_item_id: string }>(
      "SELECT id, hr_item_id FROM review_moves WHERE state='pending' ORDER BY item_id",
    );
    owner(d, (w, s) =>
      s.humanReview.ownerUpdate(w, {
        id: first.id,
        hrId: firstHr!.id,
        expected_version: firstHr!.version,
        must_pass_before_release: true,
        must_pass_reason: 'Owner must see it',
      }),
    );
    expect(pendingReviewMoves(d.server.runtime.db, 'RCP').map((m) => m.hr_item_id)).toEqual([
      secondHr!.id,
    ]);
    expect(
      d.row<{ state: string }>('SELECT state FROM review_moves WHERE hr_item_id=?', firstHr!.id),
    ).toEqual({ state: 'kept' });
    const result = d.write(OWNER_ACTOR, (w, s) =>
      s.humanReview.approveAllMoves(w, { key: 'RCP', move_ids: moves.map((m) => m.id) }),
    );
    expect(result.approved).toHaveLength(1);
    expect(result.approved[0]!.move_id).toBe(moves.find((m) => m.hr_item_id === secondHr!.id)!.id);
  });

  it('keeps a consistent decision when Undo of unmark follows a defer', () => {
    const { ticket, h } = marked();
    const first = newTicket(d);
    const unmark = owner(d, (w, s) =>
      s.humanReview.ownerUpdate(w, {
        id: ticket.id,
        hrId: h.id,
        expected_version: h.version,
        must_pass_before_release: false,
      }),
    );
    submit(d, ticket);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: ticket.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: h.id,
            kind: 'defer',
            move: { reason: 'Later work', destination: { item_id: first.id } },
          },
        ],
      }),
    );
    expect(() => undo(d, unmark.mutation_id)).toThrow();
    expect(hrOf(d, ticket.id)[0]).toMatchObject({
      state: 'deferred',
      must_pass_before_release: 0,
      must_pass_reason: null,
    });
  });
});
