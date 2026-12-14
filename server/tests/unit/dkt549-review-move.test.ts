import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { declare, hrOf, newTicket, statusOf, submit } from '../us3-helpers.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';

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

  it('finishes a ticket when its decided move is followed by the PR merge', () => {
    const { ticket, reviewId } = openReview();
    // This is a code packet with a linked, still-open PR when the owner decides.
    const at = d.server.runtime.clock().toISOString();
    d.sql.prepare(`INSERT INTO github_prs
      (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at)
      VALUES ('example/repo#549', 'example/repo', 549, 'Later review', 'test', 'open', 'passed', ?, ?, ?, ?)`).run(at, at, at, at);
    d.sql.prepare(`INSERT INTO github_pr_links
      (id, pr_id, item_id, kind, created_at, updated_at)
      VALUES ('gpl_dkt549', 'example/repo#549', ?, 'primary', ?, ?)`).run(ticket.id, at, at);
    d.write(OWNER_ACTOR, (w, services) => services.reviewDecisions.decide(w, {
      id: ticket.id,
      round: 1,
      verdicts: [{ hr_item_id: reviewId, kind: 'defer', move: { reason: 'Needs a separate pass', destination: { create_ticket: true } } }],
    } as Parameters<typeof services.reviewDecisions.decide>[1]));
    expect(statusOf(d, ticket.id).status).not.toBe('done');
    d.sql.prepare("UPDATE github_prs SET state = 'merged', merged_at = ? WHERE id = 'example/repo#549'").run(at);
    d.write(OWNER_ACTOR, (w) => {
      const event_seq = w.event({ type: 'note.added', summary: 'PR merge observed', item_id: ticket.id, project_key: 'RCP' });
      applyTransitions(w, [ticket.id], { event_seq }, w.now, d.server.runtime.config);
    });
    expect(statusOf(d, ticket.id).status).toBe('done');
    expect(hrOf(d, ticket.id)[0]).toMatchObject({ state: 'deferred' });
  });
});
