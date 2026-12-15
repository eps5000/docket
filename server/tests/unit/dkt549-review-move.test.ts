import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { forceStatus, startDomain, type Domain } from '../us1-helpers.js';
import { declare, hrOf, newTicket, statusOf, submit } from '../us3-helpers.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import type { In } from '../../src/domain/contracts.js';
import { seedFreshGithubSource } from '../contract/fresh-github-source.js';
import { hrList } from '../../src/domain/human-review.js';
import { followUpBody } from '@docket/shared';
import { owner, undo } from '../us3-helpers.js';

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

function movedPair(keepSourceOpen = false) {
  const source = newTicket(d);
  const destination = newTicket(d, { title: 'Later review work' });
  const [sourceHr] = declare(d, source, ['Try the result on a phone.']);
  submit(d, source);
  if (keepSourceOpen) {
    const at = d.server.runtime.clock().toISOString();
    seedFreshGithubSource(d.server.runtime.db, at);
    d.sql
      .prepare(
        `INSERT INTO github_prs
        (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at)
        VALUES ('example/repo#550', 'example/repo', 550, 'Later review', 'test', 'open', 'passed', ?, ?, ?, ?) `,
      )
      .run(at, at, at, at);
    d.sql
      .prepare(
        `INSERT INTO github_pr_links
        (id, pr_id, item_id, kind, created_at, updated_at)
        VALUES ('gpl_dkt550', 'example/repo#550', ?, 'primary', ?, ?) `,
      )
      .run(source.id, at, at);
  }
  d.write(OWNER_ACTOR, (w, s) =>
    s.reviewDecisions.decide(w, {
      id: source.id,
      round: 1,
      verdicts: [
        {
          hr_item_id: sourceHr!.id,
          kind: 'defer',
          move: { reason: 'Later pass', destination: { item_id: destination.id } },
        },
      ],
    }),
  );
  return { source, destination, sourceHr: sourceHr!, destinationHr: hrOf(d, destination.id)[0]! };
}

describe('DKT-549 a move needs named later work', () => {
  it('deletes a project containing moved review work without a foreign-key error', () => {
    movedPair();
    expect(() =>
      d.write(OWNER_ACTOR, (w, s) => s.projects.delete(w, { key: 'RCP', confirm_key: 'RCP' })),
    ).not.toThrow();
  });

  it('names the source and Move control when removing a destination review item', () => {
    const { source, destination, destinationHr } = movedPair();
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) => s.humanReview.ownerRemove(w, { id: destination.id, hrId: destinationHr.id }),
      'conflict',
    );
    expect(refusal.message).toContain(source.id);
    expect(refusal.message).toMatch(/Move/);
    expect(hrOf(d, destination.id)).toHaveLength(1);
  });

  it('names the carried item when a move-to-check approval or approve-all would remove it', () => {
    const { source, destination, destinationHr } = movedPair();
    const agent = d.agent('codex');
    d.write(agent, (w, s) =>
      s.humanReview.update(w, {
        id: destination.id,
        hr_item_id: destinationHr.id,
        expected_version: destinationHr.version,
        move_to_check: { check: 'Automated phone check', reason: 'Can automate it.' },
      } as In<'update_human_review'>),
    );
    const move = d.row<{ id: string }>(
      'SELECT id FROM review_moves WHERE hr_item_id = ? AND state = ?',
      destinationHr.id,
      'pending',
    )!;
    const refusals = [
      d.fails(
        OWNER_ACTOR,
        (w, s) => s.humanReview.decideMove(w, { moveId: move.id, decision: 'approve' }),
        'conflict',
      ),
      d.fails(
        OWNER_ACTOR,
        (w, s) => s.humanReview.approveAllMoves(w, { key: 'RCP', move_ids: [move.id] }),
        'conflict',
      ),
    ];
    for (const refusal of refusals) {
      expect(refusal.message).toContain(source.id);
      expect(refusal.message).toContain(destinationHr.id);
      expect(refusal.message).toMatch(/Move/);
    }
  });

  it('does not let an agent reopen the owner’s moved item by re-declaring its text', () => {
    const { source, destination, sourceHr } = movedPair(true);
    const agent = d.agent('codex');
    const refusal = d.fails(
      agent,
      (w, s) => s.humanReview.declare(w, { id: source.id, items: [sourceHr.text] }),
      'review_item_protected',
    );
    expect(refusal.message).toContain(destination.id);
    expect(hrOf(d, source.id)[0]).toMatchObject({ state: 'deferred' });
    expect(
      d.rows('SELECT * FROM review_item_transfers WHERE source_hr_item_id = ?', sourceHr.id),
    ).toHaveLength(1);
  });

  it('keeps a newly created later-work ticket outside its source epic', () => {
    const epic = newTicket(d, { type: 'Epic', title: 'Source epic' });
    const source = newTicket(d, { epic: epic.id });
    const [h] = declare(d, source, ['Try accessibility on a phone.']);
    submit(d, source);
    const result = d.write(OWNER_ACTOR, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: source.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: h!.id,
            kind: 'defer',
            move: { reason: 'Separate scope', destination: { create_ticket: true } },
          },
        ],
      }),
    );
    const created = result.created.find((item) => item.kind === 'test_ticket')!;
    expect(
      d.row<{ epic_id: string | null }>('SELECT epic_id FROM items WHERE id = ?', created.id),
    ).toMatchObject({ epic_id: null });
  });

  it('allows archiving a destination after its moved review was approved there', () => {
    const { destination } = movedPair();
    submit(d, destination);
    const [h] = hrOf(d, destination.id);
    d.write(OWNER_ACTOR, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: destination.id,
        round: 1,
        verdicts: [{ hr_item_id: h!.id, kind: 'approve' }],
      }),
    );
    expect(() =>
      d.write(OWNER_ACTOR, (w, s) => s.archive.archive(w, { id: destination.id })),
    ).not.toThrow();
  });

  it('keeps a legacy follow-up destination from disappearing until the review is rehomed', () => {
    const source = newTicket(d);
    const destination = newTicket(d);
    const [review] = declare(d, source, ['Check on another device.']);
    d.sql
      .prepare("UPDATE hr_items SET state='deferred', follow_up_item_id=? WHERE id=?")
      .run(destination.id, review!.id);
    const version = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id = ?',
      destination.id,
    )!.version;
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) => s.archive.cancel(w, { id: destination.id, expected_version: version }),
      'conflict',
    );
    expect(refusal.message).toContain(source.id);
    expect(refusal.message).toMatch(/Move/);
  });
  it('guards agent cancel and bulk archive while a destination still carries moved work', () => {
    const cancel = movedPair();
    const cancelError = d.fails(
      cancel.destination.agent,
      (w, s) =>
        s.items.setStatus(w, {
          id: cancel.destination.id,
          status: 'canceled',
          reason: 'No longer planned',
        } as In<'set_status'>),
      'conflict',
    );
    expect(cancelError.message).toContain(cancel.source.id);
    const archive = movedPair();
    forceStatus(d, archive.destination.id, 'done');
    const archiveError = d.fails(
      OWNER_ACTOR,
      (w, s) => s.archive.archiveMany(w, { ids: [archive.destination.id] }),
      'conflict',
    );
    expect(archiveError.message).toContain(archive.source.id);
  });

  it('refuses Done on a standalone ticket with a bare old deferral', () => {
    const source = newTicket(d);
    const [review] = declare(d, source, ['Check on another device.']);
    forceStatus(d, source.id, 'progress');
    d.sql.prepare("UPDATE hr_items SET state='deferred' WHERE id=?").run(review!.id);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) => s.items.setStatus(w, { id: source.id, status: 'done' } as In<'set_status'>),
      'validation',
    );
    expect(refusal.message).toMatch(/move|later work/i);
    expect(statusOf(d, source.id).status).toBe('progress');
  });

  it('refuses a moved or deferred review item as an existing coverage destination', () => {
    const { source, destination, sourceHr, destinationHr } = movedPair();
    submit(d, destination);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.decide(w, {
          id: destination.id,
          round: 1,
          verdicts: [
            {
              hr_item_id: destinationHr.id,
              kind: 'defer',
              move: {
                reason: 'Try back at source',
                destination: { item_id: source.id, covered_by_hr_item_id: sourceHr.id },
              },
            },
          ],
        }),
      'validation',
    );
    expect(refusal.message).toMatch(/moved|deferred|already covered/i);
  });

  it('rejects itself, another project, canceled and archived destinations, while accepting a live epic', () => {
    const { ticket, reviewId } = openReview();
    const canceled = newTicket(d);
    forceStatus(d, canceled.id, 'canceled');
    const archived = newTicket(d);
    forceStatus(d, archived.id, 'done');
    d.sql
      .prepare('UPDATE items SET archived_at=? WHERE id=?')
      .run(d.server.runtime.clock().toISOString(), archived.id);
    const other = d.write(OWNER_ACTOR, (w, s) =>
      s.items.create(w, {
        project: 'DOC',
        type: 'Implementation',
        title: 'Other project',
        status: 'planning',
        priority: 2,
      } as In<'create_item'>),
    );
    for (const id of [ticket.id, other.id, canceled.id, archived.id]) {
      d.fails(
        OWNER_ACTOR,
        (w, s) =>
          s.reviewDecisions.decide(w, {
            id: ticket.id,
            round: 1,
            verdicts: [
              {
                hr_item_id: reviewId,
                kind: 'defer',
                move: { reason: 'Later scope', destination: { item_id: id } },
              },
            ],
          }),
        'validation',
      );
    }
    const epic = newTicket(d, { type: 'Epic', title: 'Later epic' });
    d.write(OWNER_ACTOR, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: ticket.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: reviewId,
            kind: 'defer',
            move: { reason: 'Later scope', destination: { item_id: epic.id } },
          },
        ],
      }),
    );
    expect(hrList(d.server.runtime.db, ticket.id)[0]!.moved_to?.item_id).toBe(epic.id);
  });

  it('routes an old Create test ticket tab to the Reload refusal', () => {
    expect(followUpBody.safeParse({}).success).toBe(true);
  });

  it('a second tab cannot create another ticket or silently rehome a moved item', () => {
    const { source, sourceHr, destination } = movedPair();
    const before = d.row<{ n: number }>(
      'SELECT count(*) AS n FROM items WHERE project_key = ?',
      'RCP',
    )!.n;
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: sourceHr.id,
          move: { reason: 'Retry from old tab', destination: { create_ticket: true } },
        }),
      'conflict',
    );
    expect(refusal.message).toMatch(/already|reload/i);
    expect(
      d.row<{ n: number }>('SELECT count(*) AS n FROM items WHERE project_key = ?', 'RCP')!.n,
    ).toBe(before);
    expect(hrList(d.server.runtime.db, source.id)?.[0]?.moved_to?.item_id).toBe(destination.id);
  });

  it('rehomes a generated copy and Undo restores the former home', () => {
    const { source, sourceHr, destination, destinationHr } = movedPair(true);
    const next = newTicket(d, { title: 'Next home' });
    const moved = owner(d, (w, s) =>
      s.reviewDecisions.createFollowUp(w, {
        hr_item_id: sourceHr.id,
        replace_existing: true,
        move: { reason: 'Changed destination', destination: { item_id: next.id } },
      } as Parameters<typeof s.reviewDecisions.createFollowUp>[1]),
    );
    expect(hrOf(d, destination.id)).toHaveLength(0);
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(next.id);
    undo(d, moved.mutation_id);
    expect(hrOf(d, destination.id)).toMatchObject([{ id: destinationHr.id }]);
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(destination.id);
  });
  it('rehomes a generated copy on a new ticket without leaving live review behind', () => {
    const source = newTicket(d);
    const [h] = declare(d, source, ['Try the later path.']);
    submit(d, source);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: source.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: h!.id,
            kind: 'defer',
            move: { reason: 'Later review', destination: { create_ticket: true } },
          },
        ],
      }),
    );
    const oldHome = hrList(d.server.runtime.db, source.id)[0]!.moved_to!.item_id;
    const next = newTicket(d);
    owner(d, (w, s) =>
      s.reviewDecisions.createFollowUp(w, {
        hr_item_id: h!.id,
        replace_existing: true,
        move: { reason: 'A better home', destination: { item_id: next.id } },
      }),
    );
    expect(
      hrOf(d, oldHome).filter((row) => row.state === 'declared' || row.state === 'ready'),
    ).toHaveLength(0);
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(next.id);
  });

  it('supersedes a generated copy with withdrawn packet history when its source is rehomed', () => {
    const { source, destination, sourceHr, destinationHr } = movedPair(true);
    submit(d, destination);
    d.sql.prepare("UPDATE packets SET state='withdrawn' WHERE item_id=?").run(destination.id);
    d.sql.prepare("UPDATE hr_items SET state='declared' WHERE id=?").run(destinationHr.id);
    const next = newTicket(d);
    owner(d, (w, s) =>
      s.reviewDecisions.createFollowUp(w, {
        hr_item_id: sourceHr.id,
        replace_existing: true,
        move: { reason: 'A better home', destination: { item_id: next.id } },
      }),
    );
    expect(hrOf(d, destination.id)).toMatchObject([
      { id: destinationHr.id, state: 'deferred', follow_up_item_id: next.id },
    ]);
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(next.id);
    submit(d, next);
    const [nextHr] = hrOf(d, next.id);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: next.id,
        round: 1,
        verdicts: [{ hr_item_id: nextHr!.id, kind: 'approve' }],
      }),
    );
    forceStatus(d, next.id, 'done');
    expect(() =>
      d.write(OWNER_ACTOR, (w, s) => s.archive.archive(w, { id: next.id })),
    ).not.toThrow();
    expect(
      d.row<{ archived_at: string | null }>('SELECT archived_at FROM items WHERE id=?', next.id)
        ?.archived_at,
    ).not.toBeNull();
  });

  it('lets a completed legacy follow-up close and lets the owner rehome an open one', () => {
    const source = newTicket(d);
    const old = newTicket(d);
    const [h] = declare(d, source, ['Try the later path.']);
    const [copy] = declare(d, old, [h!.text]);
    d.sql
      .prepare("UPDATE hr_items SET state='deferred', follow_up_item_id=? WHERE id=?")
      .run(old.id, h!.id);
    d.sql.prepare("UPDATE hr_items SET state='approved' WHERE id=?").run(copy!.id);
    d.sql
      .prepare('UPDATE items SET from_review=? WHERE id=?')
      .run(JSON.stringify({ item_id: source.id, round: 1, hr_item_id: h!.id }), old.id);
    const version = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id=?',
      old.id,
    )!.version;
    expect(() =>
      d.write(OWNER_ACTOR, (w, s) =>
        s.archive.cancel(w, { id: old.id, expected_version: version, reason: 'Finished' }),
      ),
    ).not.toThrow();

    const secondSource = newTicket(d);
    const openOld = newTicket(d);
    const [second] = declare(d, secondSource, ['Check on a different device.']);
    declare(d, openOld, [second!.text]);
    d.sql
      .prepare("UPDATE hr_items SET state='deferred', follow_up_item_id=? WHERE id=?")
      .run(openOld.id, second!.id);
    d.sql
      .prepare('UPDATE items SET from_review=? WHERE id=?')
      .run(
        JSON.stringify({ item_id: secondSource.id, round: 1, hr_item_id: second!.id }),
        openOld.id,
      );
    const next = newTicket(d);
    owner(d, (w, s) =>
      s.reviewDecisions.createFollowUp(w, {
        hr_item_id: second!.id,
        replace_existing: true,
        move: { reason: 'New place', destination: { item_id: next.id } },
      }),
    );
    expect(hrList(d.server.runtime.db, secondSource.id)[0]!.moved_to?.item_id).toBe(next.id);
    expect(
      hrOf(d, openOld.id).every((row) => row.state !== 'declared' && row.state !== 'ready'),
    ).toBe(true);
    const openOldVersion = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id=?',
      openOld.id,
    )!.version;
    expect(() =>
      d.write(OWNER_ACTOR, (w, s) =>
        s.archive.cancel(w, {
          id: openOld.id,
          expected_version: openOldVersion,
          reason: 'Review moved to the new home',
        }),
      ),
    ).not.toThrow();
  });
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
