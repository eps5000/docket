import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownerNeedsYouCount } from '@docket/shared';
import { OWNER_ACTOR, type WriteContext } from '../../src/domain/write.js';
import { questionSuccessorCandidates } from '../../src/domain/messages.js';
import { routeNeedsYou } from '../../src/domain/needs-you-routing.js';
import { undoMutation } from '../../src/domain/undo.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { askForm } from '../helpers.js';
import type { In, LiveQuestionSession } from '../../src/domain/contracts.js';

let d: Domain;
beforeEach(() => {
  d = startDomain();
});
afterEach(() => d.cleanup());

const sessions = (active = true): LiveQuestionSession[] => [
  {
    session_id: 'private-successor-session',
    client: 'codex',
    started_at: '2026-12-02T09:00:00.000Z',
    stream_open: active,
  },
];
const ask = () => {
  const { question_id } = d.write(d.agent('claude'), (w, s) =>
    s.messages.askOwner(w, {
      id: 'RCP-17',
      ...askForm('Which basis?'),
    }),
  ) as { question_id: string };
  d.write(OWNER_ACTOR, (w, s) =>
    s.messages.answer(w, {
      id: 'RCP-17',
      question_id,
      text: 'Per serving.',
    }),
  );
  return question_id;
};
const review = (question_id: string) =>
  d.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'test', args: {} },
    (w: WriteContext) =>
      d.services.messages.reviewQuestionSuccessor(w, {
        question_id,
        session_id: sessions()[0]!.session_id,
        client: 'codex',
        isSessionActive: (id) => id === sessions()[0]!.session_id,
      }),
  );
const getItem = (actor = d.agent('codex', { session_id: sessions()[0]!.session_id })) => {
  const r = d.read(actor);
  const out = d.services.items.get(r, { id: 'RCP-17' } as In<'get_item'>);
  if (out.delivery) d.services.messages.markDelivered(r, out.delivery);
  return out.item;
};

describe('lost no-claim question successor', () => {
  it('lists only live candidates under opaque handles and routes owner work only while actionable', () => {
    const q = ask();
    const empty = questionSuccessorCandidates(d.server.runtime.db, q, []);
    expect(empty.status).toBe('lost');
    expect(empty.candidates).toEqual([]);
    const view = d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' } as never);
    expect(view.handled_by_others).toContainEqual(
      expect.objectContaining({
        id: 'ticket:RCP-17',
        resolver: 'coordinator',
      }),
    );
    const collision = routeNeedsYou(
      {
        ...view,
        for_you_now: [
          {
            kind: 'packet',
            item_id: 'RCP-17',
            title: 'Recipe cards',
            project: 'RCP',
            packet_id: 'packet_1',
            round: 1,
            to_verify: 0,
            estimate: '10 min',
            stale: true,
            built_from_commit: 'old',
            submitted_at: d.clock.now().toISOString(),
            packet_version: 1,
            judgments: [],
          },
        ],
      },
      d.server.runtime.db,
      'all',
      d.clock.now().toISOString(),
      null,
      [],
    );
    expect(collision.handled_by_others).toContainEqual(
      expect.objectContaining({
        id: 'ticket:RCP-17',
        resolver: 'coordinator',
        reason: expect.stringContaining('no live successor'),
      }),
    );

    const live = sessions();
    const candidates = questionSuccessorCandidates(d.server.runtime.db, q, live);
    expect(candidates.candidates).toEqual([
      expect.objectContaining({
        client: 'codex',
        label: 'Unclaimed session',
        item_id: null,
        connected_since: live[0]!.started_at,
      }),
    ]);
    expect(JSON.stringify(candidates)).not.toContain(live[0]!.session_id);
    expect(questionSuccessorCandidates(d.server.runtime.db, q, sessions(false)).candidates).toEqual(
      [],
    );
    const activeRun = d.row<{ id: string; item_id: string }>(
      "SELECT id, item_id FROM runs WHERE state IN ('open', 'needs_input', 'parked') LIMIT 1",
    );
    d.sql
      .prepare('UPDATE runs SET session_id = ?, client = ?, label = ? WHERE id = ?')
      .run(live[0]!.session_id, 'codex', 'successor agent', activeRun.id);
    expect(questionSuccessorCandidates(d.server.runtime.db, q, live).candidates[0]).toMatchObject({
      label: 'successor agent',
      item_id: activeRun.item_id,
    });
    const routed = routeNeedsYou(
      view,
      d.server.runtime.db,
      'all',
      d.clock.now().toISOString(),
      null,
      live,
    );
    expect(routed.owner_actions).toContainEqual(
      expect.objectContaining({
        id: 'ticket:RCP-17',
        kind: 'question',
        sources: [q],
      }),
    );
    expect(routed.handled_by_others).not.toContainEqual(
      expect.objectContaining({ id: 'ticket:RCP-17' }),
    );
    expect(JSON.stringify(routed)).not.toContain(live[0]!.session_id);
    expect(ownerNeedsYouCount({ ...view, ...routed })).toBe(routed.owner_actions!.length);
  });

  it('undoes before delivery, re-picks, then delivers once only to the chosen session', () => {
    const q = ask();
    const first = review(q);
    expect(questionSuccessorCandidates(d.server.runtime.db, q, sessions()).status).toBe(
      'successor_live',
    );
    undoMutation(d.server.runtime.write, first.mutation_id);
    expect(questionSuccessorCandidates(d.server.runtime.db, q, sessions()).status).toBe('lost');
    expect(
      getItem(d.agent('claude', { session_id: 'unrelated-session' })).open_question?.answer,
    ).toBeNull();
    const second = review(q);
    expect(getItem().open_question?.answer).toBe('Per serving.');
    expect(getItem().open_question).toBeNull();
    expect(getItem(d.agent('claude')).open_question).toBeNull();
    expect(questionSuccessorCandidates(d.server.runtime.db, q, sessions()).status).toBe(
      'delivered',
    );
    expect(() => undoMutation(d.server.runtime.write, second.mutation_id)).toThrow(/already read/);
  });

  it('refuses stale review when the asker returns, answer is delivered, or undo is late', () => {
    const q = ask();
    const asking = [{ ...sessions()[0]!, session_id: 'sess-claude', client: 'claude' }];
    expect(questionSuccessorCandidates(d.server.runtime.db, q, asking).status).toBe('asker_live');
    expect(questionSuccessorCandidates(d.server.runtime.db, q, asking).candidates).toEqual([]);
    const mutation = review(q);
    d.clock.advance(61_000);
    expect(() => undoMutation(d.server.runtime.write, mutation.mutation_id)).toThrow(/60 seconds/);
  });
});
