import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { hrList } from '../../src/domain/human-review.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { declare, hrOf, newTicket, owner, statusOf, submit, undo } from '../us3-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ env: { DOCKET_ENGINE_WRITES: '' } });
});
afterEach(() => d.cleanup());

function generatedHome() {
  const source = newTicket(d, { title: 'Original review' });
  const next = newTicket(d, { title: 'Better home' });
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
          move: { reason: 'Later work', destination: { create_ticket: true } },
        },
      ],
    }),
  );
  const oldId = hrList(d.server.runtime.db, source.id)[0]!.moved_to!.item_id;
  const [oldHr] = hrOf(d, oldId);
  expect(statusOf(d, oldId)?.status).toBe('inbox');
  expect(d.row<{ version: number }>('SELECT version FROM items WHERE id=?', oldId)?.version).toBe(
    1,
  );
  return { source, sourceHr: sourceHr!, oldId, oldHr: oldHr!, next };
}

function rehome(hrId: string, nextId: string) {
  return owner(d, (w, s) =>
    s.reviewDecisions.createFollowUp(w, {
      hr_item_id: hrId,
      replace_existing: true,
      move: { reason: 'A better home', destination: { item_id: nextId } },
    }),
  );
}

describe('DKT-721 empty generated review home', () => {
  it('cancels the untouched Inbox ticket in the rehome transaction and names both homes', () => {
    const { source, sourceHr, oldId, next } = generatedHome();
    const moved = rehome(sourceHr.id, next.id);
    expect(statusOf(d, oldId)?.status).toBe('canceled');
    expect(hrOf(d, oldId)).toHaveLength(0);
    expect(hrOf(d, next.id)).toMatchObject([{ state: 'declared' }]);
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(next.id);
    const events = d.rows<{ summary: string }>(
      "SELECT summary FROM events WHERE item_id=? AND type='item.status_changed'",
      oldId,
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.summary).toContain(oldId);
    expect(events[0]!.summary).toContain(next.id);
    undo(d, moved.mutation_id);
    expect(statusOf(d, oldId)?.status).toBe('inbox');
    expect(hrOf(d, oldId)).toMatchObject([{ state: 'declared' }]);
    expect(hrOf(d, next.id)).toHaveLength(0);
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(oldId);
  });

  it.each([
    'title edit',
    'label edit',
    'owner note',
    'claimed run',
    'agent check',
    'work step',
    'other review item',
    'other link',
    'packet history',
  ] as const)('preserves a generated ticket after a %s', (change) => {
    const { sourceHr, oldId, oldHr, next } = generatedHome();
    if (change === 'title edit' || change === 'label edit') {
      const version = d.row<{ version: number }>(
        'SELECT version FROM items WHERE id=?',
        oldId,
      )!.version;
      owner(d, (w, s) =>
        s.items.update(w, {
          id: oldId,
          expected_version: version,
          ...(change === 'title edit' ? { title: 'Keep this ticket' } : { add_labels: ['keep'] }),
        }),
      );
    } else if (change === 'owner note') {
      const at = d.server.runtime.clock().toISOString();
      d.sql
        .prepare(
          `INSERT INTO owner_notes (id,item_id,text,created_at,updated_at)
          VALUES ('note_keep',?,'This ticket has independent work',?,?)`,
        )
        .run(oldId, at, at);
    } else if (change === 'claimed run') {
      const at = d.server.runtime.clock().toISOString();
      d.sql
        .prepare(
          `INSERT INTO runs
          (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
          VALUES ('run_keep',?,'codex',1,'open',?,'session',?,?)`,
        )
        .run(oldId, at, at, at);
    } else if (change === 'agent check') {
      owner(d, (w, s) =>
        s.checklist.setChecks(w, {
          id: oldId,
          mode: 'patch',
          checks: [{ text: 'Check independent work', provenance: 'agent' }],
        }),
      );
    } else if (change === 'work step') {
      owner(d, (w, s) =>
        s.checklist.setPlan(w, {
          id: oldId,
          mode: 'patch',
          steps: [{ text: 'Complete independent work' }],
        }),
      );
    } else if (change === 'other review item') {
      owner(d, (w, s) =>
        s.humanReview.declare(w, {
          id: oldId,
          items: ['Review the independent work.'],
        }),
      );
    } else if (change === 'other link') {
      const related = newTicket(d);
      owner(d, (w, s) =>
        s.links.link(w, {
          from: oldId,
          to: related.id,
          type: 'relates',
          reason: 'Independent work',
        }),
      );
    } else {
      const at = d.server.runtime.clock().toISOString();
      d.sql
        .prepare(
          `INSERT INTO packets
          (id,item_id,round,content_hash,created_by,state,created_at,updated_at)
          VALUES ('pkt_keep',?,1,'fixture','producer','withdrawn',?,?)`,
        )
        .run(oldId, at, at);
      d.sql
        .prepare(
          `INSERT INTO packet_items
          (id,packet_id,hr_item_id,text_snapshot,created_at,updated_at)
          VALUES ('pi_keep','pkt_keep',?,?,?,?)`,
        )
        .run(oldHr.id, oldHr.text, at, at);
    }
    rehome(sourceHr.id, next.id);
    expect(statusOf(d, oldId)?.status).toBe('inbox');
    expect(hrOf(d, oldId).some((row) => row.id === oldHr.id && row.state === 'declared')).toBe(
      false,
    );
    expect(hrOf(d, next.id)).toMatchObject([{ state: 'declared' }]);
  });

  it('preserves a generated ticket after its status changes', () => {
    const { sourceHr, oldId, next } = generatedHome();
    owner(d, (w, s) => s.items.setStatus(w, { id: oldId, status: 'planning' }));
    rehome(sourceHr.id, next.id);
    expect(statusOf(d, oldId)?.status).toBe('planning');
  });

  it('cancels the same untouched home when the first rehome was undone', () => {
    const { sourceHr, oldId, next } = generatedHome();
    const first = rehome(sourceHr.id, next.id);
    expect(statusOf(d, oldId)?.status).toBe('canceled');
    undo(d, first.mutation_id);
    expect(statusOf(d, oldId)?.status).toBe('inbox');
    expect(hrOf(d, oldId)).toMatchObject([{ state: 'declared' }]);
    const second = rehome(sourceHr.id, next.id);
    expect(statusOf(d, oldId)?.status).toBe('canceled');
    expect(hrOf(d, oldId)).toHaveLength(0);
    undo(d, second.mutation_id);
    rehome(sourceHr.id, next.id);
    expect(statusOf(d, oldId)?.status).toBe('canceled');
  });

  it('cancels after an added review item was undone', () => {
    const { sourceHr, oldId, next } = generatedHome();
    const added = owner(d, (w, s) =>
      s.humanReview.declare(w, { id: oldId, items: ['Accidental extra review'] }),
    );
    undo(d, added.mutation_id);
    expect(hrOf(d, oldId)).toHaveLength(1);
    rehome(sourceHr.id, next.id);
    expect(statusOf(d, oldId)?.status).toBe('canceled');
  });

  it('cancels after a rehome Undo and an added review item Undo', () => {
    const { sourceHr, oldId, next } = generatedHome();
    const first = rehome(sourceHr.id, next.id);
    undo(d, first.mutation_id);
    const added = owner(d, (w, s) =>
      s.humanReview.declare(w, { id: oldId, items: ['Accidental extra review'] }),
    );
    undo(d, added.mutation_id);
    expect(hrOf(d, oldId)).toHaveLength(1);
    rehome(sourceHr.id, next.id);
    expect(statusOf(d, oldId)?.status).toBe('canceled');
  });

  it('does not cancel an existing destination ticket when its moved copy leaves', () => {
    const source = newTicket(d);
    const first = newTicket(d);
    const next = newTicket(d);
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
    const before = statusOf(d, first.id)?.status;
    rehome(sourceHr!.id, next.id);
    expect(statusOf(d, first.id)?.status).toBe(before);
    expect(hrOf(d, first.id)).toHaveLength(0);
  });

  it('cancels each untouched generated home through repeated moves', () => {
    const { source, sourceHr, oldId } = generatedHome();
    const movedAgain = owner<{ id: string }>(d, (w, s) =>
      s.reviewDecisions.createFollowUp(w, {
        hr_item_id: sourceHr.id,
        replace_existing: true,
        move: { reason: 'Another home', destination: { create_ticket: true } },
      }),
    );
    const secondId = movedAgain.id;
    expect(statusOf(d, oldId)?.status).toBe('canceled');
    expect(statusOf(d, secondId)?.status).toBe('inbox');
    const movedThird = owner<{ id: string }>(d, (w, s) =>
      s.reviewDecisions.createFollowUp(w, {
        hr_item_id: sourceHr.id,
        replace_existing: true,
        move: { reason: 'Final home', destination: { create_ticket: true } },
      }),
    );
    expect(statusOf(d, secondId)?.status).toBe('canceled');
    expect(statusOf(d, movedThird.id)?.status).toBe('inbox');
    expect(hrList(d.server.runtime.db, source.id)[0]!.moved_to?.item_id).toBe(movedThird.id);
  });

  it('refuses a stale repeat without a second cancellation or copy', () => {
    const { sourceHr, oldId, next } = generatedHome();
    rehome(sourceHr.id, next.id);
    const before = d.row<{ n: number }>(
      "SELECT count(*) AS n FROM events WHERE item_id=? AND type='item.status_changed'",
      oldId,
    )!.n;
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.reviewDecisions.createFollowUp(w, {
          hr_item_id: sourceHr.id,
          replace_existing: true,
          move: { reason: 'Stale retry', destination: { item_id: next.id } },
        }),
      'conflict',
    );
    expect(refusal.message).toMatch(/already|choose a new home/i);
    expect(
      d.row<{ n: number }>(
        "SELECT count(*) AS n FROM events WHERE item_id=? AND type='item.status_changed'",
        oldId,
      )!.n,
    ).toBe(before);
    expect(hrOf(d, next.id)).toHaveLength(1);
  });
});
