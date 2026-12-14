import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { declare, hrOf, newTicket, statusOf, submit } from '../us3-helpers.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import type { In } from '../../src/domain/contracts.js';
import { seedFreshGithubSource } from '../contract/fresh-github-source.js';
import { hrList } from '../../src/domain/human-review.js';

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
  it('places the two DKT-398 fixture deferrals onto DKT-470 existing review items without changing old verdicts', () => {
    const source = newTicket(d, { type: 'Epic', title: 'DKT-398 fixture' });
    const target = newTicket(d, { type: 'Epic', title: 'DKT-470 fixture' });
    const texts = ['Try the main path', 'Try the small screen'];
    const sourceItems = declare(d, source, texts);
    const targetItems = declare(d, target, texts);
    const at = d.server.runtime.clock().toISOString();
    d.sql
      .prepare(
        `INSERT INTO packets
      (id,item_id,round,content_hash,created_by,state,created_at,updated_at)
      VALUES ('pkt_dkt398',?,1,'fixture','producer','decided',?,?)`,
      )
      .run(source.id, at, at);
    for (const [index, h] of sourceItems.entries()) {
      d.sql
        .prepare(
          `INSERT INTO review_decisions
        (id,packet_id,hr_item_id,kind,follow,decided_at,created_at,updated_at)
        VALUES (?, 'pkt_dkt398', ?, 'defer', 'none', ?, ?, ?)`,
        )
        .run(`rd_dkt398_${index}`, h!.id, at, at, at);
      d.sql
        .prepare(`UPDATE hr_items SET state='deferred', last_decision=? WHERE id=?`)
        .run(JSON.stringify({ kind: 'defer', note: null, round: 1, at, result_ref: null }), h!.id);
    }
    expect(hrList(d.server.runtime.db, source.id).every((h) => !h.moved_to)).toBe(true);
    expect(hrList(d.server.runtime.db, target.id).every((h) => !h.moved_from)).toBe(true);
    for (const [index, h] of sourceItems.entries()) {
      d.write(OWNER_ACTOR, (w, services) =>
        services.reviewDecisions.createFollowUp(w, {
          hr_item_id: h!.id,
          move: {
            reason: `Later scope ${index + 1}`,
            destination: {
              item_id: target.id,
              covered_by_hr_item_id: targetItems[index]!.id,
            },
          },
        }),
      );
    }
    expect(hrList(d.server.runtime.db, source.id).map((h) => h.moved_to?.item_id)).toEqual([
      target.id,
      target.id,
    ]);
    expect(hrList(d.server.runtime.db, target.id).map((h) => h.moved_from?.[0]?.item_id)).toEqual([
      source.id,
      source.id,
    ]);
    expect(
      d.rows<{ kind: string; follow: string }>(
        "SELECT kind,follow FROM review_decisions WHERE packet_id='pkt_dkt398' ORDER BY id",
      ),
    ).toEqual([
      { kind: 'defer', follow: 'none' },
      { kind: 'defer', follow: 'none' },
    ]);
  });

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
    const checks = d.write(ticket.agent, (w, s) =>
      s.checklist.setChecks(w, {
        id: ticket.id,
        mode: 'patch',
        checks: [{ text: 'Review environment journey' }],
      } as In<'set_checks'>),
    ).checks;
    d.write(ticket.agent, (w, s) =>
      s.checklist.updateCheck(w, {
        id: ticket.id,
        check_id: checks[0]!.id,
        state: 'pass',
        evidence: 'Fixture journey passed',
      } as In<'update_check'>),
    );
    // This is a code packet with a linked, still-open PR when the owner decides.
    const at = d.server.runtime.clock().toISOString();
    seedFreshGithubSource(d.server.runtime.db, at);
    d.sql
      .prepare(
        `INSERT INTO github_prs
      (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at)
      VALUES ('example/repo#549', 'example/repo', 549, 'Later review', 'test', 'open', 'passed', ?, ?, ?, ?)`,
      )
      .run(at, at, at, at);
    d.sql
      .prepare(
        `INSERT INTO github_pr_links
      (id, pr_id, item_id, kind, created_at, updated_at)
      VALUES ('gpl_dkt549', 'example/repo#549', ?, 'primary', ?, ?)`,
      )
      .run(ticket.id, at, at);
    d.write(OWNER_ACTOR, (w, services) =>
      services.reviewDecisions.decide(w, {
        id: ticket.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: reviewId,
            kind: 'defer',
            move: { reason: 'Needs a separate pass', destination: { create_ticket: true } },
          },
        ],
      } as Parameters<typeof services.reviewDecisions.decide>[1]),
    );
    expect(statusOf(d, ticket.id).status).not.toBe('done');
    d.sql
      .prepare(
        "UPDATE github_prs SET state = 'merged', merged_at = ? WHERE id = 'example/repo#549'",
      )
      .run(at);
    d.write(OWNER_ACTOR, (w) => {
      const event_seq = w.event({
        type: 'note.added',
        summary: 'PR merge observed',
        item_id: ticket.id,
        project_key: 'RCP',
      });
      applyTransitions(w, [ticket.id], { event_seq }, w.now, {
        ...d.server.runtime.config,
        engineWrites: ['build'],
      });
    });
    expect(statusOf(d, ticket.id).status).toBe('done');
    expect(hrOf(d, ticket.id)[0]).toMatchObject({ state: 'deferred' });
  });
});
