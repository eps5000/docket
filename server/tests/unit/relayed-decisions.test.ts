import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderResult } from '@docket/shared';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import type { In } from '../../src/domain/contracts.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let agent: Actor;

beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
  agent = d.agent('codex');
});
afterEach(() => d.cleanup());

function publish(scope: { kind: 'project' | 'epic'; id?: string }, relayed = true) {
  return d.write(agent, (w, s) =>
    s.decisions.publish(w, {
      project: 'TST',
      scope,
      title: 'Keep the owner review',
      decision: 'Keep the owner review item until I approve it.',
      ...(relayed
        ? { provenance: 'relayed' as const, relayed_from: 'owner in chat, 2026-11-27' }
        : {}),
    }),
  );
}

describe('relayed owner instructions', () => {
  it('requires a nonempty source of at most 200 characters and rejects it on agent records', () => {
    const base = {
      project: 'TST',
      scope: { kind: 'project' as const },
      title: 'Instruction',
      decision: 'Keep it.',
    };
    for (const relayed_from of [undefined, '', ' '.repeat(4), 'x'.repeat(201)]) {
      const err = d.fails(
        agent,
        (w, s) => s.decisions.publish(w, { ...base, provenance: 'relayed', relayed_from }),
        'validation',
      );
      expect(err.message).toContain('relayed_from');
    }
    d.fails(
      agent,
      (w, s) => s.decisions.publish(w, { ...base, relayed_from: 'chat' }),
      'validation',
    );
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM decision_records').n).toBe(0);
  });

  it('shows an epic relay to the owner, marks both agent reads, and clears on confirmation', () => {
    const epic = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Epic',
        title: 'Epic',
        priority: 2,
        status: 'planning',
      }),
    ).id;
    publish({ kind: 'epic', id: epic }, false);
    expect(
      d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'TST' } as never).project_decisions,
    ).toEqual([]);
    const rec = publish({ kind: 'epic', id: epic });
    expect(rec).toMatchObject({
      provenance: 'relayed',
      relayed_from: 'owner in chat, 2026-11-27',
      authority: 'agent',
    });
    const cards = d.services.views.needsYou(d.read(OWNER_ACTOR), {
      scope: 'TST',
    } as never).project_decisions!;
    expect(cards.map((x) => x.id)).toEqual([rec.id]);
    d.fails(
      OWNER_ACTOR,
      (w, s) => s.decisions.acknowledge(w, { decision_ids: [rec.id] }),
      'conflict',
    );
    const listed = d.services.decisions.list(d.read(agent), {
      project: 'TST',
      in_scope_of: epic,
      include_inactive: false,
      limit: 25,
    }).items;
    const context = d.services.context.getContext(d.read(agent), { id: epic, budget: 'medium' });
    expect(renderResult('list_decisions', { items: listed, next_cursor: null })).toContain(
      '(relayed, unconfirmed)',
    );
    expect(renderResult('get_context', { context })).toContain('(relayed, unconfirmed)');
    const confirmed = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.confirm(w, { decision_id: rec.id }),
    );
    expect(confirmed).toMatchObject({ authority: 'owner', confirmed_at: expect.any(String) });
    expect(
      d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'TST' } as never).project_decisions,
    ).toEqual([]);
    const after = d.services.decisions.list(d.read(agent), {
      project: 'TST',
      in_scope_of: epic,
      include_inactive: false,
      limit: 25,
    }).items;
    expect(renderResult('list_decisions', { items: after, next_cursor: null })).not.toContain(
      '(relayed, unconfirmed)',
    );
  });

  it('adds a digest reminder after 24 hours and clears it on confirm', () => {
    const rec = publish({ kind: 'project' });
    const digest = () => d.services.digest.get(d.read(agent), { project: 'TST' });
    expect(digest().owner.rows.some((x) => x.kind === 'relayed_decision')).toBe(false);
    d.clock.advance(24 * 60 * 60 * 1000 + 1);
    expect(digest().owner.rows).toContainEqual({
      kind: 'relayed_decision',
      item_id: null,
      text: 'Relayed instruction waiting for your confirmation: Keep the owner review',
    });
    d.write(OWNER_ACTOR, (w, s) => s.decisions.confirm(w, { decision_id: rec.id }));
    expect(digest().owner.rows.some((x) => x.kind === 'relayed_decision')).toBe(false);
  });

  it('a relay cited in move_to_check still leaves the review item for the owner', () => {
    const item = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Review boundary',
        priority: 2,
        status: 'planning',
      }),
    ).id;
    const [review] = d.write(OWNER_ACTOR, (w, s) =>
      s.humanReview.declare(w, {
        id: item,
        items: ['Owner accepts the review boundary.'],
      }),
    );
    const relay = publish({ kind: 'project' });
    d.write(agent, (w, s) =>
      s.humanReview.update(w, {
        id: item,
        hr_item_id: review!.id,
        expected_version: review!.version,
        move_to_check: {
          check: 'Agent checks the boundary.',
          reason: `Owner instruction ${relay.id}`,
        },
      } as In<'update_human_review'>),
    );
    expect(
      d.row<{ n: number }>('SELECT count(*) AS n FROM hr_items WHERE id = ?', review!.id).n,
    ).toBe(1);
    expect(
      d.row<{ state: string }>('SELECT state FROM review_moves WHERE hr_item_id = ?', review!.id)
        .state,
    ).toBe('pending');
    expect(
      d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'TST' } as never).review_moves,
    ).toHaveLength(1);
  });
});
