import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { declare, hrOf, newTicket, statusOf, submit } from '../us3-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ env: { DOCKET_ENGINE_WRITES: '' } });
});
afterEach(() => d.cleanup());

function openReview() {
  const ticket = newTicket(d);
  declare(d, ticket, ['Check the result with the owner.']);
  submit(d, ticket);
  return { ticket, reviewId: hrOf(d, ticket.id)[0]!.id };
}

describe('DKT-549 a move needs named later work', () => {
  it('refuses the old bare Defer choice without a destination', () => {
    const { ticket, reviewId } = openReview();
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, services) =>
        services.reviewDecisions.decide(w, {
          id: ticket.id,
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'defer', follow: 'none' }],
        }),
      'validation',
    );
    expect(refusal.message).toMatch(/reload|refresh/i);
    expect(statusOf(d, ticket.id).status).toBe('review');
    expect(hrOf(d, ticket.id)[0]!.state).toBe('ready');
  });

  it('refuses a new follow-up ticket without the reason for moving the review', () => {
    const { ticket, reviewId } = openReview();
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, services) =>
        services.reviewDecisions.decide(w, {
          id: ticket.id,
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'defer', follow: 'ticket' }],
        }),
      'validation',
    );
    expect(refusal.message).toMatch(/reload|refresh/i);
    expect(statusOf(d, ticket.id).status).toBe('review');
    expect(hrOf(d, ticket.id)[0]!.state).toBe('ready');
  });
});
