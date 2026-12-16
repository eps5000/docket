import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownerNeedsYouCount } from '@docket/shared';
import { OWNER_ACTOR, type WriteContext } from '../../src/domain/write.js';
import { canDeliverAnswer, questionSuccessorCandidates } from '../../src/domain/messages.js';
import { routeNeedsYou } from '../../src/domain/needs-you-routing.js';
import { undoMutation } from '../../src/domain/undo.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { askForm } from '../helpers.js';
import type { In, LiveQuestionSession } from '../../src/domain/contracts.js';
import { asRead } from '../integration/harness.js';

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
    s.messages.answer(
      w,
      asRead(w.db.sqlite, {
        id: 'RCP-17',
        question_id,
        text: 'Per serving.',
      }),
    ),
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
  it('protects recent session activity without a stream for the configured live window', () => {
    const q = ask();
    const successor = d.agent('codex', { session_id: 'sess-new-producer' });
    const run = d.write(successor, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'new producer' }),
    ).run_id;
    const bound = d.row<{
      run_id: null;
      asked_by: string;
      asking_session_id: string;
      asking_client: string;
    }>('SELECT run_id, asked_by, asking_session_id, asking_client FROM questions WHERE id = ?', q);
    const actor = { ...successor, run_id: run };
    const recentlyActive: LiveQuestionSession[] = [
      {
        session_id: bound.asking_session_id,
        client: bound.asking_client,
        started_at: d.clock.now().toISOString(),
        last_seen_at: d.clock.now().toISOString(),
        stream_open: false,
      },
    ];
    const now = d.clock.now().toISOString();
    expect(questionSuccessorCandidates(d.server.runtime.db, q, recentlyActive, now).status).toBe(
      'asker_live',
    );
    expect(
      canDeliverAnswer(
        d.server.runtime.db,
        actor,
        { ...bound, item_id: 'RCP-17' },
        undefined,
        now,
        recentlyActive[0],
        120_000,
      ),
    ).toBe(false);
    d.clock.advance(120_001);
    const later = d.clock.now().toISOString();
    expect(questionSuccessorCandidates(d.server.runtime.db, q, recentlyActive, later).status).toBe(
      'routed_to_lead',
    );
    expect(
      canDeliverAnswer(
        d.server.runtime.db,
        actor,
        { ...bound, item_id: 'RCP-17' },
        undefined,
        later,
        recentlyActive[0],
        120_000,
      ),
    ).toBe(true);
    recentlyActive[0]!.stream_open = true;
    expect(
      canDeliverAnswer(
        d.server.runtime.db,
        actor,
        { ...bound, item_id: 'RCP-17' },
        undefined,
        later,
        recentlyActive[0],
        120_000,
      ),
    ).toBe(false);
  });

  it('routes a current item lead without an owner choice, even with an open stream', () => {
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
    expect(candidates.candidates).toEqual([]); // A live but unclaimed stream is not a safe destination.
    expect(JSON.stringify(candidates)).not.toContain(live[0]!.session_id);
    expect(questionSuccessorCandidates(d.server.runtime.db, q, sessions(false)).candidates).toEqual(
      [],
    );
    const activeRun = d.row<{ id: string; item_id: string }>(
      "SELECT id, item_id FROM runs WHERE state IN ('open', 'needs_input', 'parked') LIMIT 1",
    );
    d.sql
      .prepare(
        'UPDATE runs SET session_id = ?, client = ?, label = ?, item_id = ?, workspace = ? WHERE id = ?',
      )
      .run(
        live[0]!.session_id,
        'codex',
        'successor agent',
        'RCP-17',
        JSON.stringify({ path: '/worktrees/recipe-successor' }),
        activeRun.id,
      );
    expect(
      questionSuccessorCandidates(d.server.runtime.db, q, live, d.clock.now().toISOString()),
    ).toMatchObject({
      status: 'routed_to_lead',
      note: expect.stringContaining(activeRun.id),
      candidates: [],
    });
    const routed = routeNeedsYou(
      view,
      d.server.runtime.db,
      'all',
      d.clock.now().toISOString(),
      null,
      live,
    );
    expect(routed.owner_actions).not.toContainEqual(
      expect.objectContaining({ id: 'ticket:RCP-17' }),
    );
    expect(routed.handled_by_others).not.toContainEqual(
      expect.objectContaining({ id: 'ticket:RCP-17' }),
    );
    expect(JSON.stringify(routed)).not.toContain(live[0]!.session_id);
    expect(ownerNeedsYouCount({ ...view, ...routed })).toBe(routed.owner_actions!.length);
  });

  it('undoes before delivery, re-picks, then delivers once only to the chosen session', () => {
    const q = ask();
    d.write(d.agent('codex', { session_id: sessions()[0]!.session_id }), (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'chosen lead',
        workspace: { path: '/worktrees/chosen', branch: 'chosen' },
      }),
    );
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

  it('withholds a reviewed no-claim answer when the chosen session loses its related claim', () => {
    const q = ask();
    const chosen = d.agent('codex', { session_id: sessions()[0]!.session_id });
    d.write(chosen, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'chosen lead',
        workspace: { path: '/worktrees/chosen', branch: 'chosen' },
      }),
    );
    review(q);
    const related = d.sql
      .prepare(
        "SELECT id, item_id FROM runs WHERE session_id = ? AND item_id IN ('RCP-17', 'RCP-1')",
      )
      .all(chosen.session_id) as { id: string; item_id: string }[];
    expect(related.length).toBeGreaterThan(0);
    const other = d.row<{ id: string }>("SELECT id FROM items WHERE project_key <> 'RCP' LIMIT 1");
    d.sql.prepare('UPDATE runs SET item_id = ? WHERE id = ?').run(other.id, related[0]!.id);
    for (const run of related.slice(1))
      d.sql.prepare('UPDATE runs SET session_id = ? WHERE id = ?').run('different-session', run.id);
    expect(questionSuccessorCandidates(d.server.runtime.db, q, sessions()).status).toBe('lost');
    expect(getItem(chosen).open_question?.answer).toBeNull();
    d.sql
      .prepare('UPDATE runs SET item_id = ? WHERE id = ?')
      .run(related[0]!.item_id, related[0]!.id);
    for (const run of related.slice(1))
      d.sql.prepare('UPDATE runs SET session_id = ? WHERE id = ?').run(chosen.session_id, run.id);
    for (const run of related)
      d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(run.id);
    expect(questionSuccessorCandidates(d.server.runtime.db, q, sessions()).status).toBe('lost');
    expect(getItem(chosen).open_question?.answer).toBeNull();
    for (const run of related)
      d.sql.prepare("UPDATE runs SET state = 'open' WHERE id = ?").run(run.id);
    expect(getItem(chosen).open_question?.answer).toBe('Per serving.');
  });

  it('routes the item lead before considering a related epic lead for owner review', () => {
    const q = ask();
    const itemLead = d.agent('codex', { session_id: 'sess-item-lead' });
    const itemRun = d.write(itemLead, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'builder',
        workspace: { path: '/worktrees/builder', branch: 'builder' },
      }),
    ).run_id;
    const epic = d.row<{ epic_id: string }>('SELECT epic_id FROM items WHERE id = ?', 'RCP-17');
    const producerRun = d.row<{ id: string }>(
      "SELECT id FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ('open', 'needs_input')",
      epic.epic_id,
    );
    d.sql
      .prepare(
        'UPDATE runs SET session_id = ?, client = ?, label = ?, orchestrator = ? WHERE id = ?',
      )
      .run(
        'sess-producer-lead',
        'claude',
        'producer',
        JSON.stringify({ dispatch_id: 'ctx_producer' }),
        producerRun.id,
      );
    const live: LiveQuestionSession[] = [
      {
        session_id: 'sess-unrelated',
        client: 'other',
        started_at: '2026-12-02T08:00:00.000Z',
        stream_open: true,
      },
      {
        session_id: 'sess-producer-lead',
        client: 'claude',
        started_at: '2026-12-02T08:01:00.000Z',
        stream_open: true,
      },
      {
        session_id: 'sess-item-lead',
        client: 'codex',
        started_at: '2026-12-02T08:02:00.000Z',
        stream_open: true,
      },
    ];
    expect(
      questionSuccessorCandidates(d.server.runtime.db, q, live, d.clock.now().toISOString()),
    ).toMatchObject({
      status: 'routed_to_lead',
      note: expect.stringContaining(itemRun),
      candidates: [],
    });
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(itemRun);
    const candidates = questionSuccessorCandidates(
      d.server.runtime.db,
      q,
      live,
      d.clock.now().toISOString(),
    ).candidates;
    expect(candidates.map((candidate) => [candidate.run_id, candidate.recommended])).toEqual([
      [producerRun.id, true],
    ]);
    expect(candidates[0]!.location).toBe('dispatch ctx_producer');
    expect(JSON.stringify(candidates)).not.toContain('sess-unrelated');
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

  it('routes a taken-over run answer only to the recorded taker, not a later claimant', () => {
    const oldActor = d.agent('claude');
    const oldRun = d.write(oldActor, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'old lead',
        workspace: { path: '/worktrees/old', branch: 'old' },
      }),
    ).run_id;
    const asker = d.agent('claude', { run_id: oldRun });
    const { question_id } = d.write(asker, (w, s) =>
      s.messages.askOwner(w, {
        id: 'RCP-17',
        ...askForm('Which basis?'),
        run_id: oldRun,
      }),
    ) as { question_id: string };
    d.write(OWNER_ACTOR, (w, s) =>
      s.messages.answer(
        w,
        asRead(w.db.sqlite, {
          id: 'RCP-17',
          question_id,
          text: 'Per serving.',
        }),
      ),
    );
    const epic = d.row<{ epic_id: string }>('SELECT epic_id FROM items WHERE id = ?', 'RCP-17');
    const producerRun = d.row<{ id: string }>(
      "SELECT id FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ('open', 'needs_input')",
      epic.epic_id,
    );
    d.sql
      .prepare('UPDATE runs SET session_id = ?, client = ? WHERE id = ?')
      .run('sess-producer', 'codex', producerRun.id);
    d.write(OWNER_ACTOR, (w) => {
      w.update('runs', oldRun, { state: 'interrupted', end_reason: 'released' });
      w.event({
        type: 'claim.released',
        summary: 'Recorded takeover',
        item_id: 'RCP-17',
        project_key: 'RCP',
        data: { run_id: oldRun, takeover: true, by_run_id: producerRun.id },
      });
    });
    const newActor = d.agent('codex');
    const newRun = d.write(newActor, (w, s) =>
      s.runs.claim(w, {
        id: 'RCP-17',
        agent_label: 'new lead',
        workspace: { path: '/worktrees/new', branch: 'new' },
      }),
    ).run_id;
    expect(
      questionSuccessorCandidates(d.server.runtime.db, question_id, [], d.clock.now().toISOString())
        .status,
    ).toBe('routed_to_lead');
    expect(
      questionSuccessorCandidates(d.server.runtime.db, question_id, [], d.clock.now().toISOString())
        .note,
    ).toContain(producerRun.id);
    expect(getItem(d.agent('claude', { run_id: oldRun })).open_question?.answer).toBeNull();
    expect(getItem(d.agent('codex', { run_id: newRun })).open_question?.answer).toBeNull();
    expect(
      getItem(d.agent('codex', { run_id: producerRun.id, session_id: 'sess-producer' }))
        .open_question?.answer,
    ).toBe('Per serving.');
    expect(
      getItem(d.agent('codex', { run_id: producerRun.id, session_id: 'sess-producer' }))
        .open_question,
    ).toBeNull();
  });
});
