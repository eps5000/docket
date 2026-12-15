import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { declare, hrOf, newTicket, submit } from '../us3-helpers.js';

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
      'review_item_protected',
    );
    expect(refusal.message).toMatch(/Must pass before release/);
  });
});
