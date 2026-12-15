import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { followUpResponse } from '@docket/shared';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { hrList } from '../../src/domain/human-review.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { declare, hrOf, newTicket, owner, submit, undo } from '../us3-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ env: { DOCKET_ENGINE_WRITES: '' } });
});
afterEach(() => d.cleanup());

function chain() {
  const source = newTicket(d, { title: 'Source' });
  const first = newTicket(d, { title: 'First home' });
  const later = newTicket(d, { title: 'Later home' });
  const replacement = newTicket(d, { title: 'Replacement home' });
  const [sourceHr] = declare(d, source, ['Try the whole journey.']);
  submit(d, source);
  owner(d, (w, s) =>
    s.reviewDecisions.decide(w, {
      id: source.id,
      round: 1,
      verdicts: [
        {
          hr_item_id: sourceHr!.id,
          kind: 'defer',
          move: { reason: 'Try it later', destination: { item_id: first.id } },
        },
      ],
    }),
  );
  const [firstHr] = hrOf(d, first.id);
  submit(d, first);
  owner(d, (w, s) =>
    s.reviewDecisions.decide(w, {
      id: first.id,
      round: 1,
      verdicts: [
        {
          hr_item_id: firstHr!.id,
          kind: 'defer',
          move: { reason: 'Needs another round', destination: { item_id: later.id } },
        },
      ],
    }),
  );
  const [laterHr] = hrOf(d, later.id);
  return {
    source,
    sourceHr: sourceHr!,
    first,
    firstHr: firstHr!,
    later,
    laterHr: laterHr!,
    replacement,
  };
}

function rehome(sourceHrId: string, destinationId: string) {
  return owner(d, (w, s) =>
    s.reviewDecisions.createFollowUp(w, {
      hr_item_id: sourceHrId,
      replace_existing: true,
      move: { reason: 'A better home', destination: { item_id: destinationId } },
    }),
  );
}

function liveRows(ids: string[]) {
  return ids.flatMap((id) =>
    hrOf(d, id).filter((h) => h.state === 'declared' || h.state === 'ready'),
  );
}

describe('DKT-720 one live home for a review move chain', () => {
  it('rehomes the live leaf in one action, names the actual move, and Undo restores the chain', () => {
    const { source, sourceHr, first, later, replacement } = chain();
    const moved = rehome(sourceHr.id, replacement.id);
    expect(liveRows([first.id, later.id, replacement.id])).toHaveLength(1);
    expect(hrOf(d, replacement.id)).toMatchObject([{ state: 'declared' }]);
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(replacement.id);
    expect(
      d.services.packets.screen(d.read(OWNER_ACTOR), { id: source.id, round: 1 }).packet.items[0],
    ).toMatchObject({ decision: { moved_to: { item_id: replacement.id } } });
    expect(
      d.services.packets
        .deferredReviews(d.read(), { project: 'RCP', limit: 100 })
        .items.find((row) => row.hr_item_id === sourceHr.id),
    ).toMatchObject({ moved_to: { item_id: replacement.id }, follow_up: { id: replacement.id } });
    expect(
      (moved as unknown as { moved_live_copy?: { from_item_id: string; to_item_id: string } })
        .moved_live_copy,
    ).toMatchObject({ from_item_id: later.id, to_item_id: replacement.id });
    expect(followUpResponse.parse({ ...moved, item: moved })).toMatchObject({
      moved_live_copy: { from_item_id: later.id, to_item_id: replacement.id },
    });
    expect(
      d
        .rows<{ summary: string }>(
          "SELECT summary FROM events WHERE item_id = ? AND type = 'human_review.updated' ORDER BY seq DESC LIMIT 2",
          source.id,
        )
        .some((e) => e.summary.includes(later.id) && e.summary.includes(replacement.id)),
    ).toBe(true);
    undo(d, moved.mutation_id);
    expect(liveRows([first.id, later.id, replacement.id])).toHaveLength(1);
    expect(hrOf(d, later.id)).toMatchObject([{ state: 'declared' }]);
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(later.id);
  });

  it('refuses an open leaf packet without creating another home', () => {
    const { sourceHr, first, later, replacement } = chain();
    submit(d, later);
    const before = d.row<{ count: number }>('SELECT count(*) AS count FROM events')!.count;
    const itemCount = d.row<{ count: number }>('SELECT count(*) AS count FROM items')!.count;
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: sourceHr.id,
          replace_existing: true,
          move: { reason: 'Different home', destination: { create_ticket: true } },
        }),
      'conflict',
    );
    expect(refusal.message).toMatch(/round|packet/i);
    expect(liveRows([first.id, later.id, replacement.id])).toHaveLength(1);
    expect(hrOf(d, replacement.id)).toHaveLength(0);
    expect(d.row<{ count: number }>('SELECT count(*) AS count FROM items')!.count).toBe(itemCount);
    expect(d.row<{ count: number }>('SELECT count(*) AS count FROM events')!.count).toBe(before);
  });

  it('refuses a leaf that the owner already approved', () => {
    const { sourceHr, later, replacement } = chain();
    submit(d, later);
    const [leaf] = hrOf(d, later.id);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: later.id,
        round: 1,
        verdicts: [{ hr_item_id: leaf!.id, kind: 'approve' }],
      }),
    );
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: sourceHr.id,
          replace_existing: true,
          move: { reason: 'Different home', destination: { item_id: replacement.id } },
        }),
      'conflict',
    );
    expect(refusal.message).toMatch(/verified|approved/i);
    expect(hrOf(d, replacement.id)).toHaveLength(0);
    expect(hrOf(d, later.id)).toMatchObject([{ state: 'approved' }]);
  });

  it('refuses an old client moving a superseded generated copy and points to the live leaf', () => {
    const source = newTicket(d);
    const first = newTicket(d);
    const later = newTicket(d);
    const replacement = newTicket(d);
    const [sourceHr] = declare(d, source, ['Try the whole journey.']);
    submit(d, source);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: source.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: sourceHr!.id,
            kind: 'defer',
            move: { reason: 'Later work', destination: { item_id: first.id } },
          },
        ],
      }),
    );
    const [firstHr] = hrOf(d, first.id);
    submit(d, first);
    d.sql.prepare("UPDATE packets SET state='withdrawn' WHERE item_id=?").run(first.id);
    d.sql.prepare("UPDATE hr_items SET state='declared' WHERE id=?").run(firstHr!.id);
    rehome(sourceHr!.id, replacement.id);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: firstHr!.id,
          replace_existing: true,
          move: { reason: 'Stale tab', destination: { item_id: later.id } },
        }),
      'conflict',
    );
    expect(refusal.message).toContain(replacement.id);
    expect(hrList(d.server.runtime.db, first.id)[0]).toMatchObject({
      superseded: { current_home_id: replacement.id, no_live_reason: null },
    });
    expect(liveRows([first.id, later.id, replacement.id])).toHaveLength(1);
    const version = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id = ?',
      replacement.id,
    )!.version;
    const cancel = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.archive.cancel(w, {
          id: replacement.id,
          expected_version: version,
          reason: 'Different scope',
        }),
      'conflict',
    );
    expect(cancel.message).toContain(source.id);
    expect(cancel.message).not.toContain(firstHr!.id);
    const [replacementHr] = hrOf(d, replacement.id);
    const remove = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.humanReview.ownerRemove(w, {
          id: replacement.id,
          hrId: replacementHr!.id,
        }),
      'conflict',
    );
    expect(remove.message).toContain(source.id);
    expect(remove.message).not.toContain(firstHr!.id);
    submit(d, replacement);
    const [finished] = hrOf(d, replacement.id);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: replacement.id,
        round: 1,
        verdicts: [{ hr_item_id: finished!.id, kind: 'approve' }],
      }),
    );
    expect(hrList(d.server.runtime.db, first.id)[0]).toMatchObject({
      superseded: { current_home_id: null, no_live_reason: `Verified at ${replacement.id}.` },
    });
  });

  it('rehomes again after a withdrawn copy and keeps cancel and removal actionable', () => {
    const source = newTicket(d);
    const first = newTicket(d);
    const second = newTicket(d);
    const third = newTicket(d);
    const [sourceHr] = declare(d, source, ['Try the whole journey.']);
    submit(d, source);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: source.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: sourceHr!.id,
            kind: 'defer',
            move: { reason: 'Later work', destination: { item_id: first.id } },
          },
        ],
      }),
    );
    const [firstHr] = hrOf(d, first.id);
    submit(d, first);
    d.sql.prepare("UPDATE packets SET state='withdrawn' WHERE item_id=?").run(first.id);
    d.sql.prepare("UPDATE hr_items SET state='declared' WHERE id=?").run(firstHr!.id);
    rehome(sourceHr!.id, second.id);

    const moved = rehome(sourceHr!.id, third.id);
    expect(
      (moved as unknown as { moved_live_copy?: { from_item_id: string; to_item_id: string } })
        .moved_live_copy,
    ).toEqual({ from_item_id: second.id, to_item_id: third.id });
    expect(liveRows([first.id, second.id, third.id])).toHaveLength(1);
    expect(hrOf(d, third.id)).toMatchObject([{ state: 'declared' }]);
    expect(hrList(d.server.runtime.db, first.id)[0]).toMatchObject({
      superseded: { current_home_id: third.id, no_live_reason: null },
    });
    expect(
      d.row<{ destination_item_id: string }>(
        'SELECT destination_item_id FROM review_item_transfers WHERE source_hr_item_id = ?',
        firstHr!.id,
      ),
    ).toEqual({ destination_item_id: third.id });
    const repointEvents = d.rows<{ item_id: string; summary: string; data: string }>(
      `SELECT item_id, summary, data FROM events
       WHERE mutation_id = ? AND type = 'human_review.updated'
         AND json_extract(data, '$.repointed_sources') IS NOT NULL`,
      moved.mutation_id,
    );
    expect(repointEvents).toHaveLength(1);
    expect(repointEvents[0]!.item_id).toBe(first.id);
    expect(repointEvents[0]!.summary).toContain(firstHr!.id);
    expect(repointEvents[0]!.summary).toContain(first.id);
    expect(repointEvents[0]!.summary).toContain(third.id);
    expect(JSON.parse(repointEvents[0]!.data)).toMatchObject({
      hr_item_id: firstHr!.id,
      destination_item_id: third.id,
    });
    const oldVersion = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id = ?',
      second.id,
    )!.version;
    owner(d, (w, s) =>
      s.archive.cancel(w, {
        id: second.id,
        expected_version: oldVersion,
        reason: 'The review moved on',
      }),
    );
    const [thirdHr] = hrOf(d, third.id);
    const version = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id = ?',
      third.id,
    )!.version;
    const cancel = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.archive.cancel(w, {
          id: third.id,
          expected_version: version,
          reason: 'Different scope',
        }),
      'conflict',
    );
    expect(cancel.message).toContain(sourceHr!.id);
    expect(cancel.message).not.toContain(firstHr!.id);
    const remove = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.humanReview.ownerRemove(w, {
          id: third.id,
          hrId: thirdHr!.id,
        }),
      'conflict',
    );
    expect(remove.message).toContain(sourceHr!.id);
    expect(remove.message).not.toContain(firstHr!.id);
  });

  it('Undo restores a superseded transfer before another rehome and cancel', () => {
    const source = newTicket(d);
    const first = newTicket(d);
    const second = newTicket(d);
    const third = newTicket(d);
    const fourth = newTicket(d);
    const fifth = newTicket(d);
    const [sourceHr] = declare(d, source, ['Try the whole journey.']);
    submit(d, source);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: source.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: sourceHr!.id,
            kind: 'defer',
            move: { reason: 'Later work', destination: { item_id: first.id } },
          },
        ],
      }),
    );
    const [firstHr] = hrOf(d, first.id);
    submit(d, first);
    d.sql.prepare("UPDATE packets SET state='withdrawn' WHERE item_id=?").run(first.id);
    d.sql.prepare("UPDATE hr_items SET state='declared' WHERE id=?").run(firstHr!.id);
    rehome(sourceHr!.id, second.id);
    const thirdMove = rehome(sourceHr!.id, third.id);
    undo(d, thirdMove.mutation_id);
    expect(
      d.row<{ destination_item_id: string }>(
        'SELECT destination_item_id FROM review_item_transfers WHERE source_hr_item_id = ?',
        firstHr!.id,
      ),
    ).toEqual({ destination_item_id: second.id });
    const fourthMove = rehome(sourceHr!.id, fourth.id);
    undo(d, fourthMove.mutation_id);
    expect(
      d.row<{ destination_item_id: string }>(
        'SELECT destination_item_id FROM review_item_transfers WHERE source_hr_item_id = ?',
        firstHr!.id,
      ),
    ).toEqual({ destination_item_id: second.id });
    rehome(sourceHr!.id, fifth.id);
    expect(liveRows([first.id, second.id, third.id, fourth.id, fifth.id])).toHaveLength(1);
    const version = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id = ?',
      second.id,
    )!.version;
    owner(d, (w, s) =>
      s.archive.cancel(w, {
        id: second.id,
        expected_version: version,
        reason: 'The review moved on',
      }),
    );
  });

  it('names an open re-review round before saying its approved copy needs no home', () => {
    const { sourceHr, later, replacement } = chain();
    submit(d, later);
    const [leaf] = hrOf(d, later.id);
    owner(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: later.id,
        round: 1,
        verdicts: [{ hr_item_id: leaf!.id, kind: 'approve' }],
      }),
    );
    const at = d.server.runtime.clock().toISOString();
    d.sql
      .prepare(
        `INSERT INTO packets
      (id,item_id,round,content_hash,created_by,state,created_at,updated_at)
      VALUES ('pkt_open_recheck',?,2,'fixture','producer','open',?,?)`,
      )
      .run(later.id, at, at);
    d.sql
      .prepare(
        `INSERT INTO packet_items
      (id,packet_id,hr_item_id,text_snapshot,created_at,updated_at)
      VALUES ('pi_open_recheck','pkt_open_recheck',?,?,?,?)`,
      )
      .run(leaf!.id, leaf!.text, at, at);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: sourceHr.id,
          replace_existing: true,
          move: { reason: 'Different home', destination: { item_id: replacement.id } },
        }),
      'conflict',
    );
    expect(refusal.message).toMatch(/open review round 2/i);
    expect(refusal.message).toContain(leaf!.id);
  });

  it('points at the movable leaf when its onward follow-up has no transfer row', () => {
    const { sourceHr, later, laterHr, replacement } = chain();
    d.sql
      .prepare("UPDATE hr_items SET state='deferred', follow_up_item_id=? WHERE id=?")
      .run(replacement.id, laterHr.id);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: sourceHr.id,
          replace_existing: true,
          move: { reason: 'Different home', destination: { create_ticket: true } },
        }),
      'conflict',
    );
    expect(refusal.message).toContain(laterHr.id);
    expect(refusal.message).toContain(later.id);
    expect(refusal.message).toMatch(/Move/i);
    expect(refusal.message).not.toMatch(/repair/i);
  });

  it('also protects a superseded copy on a ticket created by the first move', () => {
    const source = newTicket(d);
    const replacement = newTicket(d);
    const [sourceHr] = declare(d, source, ['Try the whole journey.']);
    submit(d, source);
    const moved = owner<{ created: { id: string; kind: string }[] }>(d, (w, s) =>
      s.reviewDecisions.decide(w, {
        id: source.id,
        round: 1,
        verdicts: [
          {
            hr_item_id: sourceHr!.id,
            kind: 'defer',
            move: { reason: 'Later work', destination: { create_ticket: true } },
          },
        ],
      }),
    );
    const firstId = moved.created.find((item) => item.kind === 'test_ticket')!.id;
    const [firstHr] = hrOf(d, firstId);
    const at = d.server.runtime.clock().toISOString();
    d.sql
      .prepare(
        `INSERT INTO packets
       (id,item_id,round,content_hash,created_by,state,created_at,updated_at)
       VALUES ('pkt_first_history',?,1,'fixture','producer','withdrawn',?,?)`,
      )
      .run(firstId, at, at);
    d.sql
      .prepare(
        `INSERT INTO packet_items
       (id,packet_id,hr_item_id,text_snapshot,created_at,updated_at)
       VALUES ('pi_first_history','pkt_first_history',?,?,?,?)`,
      )
      .run(firstHr!.id, firstHr!.text, at, at);
    rehome(sourceHr!.id, replacement.id);
    expect(hrList(d.server.runtime.db, firstId)[0]).toMatchObject({
      superseded: { current_home_id: replacement.id, no_live_reason: null },
    });
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: firstHr!.id,
          replace_existing: true,
          move: { reason: 'Stale tab', destination: { create_ticket: true } },
        }),
      'conflict',
    );
    expect(refusal.message).toContain(replacement.id);
  });

  it('refuses a broken transfer identity before creating a replacement', () => {
    const { sourceHr, firstHr, replacement } = chain();
    d.sql
      .prepare(
        'UPDATE review_item_transfers SET destination_item_id=? WHERE destination_hr_item_id=?',
      )
      .run(replacement.id, firstHr.id);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: sourceHr.id,
          replace_existing: true,
          move: { reason: 'Different home', destination: { item_id: replacement.id } },
        }),
      'conflict',
    );
    expect(refusal.message).toMatch(/no review copy|repair/i);
    expect(hrOf(d, replacement.id)).toHaveLength(0);
  });

  it('refuses a cyclic transfer identity rather than moving a guessed copy', () => {
    const { source, sourceHr, firstHr, replacement } = chain();
    d.sql
      .prepare(
        'UPDATE review_item_transfers SET destination_item_id=?, destination_hr_item_id=? WHERE source_hr_item_id=?',
      )
      .run(source.id, sourceHr.id, firstHr.id);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: sourceHr.id,
          replace_existing: true,
          move: { reason: 'Different home', destination: { item_id: replacement.id } },
        }),
      'conflict',
    );
    expect(refusal.message).toMatch(/loops|repair/i);
    expect(hrOf(d, replacement.id)).toHaveLength(0);
  });
});
