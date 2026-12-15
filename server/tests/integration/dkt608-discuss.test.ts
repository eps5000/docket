/**
 * *Let's discuss* (DKT-608, epic DKT-306; FR-009, FR-028, FR-029): the owner
 * can discuss a question, outcomes or a planning approval instead of answering.
 * The request stops counting but still holds its work, the agent is told what
 * the owner wrote, and only an answer, a replacement that lists what was agreed
 * or a withdrawal with a reason ends it. After a quiet day the producer gets a
 * problem. All content is synthetic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { renderItem, type AgentQuestion } from '@docket/shared';
import type { In, Services } from '../../src/domain/contracts.js';
import { waitForCondition } from '../../src/domain/conditional-wait.js';
import { holding } from '../../src/domain/questions/state.js';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let producer: Actor;
let lead: Actor;
afterEach(() => d.cleanup());

const DAY = 24 * 60 * 60_000;
const WORDS = 'I want to talk about who owns a shared list first.';

const claim = (actor: Actor, id: string) => {
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id, agent_label: actor.label } as In<'claim_lead'>),
  );
  return { ...actor, run_id };
};
const start = (several: 'on' | 'off' = 'on') => {
  d = startDomain({ env: { DOCKET_SEVERAL_QUESTIONS: several } });
  producer = claim(d.agent('codex', { label: 'producer' }), 'RCP-1');
  lead = claim(d.agent('claude', { label: 'implementer' }), 'RCP-17');
};
const ask = (by: Actor, id: string, text: string, more: Record<string, unknown> = {}) =>
  (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        reach: id === 'RCP-1' ? 'epic' : 'ticket',
        run_id: by.run_id!,
        ...more,
      }),
    ) as { question_id: string }
  ).question_id;
const owner = <T>(fn: (w: WriteContext, s: Services) => T) => d.write(OWNER_ACTOR, fn);
const version = (id: string) =>
  d.row<{ revision: number }>('SELECT revision FROM questions WHERE id = ?', id).revision;
const discuss = (id: string, text?: string) =>
  owner((w, s) =>
    s.questions.discuss(w, {
      request: { kind: 'question', id },
      expected_version: version(id),
      ...(text === undefined ? {} : { text }),
    }),
  );
const answer = (id: string, option = 'Per serving') =>
  owner((w, s) =>
    s.questions.answer(w, { question_id: id, expected_version: version(id), option }),
  );
const stored = (id: string) =>
  d.row<{
    discussion_at: string | null;
    discussion_text: string | null;
    answered_at: string | null;
    withdrawn_at: string | null;
  }>(
    'SELECT discussion_at, discussion_text, answered_at, withdrawn_at FROM questions WHERE id = ?',
    id,
  );
const runState = (by: Actor) =>
  d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', by.run_id).state;
const events = (type: string) =>
  d.rows<{ actor_kind: string; summary: string; data: string }>(
    'SELECT actor_kind, summary, data FROM events WHERE type = ? ORDER BY seq',
    type,
  );
/** What one agent's `get_context` shows of the item's questions. */
const shown = (by: Actor, id = 'RCP-17'): AgentQuestion[] => {
  const { item } = d.services.context.getContext(d.read(by), { id, budget: 'small' });
  return [...(item.questions ?? []), ...(item.open_question ? [item.open_question] : [])];
};
const needsYou = () => d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' });
/** Quiet discussions: the agents' problems first, then those that reached the owner. */
const quiet = (where: 'agent_problems' | 'problems' = 'agent_problems') =>
  (needsYou()[where] ?? []).filter((p) => p.kind === 'discussion_quiet');

describe("Let's discuss on a question", () => {
  it('shows it in discussion, stops counting it, and still holds its work', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    expect(runState(lead)).toBe('needs_input');
    const set = discuss(q, WORDS);
    const entry = set.questions.find((x) => x.id === q)!;
    expect(entry.state).toBe('discussion');
    // No chat of the epic's lead in Docket: the owner isn't sent to one.
    expect(entry.discussion).toEqual({
      started_at: d.clock.now().toISOString(),
      text: WORDS,
      chat: false,
    });
    // Talking is no answer: nothing to discuss twice, and the answer can still be given.
    expect(entry.can).toMatchObject({ answer: true, discuss: false });
    expect(stored(q)).toMatchObject({ answered_at: null, withdrawn_at: null });
    // It isn't counted, but it is listed apart and still holds the ticket.
    const view = needsYou();
    expect(view.for_you_now.some((r) => r.kind === 'question' && r.question_id === q)).toBe(false);
    const group = view.question_groups?.find((g) => g.item_id === 'RCP-1');
    expect(group?.discussion.map((x) => x.id)).toEqual([q]);
    // An epic's entry: Needs you offers its chat tab (DKT-608).
    expect(group?.epic).toBe(true);
    expect(group?.needed).toEqual([]);
    expect(holding(d.read(), 'RCP-17').map((h) => h.question.id)).toEqual([q]);
    // The agent isn't waiting for an answer any more: it has to talk.
    expect(runState(lead)).toBe('open');
    expect(events('question.discussion_started')).toEqual([
      expect.objectContaining({ actor_kind: 'owner' }),
    ]);
  });

  it('works without text', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    const entry = discuss(q).questions.find((x) => x.id === q)!;
    expect(entry.state).toBe('discussion');
    expect(entry.discussion?.text).toBeNull();
  });

  it('is offered only where an agent can ask again: not on Docket’s own questions or when settled', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    const set = d.services.questions.set(d.read(OWNER_ACTOR), { item_id: 'RCP-17' });
    expect(set.can.discuss).toBe(true);
    expect(set.questions.find((x) => x.id === q)!.can.discuss).toBe(true);
    answer(q);
    const refused = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.questions.discuss(w, {
          request: { kind: 'question', id: q },
          expected_version: version(q),
        }),
      'conflict',
    );
    expect(refused.message).toContain('answered');
  });

  it('refuses a second discussion of the same question and an out-of-date window', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    const before = version(q);
    discuss(q, WORDS);
    d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.questions.discuss(w, { request: { kind: 'question', id: q }, expected_version: before }),
      'conflict',
    );
    const again = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.questions.discuss(w, {
          request: { kind: 'question', id: q },
          expected_version: version(q),
        }),
      'conflict',
    );
    expect(again.message).toContain('already');
    expect(events('question.discussion_started')).toHaveLength(1);
  });

  it('can’t be taken back with Undo: only an answer, a new question or a withdrawal ends it', async () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    const res = await d.server.request('/api/questions/discuss', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ request: { kind: 'question', id: q }, expected_version: version(q) }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const { mutation_id } = (await res.json()) as { mutation_id: string };
    const undo = await d.server.request(`/api/mutations/${mutation_id}/undo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(undo.status).not.toBe(200);
    expect(stored(q).discussion_at).not.toBeNull();
  });
});

describe('the agent is told what the owner wrote', () => {
  it('in its reads, the text only for an agent that may read the question, also in text', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    ask(lead, 'RCP-17', 'Which list opens first?');
    discuss(q, WORDS);
    const mine = shown(lead).find((x) => x.id === q)!;
    expect(mine.state).toBe('discussion');
    expect(mine.discussion).toEqual({ started_at: expect.any(String), text: WORDS });
    // Another agent sees that it is discussed, not what the owner wrote to the asker.
    const other = shown(producer).find((x) => x.id === q)!;
    expect(other.state).toBe('discussion');
    expect(other.discussion?.text ?? null).toBeNull();
    // A text-only client gets the words too.
    const { item } = d.services.items.get(d.read(lead), { id: 'RCP-17' } as never) as never as {
      item: Parameters<typeof renderItem>[0];
    };
    expect(renderItem(item, { now: d.clock.now() } as never)).toContain(WORDS);
  });

  it('follows a takeover: the next lead reads the words', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    discuss(q, WORDS);
    d.write(lead, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Handing over.' } as never),
    );
    const next = claim(d.agent('codex', { label: 'next-implementer' }), 'RCP-17');
    expect(shown(next).find((x) => x.id === q)?.discussion?.text).toBe(WORDS);
  });

  it('a wait on the question or the item ends when the discussion starts, once', async () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    const runtime = d.server.runtime;
    const named = waitForCondition(runtime, { until_decision: 'RCP-17', decision_ref: q }, 5_000);
    const item = waitForCondition(runtime, { until_decision: 'RCP-17' }, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    discuss(q, WORDS);
    await expect(named).resolves.toMatchObject({ condition_status: 'changed' });
    await expect(item).resolves.toMatchObject({ condition_status: 'changed' });
  });

  it('wakes the epic’s chat when its agent leads in Docket, without the owner’s words, and says the talk is there', () => {
    start();
    const sql = d.server.runtime.db.sqlite;
    sql
      .prepare(
        "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
      )
      .run(d.clock.now().toISOString(), d.clock.now().toISOString());
    // The epic's lead runs in this chat: its turn used the lead's own MCP session.
    const { session_id } = d.row<{ session_id: string }>(
      'SELECT session_id FROM runs WHERE id = ?',
      producer.run_id,
    );
    sql
      .prepare(
        "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_producer','ch_e_RCP-1','[]','codex','done',?)",
      )
      .run(session_id);
    const q = ask(producer, 'RCP-1', 'Who may change a shared list?');
    const set = discuss(q, WORDS);
    expect(set.questions.find((x) => x.id === q)?.discussion?.chat).toBe(true);
    const wakes = d.rows<{ event_type: string; reason: string }>(
      "SELECT event_type, reason FROM chat_wakes WHERE chat_id = 'ch_e_RCP-1'",
    );
    expect(wakes.map((x) => x.event_type)).toEqual(['question.discussion_started']);
    expect(wakes[0]!.reason).not.toContain(WORDS);
  });
});

describe('how a discussion ends', () => {
  it('by an answer, and Undo of that answer brings the discussion back', async () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    discuss(q, WORDS);
    answer(q);
    expect(stored(q).discussion_at).toBeNull();
    expect(holding(d.read(), 'RCP-17')).toEqual([]);
    const { mutation_id } = d.row<{ mutation_id: string }>(
      "SELECT mutation_id FROM events WHERE type = 'question.answered' ORDER BY seq DESC LIMIT 1",
    );
    const undo = await d.server.request(`/api/mutations/${mutation_id}/undo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(undo.status, await undo.clone().text()).toBe(200);
    expect(stored(q).discussion_at).not.toBeNull();
  });

  it('by a replacement, which must list what was agreed; the history shows it', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    discuss(q, WORDS);
    const refused = d.fails(
      lead,
      (w, s) =>
        s.messages.askOwner(w, {
          id: 'RCP-17',
          ...askForm('Who may hand a shared list on?'),
          reach: 'ticket',
          run_id: lead.run_id!,
          replaces: q,
        }),
      'validation',
    );
    expect(refused.message).toContain('agreed');
    expect(stored(q)).toMatchObject({ withdrawn_at: null });
    const agreed = [
      'Nobody becomes the owner without being told.',
      'The new owner can pass it on.',
    ];
    const next = ask(lead, 'RCP-17', 'Who may hand a shared list on?', { replaces: q, agreed });
    expect(stored(q).withdrawn_at).not.toBeNull();
    expect(stored(q).discussion_at).toBeNull();
    const set = d.services.questions.set(d.read(OWNER_ACTOR), { item_id: 'RCP-17' });
    expect(set.questions.find((x) => x.id === next)).toMatchObject({ agreed, replaces: q });
    const [withdrawal] = events('question.withdrawn');
    expect(withdrawal!.summary).toContain(agreed[0]);
    expect(JSON.parse(withdrawal!.data)).toMatchObject({ agreed });
  });

  it('by a withdrawal with a reason', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    discuss(q, WORDS);
    d.write(lead, (w, s) =>
      s.messages.withdraw(w, {
        question_id: q,
        reason: 'We settled it in the talk: lists keep their maker.',
        run_id: lead.run_id!,
      } as never),
    );
    expect(stored(q)).toMatchObject({ discussion_at: null });
    expect(stored(q).withdrawn_at).not.toBeNull();
  });

  it('by nothing else: chat messages, time and another question leave it open and holding', () => {
    start();
    const q = ask(producer, 'RCP-1', 'Who may change a shared list?');
    discuss(q, WORDS);
    owner((w, s) => s.chats.send(w, 'ch_e_RCP-1', 'Yes, go ahead with that.', 0));
    ask(producer, 'RCP-1', 'Which list opens first?');
    d.clock.advance(3 * DAY);
    expect(stored(q)).toMatchObject({ answered_at: null, withdrawn_at: null });
    expect(stored(q).discussion_at).not.toBeNull();
    expect(holding(d.read(), 'RCP-1').map((h) => h.question.id)).toContain(q);
  });
});

describe('a quiet discussion', () => {
  it('becomes a problem for the producer after a day, naming the question, until it ends', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    discuss(q, WORDS);
    d.clock.advance(DAY - 60_000);
    expect(quiet()).toEqual([]);
    d.clock.advance(60_000);
    const [problem] = quiet();
    expect(problem).toMatchObject({
      id: `discussion_quiet:${q}`,
      item_id: 'RCP-17',
      run_id: lead.run_id,
    });
    expect(problem!.reason).toContain('Who may change a shared list?');
    expect(problem!.explanation?.who).toBe('agent');
    // It wakes the producer's chat like the producer's other problems.
    expect(
      d.services.views.producerProblems(d.read(), 'RCP', ['RCP-1']).problems.map((p) => p.id),
    ).toContain(`discussion_quiet:${q}`);
    const routed = () =>
      needsYou().handled_by_others?.find((x) => x.id === `problem:discussion_quiet:${q}`);
    expect(routed()).toMatchObject({ resolver: 'producer', escalated: false });
    // Then it goes the way of any problem nobody fixes: the coordinator after a day more.
    d.clock.advance(DAY);
    expect(routed()).toMatchObject({ resolver: 'coordinator', escalated: true });
    answer(q);
    expect([...quiet(), ...quiet('problems')]).toEqual([]);
    expect(routed()).toBeUndefined();
  });
});

describe('outcomes and a planning approval', () => {
  const planning = (option: string, more: Record<string, unknown>) => ({
    ...askForm('Do you agree?'),
    options: [
      {
        label: option,
        description: 'Agree.',
        consequences: 'Planning goes on.',
        recommended: true,
      },
      { label: 'Request changes', description: 'Not yet.', consequences: 'It goes back.' },
    ],
    reach: 'epic' as const,
    ...more,
  });
  const facts = (id: string) =>
    computeFacts(d.server.runtime.db, id, d.clock.now().toISOString()) as unknown as Record<
      string,
      unknown
    >;
  /** An epic in Planning whose planner asked for its outcomes, then, when asked, its approval. */
  function planned(kind: 'confirm_outcomes' | 'approve_planning_set') {
    const { id } = d.write(producer, (w, s) =>
      s.items.create(w, {
        project: 'RCP',
        type: 'Epic',
        title: 'Synthetic planning',
        status: 'planning',
        outcome_md: 'Ship the board.',
        acceptance: ['The plan is approved.'],
      } as never),
    );
    const planner = claim(d.agent('codex', { label: 'planner' }), id);
    const request = (option: string, form: object) =>
      (
        d.write(planner, (w, s) =>
          s.messages.askOwner(w, { id, run_id: planner.run_id!, ...planning(option, { form }) }),
        ) as { question_id: string }
      ).question_id;
    const outcomes = request('Confirm outcomes', {
      kind: 'confirm_outcomes',
      outcomes: 'Ship the board.',
    });
    if (kind === 'confirm_outcomes') return { id, q: outcomes };
    answer(outcomes, 'Confirm outcomes');
    d.services.context.getContext(d.read(planner), { id, budget: 'small' });
    const documents = ['spec.md', 'plan.md', 'prototype.html'].map((name) => ({
      name,
      document_version_id: (
        d.write(planner, (w, s) =>
          s.documents.put(w, {
            item_id: id,
            name,
            kind: 'planning',
            content_text: `# ${name}`,
            run_id: planner.run_id!,
          } as never),
        ) as { document_version_id: string }
      ).document_version_id,
    }));
    return { id, q: request('Approve planning set', { kind, documents }) };
  }

  it.each(['confirm_outcomes', 'approve_planning_set'] as const)(
    '%s: can be discussed, approves nothing, and chat messages move the epic no further',
    (kind) => {
      start();
      const { id, q } = planned(kind);
      const set = d.services.questions.set(d.read(OWNER_ACTOR), { item_id: id });
      expect(set.questions.find((x) => x.id === q)!.can.discuss).toBe(true);
      const before = facts(id);
      discuss(q, WORDS);
      owner((w, s) => s.chats.send(w, `ch_e_${id}`, 'Looks good to me, approved.', 0));
      d.clock.advance(60_000);
      const after = facts(id);
      expect(after.approval_current).toBe(false);
      expect(after.planning_set_approved).toBe(false);
      expect(after.owner_outcomes_confirmed).toBe(before.owner_outcomes_confirmed);
      expect(after.owner_question_open).toBe(true);
      expect(holding(d.read(), id).map((h) => h.question.id)).toContain(q);
      expect(d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', id).status).toBe(
        'planning',
      );
      expect(stored(q)).toMatchObject({ answered_at: null, withdrawn_at: null });
    },
  );
});

describe('with several questions off', () => {
  it('offers nothing and refuses the route, as today', async () => {
    start('off');
    const q = ask(lead, 'RCP-17', 'Who may change a shared list?');
    const res = await d.server.request('/api/questions/discuss', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ request: { kind: 'question', id: q }, expected_version: version(q) }),
    });
    expect(res.status).toBe(503);
    d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.questions.discuss(w, {
          request: { kind: 'question', id: q },
          expected_version: version(q),
        }),
      'unavailable',
    );
    expect(stored(q).discussion_at).toBeNull();
  });
});
