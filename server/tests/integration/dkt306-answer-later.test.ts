/**
 * *Answer later* (DKT-655, epic DKT-306; FR-008, FR-009, FR-024): the owner
 * puts a question that is needed now off until a ticket of its epic that hasn't
 * started. It then waits for that ticket: it leaves the count, is listed under
 * those that can wait, holds only that ticket, and its agent goes on. When the
 * ticket is next by the epic's graph (the same `stateOf` every other read
 * asks), it is counted again and shown as needed now, with the ticket and the
 * reason. It can be answered at any time. All content is synthetic.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ownerNeedsYouCount,
  questionSetSchema,
  type AgentQuestion,
  type QuestionSet,
} from '@docket/shared';
import type { In, Services } from '../../src/domain/contracts.js';
import { waitForCondition } from '../../src/domain/conditional-wait.js';
import { holding, type StoredQuestion } from '../../src/domain/questions/state.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { initializeBody, MCP_HEADERS } from './harness.js';
import { askForm } from '../helpers.js';
import {
  addProject,
  declareNone,
  forceStatus,
  readyRelease,
  startDomain,
  type Domain,
} from '../us1-helpers.js';

let d: Domain;
let planner: Actor;
let epic: string;
/** T1 → T2 → T3, a chain by `blocks` links, all Ready. */
let chain: [string, string, string];
let other: string;

const create = (input: Record<string, unknown>) =>
  d.write(planner, (w, s) =>
    s.items.create(w, { project: 'TST', status: 'planning', ...input } as never),
  ).id;
const blocks = (from: string, to: string) =>
  d.write(planner, (w, s) => s.links.link(w, { from, to, type: 'blocks' }));

/** An epic in Planning led by its planner, with the chain T1 → T2 → T3 and a ticket of another epic. */
function start() {
  d = startDomain({ seed: false, env: {} });
  addProject(d, 'TST');
  planner = d.agent('codex', { label: 'planner' });
  epic = create({ type: 'Epic', title: 'Synthetic meal planner' });
  readyRelease(d, epic);
  chain = ['First', 'Second', 'Third'].map((n) =>
    create({ type: 'Implementation', title: `${n} synthetic step`, epic }),
  ) as [string, string, string];
  const elsewhere = create({ type: 'Epic', title: 'Synthetic pantry' });
  other = create({ type: 'Implementation', title: 'Synthetic shelf', epic: elsewhere });
  declareNone(d, ...chain, other);
  for (const id of [...chain, other]) forceStatus(d, id, 'ready');
  blocks(chain[0], chain[1]);
  blocks(chain[1], chain[2]);
  const { run_id } = d.write(planner, (w, s) =>
    s.runs.claim(w, { id: epic, agent_label: 'planner' } as In<'claim_lead'>),
  );
  planner = { ...planner, run_id };
}
afterEach(() => d.cleanup());

const ask = (by: Actor, id: string, text: string, more: Record<string, unknown> = {}) =>
  (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        reach: id === epic ? 'epic' : 'ticket',
        run_id: by.run_id!,
        ...more,
      }),
    ) as { question_id: string }
  ).question_id;
const owner = <T>(fn: (w: WriteContext, s: Services) => T) => d.write(OWNER_ACTOR, fn);
const question = (id: string) => d.row<StoredQuestion>('SELECT * FROM questions WHERE id = ?', id);
const version = (id: string) => question(id).revision;
const set = (itemId = epic): QuestionSet =>
  questionSetSchema.parse(d.services.questions.set(d.read(OWNER_ACTOR), { item_id: itemId }));
const entry = (id: string, itemId = epic) => set(itemId).questions.find((q) => q.id === id)!;
const putOff = (id: string, ticket: string) =>
  owner((w, s) =>
    s.questions.putOff(w, { question_id: id, expected_version: version(id), ticket_id: ticket }),
  );
const refusedPutOff = (id: string, ticket: string, code: 'conflict' | 'not_found' = 'conflict') =>
  d.fails(
    OWNER_ACTOR,
    (w, s) =>
      s.questions.putOff(w, { question_id: id, expected_version: version(id), ticket_id: ticket }),
    code,
  );
const answer = (id: string) =>
  owner((w, s) =>
    s.questions.answer(w, {
      question_id: id,
      expected_version: version(id),
      option: 'Per serving',
    }),
  );
const runState = (by: Actor) =>
  d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', by.run_id).state;
const events = (type: string) =>
  d.rows<{ actor_kind: string; summary: string; data: string }>(
    'SELECT actor_kind, summary, data FROM events WHERE type = ? ORDER BY seq',
    type,
  );
const needsYou = () => d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' });
const group = () => needsYou().question_groups?.find((g) => g.item_id === epic);
let workers = 0;
const claim = (id: string) => {
  const worker = d.agent(`worker-${++workers}`, { label: `worker-${workers}` });
  const { run_id } = d.write(worker, (w, s) =>
    s.runs.claim(w, { id, agent_label: worker.label } as In<'claim_lead'>),
  );
  return { ...worker, run_id };
};
/** What the agent's `get_context` shows of the epic's questions. */
const shown = (by: Actor, id = epic): AgentQuestion[] => {
  const { item } = d.services.context.getContext(d.read(by), { id, budget: 'small' });
  return [...(item.questions ?? []), ...(item.open_question ? [item.open_question] : [])];
};
/** Everything a refused put-off could write. */
const written = () =>
  JSON.stringify([
    d.rows('SELECT * FROM questions ORDER BY id'),
    d.rows('SELECT id, state FROM runs ORDER BY id'),
    d.row<{ n: number }>('SELECT COUNT(*) AS n FROM events').n,
  ]);

describe('Answer later with a ticket', () => {
  beforeEach(() => start());

  it('offers the tickets of the epic that have not started, and the question can wait', () => {
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    const before = set();
    expect(before.can.later).toBe(true);
    expect(before.tickets.map((t) => t.item_id)).toEqual(chain);
    expect(entry(q).can).toMatchObject({ later: true, later_refusal: null });
  });

  it('makes it wait for that ticket: it leaves the count, is listed under can wait, holds only that ticket, and the agent goes on and is told', () => {
    const third = chain[2];
    const kept = ask(planner, epic, 'Which list opens first?');
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    expect(runState(planner)).toBe('needs_input');
    const countBefore = ownerNeedsYouCount(needsYou());
    expect(group()?.needed.map((x) => x.id)).toEqual([kept, q]);

    const after = questionSetSchema.parse(putOff(q, third));
    const put = after.questions.find((x) => x.id === q)!;
    expect(put).toMatchObject({
      state: 'waiting',
      needed_reason: null,
      waits_for: { item_id: third, title: 'Third synthetic step' },
    });
    // Answering it is still possible; putting it off again isn't offered while it waits.
    expect(put.can).toMatchObject({ answer: true, later: false });
    // Needed now first, then what can wait.
    expect(after.questions.map((x) => x.id)).toEqual([kept, q]);

    const view = needsYou();
    expect(ownerNeedsYouCount(view)).toBe(countBefore - 1);
    expect(group()?.needed.map((x) => x.id)).toEqual([kept]);
    expect(group()?.waiting).toEqual([
      expect.objectContaining({
        id: q,
        waits_for: { item_id: third, title: 'Third synthetic step' },
      }),
    ]);
    // It holds only the ticket it waits for.
    expect(holding(d.read(), third).map((h) => h.question.id)).toEqual([q]);
    expect(holding(d.read(), epic).map((h) => h.question.id)).toEqual([kept]);

    // The agent is told: its run waits only for the other question, and the event says so.
    expect(runState(planner)).toBe('needs_input');
    expect(events('question.wait_set')).toEqual([
      expect.objectContaining({ actor_kind: 'owner', summary: expect.stringContaining(third) }),
    ]);
    expect(JSON.parse(events('question.wait_set')[0]!.data)).toMatchObject({
      question_id: q,
      waits_for: third,
      was: null,
    });
    expect(shown(planner).find((x) => x.id === q)?.state).toBe('waiting');
    answer(kept);
    // Nothing needed is left: the agent goes on.
    expect(runState(planner)).toBe('open');
  });

  it('lets its run go on when it was the only question the run waited for', () => {
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    expect(runState(planner)).toBe('needs_input');
    putOff(q, chain[2]);
    expect(runState(planner)).toBe('open');
  });

  it('ends a wait on the question or on the item', async () => {
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    const runtime = d.server.runtime;
    const named = waitForCondition(runtime, { until_decision: epic, decision_ref: q }, 5_000);
    const item = waitForCondition(runtime, { until_decision: epic }, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    putOff(q, chain[2]);
    await expect(named).resolves.toMatchObject({ condition_status: 'changed' });
    await expect(item).resolves.toMatchObject({ condition_status: 'changed' });
  });

  it('releases only the asking run on Answer later, including its pinned item ref', async () => {
    async function child(label: string) {
      const response = await d.server.request('/mcp', {
        method: 'POST',
        headers: MCP_HEADERS,
        body: initializeBody('codex'),
      });
      expect(response.status).toBe(200);
      const session_id = response.headers.get('mcp-session-id')!;
      const actor = d.agent('codex', { label, session_id });
      const { run_id } = d.write(actor, (w, s) =>
        s.runs.startRun(w, { id: epic, parent_run_id: planner.run_id!, agent_label: label }),
      );
      return { ...actor, session_id, run_id };
    }
    const a = await child('worker-a');
    const b = await child('worker-b');
    const q = ask(a, epic, 'Should the third step show amounts per serving?');
    ask(b, epic, 'Which list opens first?');
    const runtime = d.server.runtime;
    const input = (actor: typeof a) => ({
      until_decision: epic,
      run: actor.run_id,
      session_id: actor.session_id,
    });
    const first = await waitForCondition(runtime, input(a), 0);
    expect(first.condition_status).toBe('timeout');
    const decision_ref = first.decision_ref!;
    expect(decision_ref).toMatch(new RegExp('^' + epic + '_[0-9]+$'));
    const pending = waitForCondition(runtime, input(a), 5000);
    putOff(q, chain[2]);
    const wake = await pending;
    const resume = (actor: typeof a) =>
      waitForCondition(runtime, { ...input(actor), decision_ref }, 0);
    expect(await resume(b)).toEqual({ condition_status: 'timeout', decision_ref });
    expect(await resume(a)).toEqual({ condition_status: 'changed', decision_ref });
    expect(wake).toEqual({ condition_status: 'changed', decision_ref });
  });

  it('can be taken back with Undo: needed again, and its run waits again', async () => {
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    const res = await d.server.request(`/api/questions/${q}/later`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_version: version(q), ticket_id: chain[2] }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const { mutation_id } = (await res.json()) as { mutation_id: string };
    expect(question(q).waits_for).toBe(chain[2]);
    const undo = await d.server.request(`/api/mutations/${mutation_id}/undo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(undo.status, await undo.clone().text()).toBe(200);
    expect(question(q).waits_for).toBeNull();
    expect(entry(q).state).toBe('needed');
    expect(runState(planner)).toBe('needs_input');
  });

  it('refuses an out-of-date window and stores nothing', () => {
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    const stale = version(q);
    owner((w, s) =>
      s.questions.discuss(w, { request: { kind: 'question', id: q }, expected_version: stale }),
    );
    const before = written();
    d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.questions.putOff(w, { question_id: q, expected_version: stale, ticket_id: chain[2] }),
      'conflict',
    );
    expect(written()).toBe(before);
  });
});

describe('when its ticket is next by the epic’s graph', () => {
  beforeEach(() => start());

  it('is counted again and shown as needed now, with the ticket and the reason', () => {
    const [first, second, third] = chain;
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    putOff(q, third);
    const counted = () => group()?.needed.some((x) => x.id === q) ?? false;
    expect(counted()).toBe(false);

    forceStatus(d, epic, 'ready');
    claim(first);
    // T2 still waits for T1, so the third isn't next yet.
    expect(entry(q).state).toBe('waiting');
    expect(counted()).toBe(false);

    forceStatus(d, first, 'done');
    claim(second);
    // The last thing before the third ticket is being built: it is next.
    expect(entry(q)).toMatchObject({
      state: 'needed',
      needed_reason: 'ticket_next',
      waits_for: { item_id: third, title: 'Third synthetic step' },
    });
    expect(counted()).toBe(true);
    expect(group()?.needed.find((x) => x.id === q)).toMatchObject({
      needed_reason: 'ticket_next',
      waits_for: { item_id: third, title: 'Third synthetic step' },
    });
    expect(group()?.waiting).toEqual([]);
  });

  // Review of 2caafde8: needed again, a question that waits for a ticket, whoever
  // tied it, must not be put off again, or a later ticket would take the hold and
  // the first one would go on unanswered.
  for (const by of ['the owner', 'the agent with can_wait'] as const)
    it(`is not offered Answer later again once its ticket is next, tied by ${by}, and the server refuses it and stores nothing`, () => {
      const [first, second, third] = chain;
      const fourth = create({ type: 'Implementation', title: 'Fourth synthetic step', epic });
      declareNone(d, fourth);
      forceStatus(d, fourth, 'ready');
      blocks(third, fourth);
      const text = 'Should the third step show amounts per serving?';
      const q =
        by === 'the owner'
          ? ask(planner, epic, text)
          : ask(planner, epic, text, { can_wait: third });
      if (by === 'the owner') putOff(q, third);
      forceStatus(d, epic, 'ready');
      claim(first);
      forceStatus(d, first, 'done');
      claim(second);
      expect(entry(q)).toMatchObject({ state: 'needed', needed_reason: 'ticket_next' });
      // The fourth ticket could still wait, so the offer is gone for this question only.
      expect(set().tickets.map((t) => t.item_id)).toContain(fourth);
      expect(entry(q).can).toMatchObject({ later: false });
      const before = written();
      expect(refusedPutOff(q, fourth).message).toBe(
        `This waits for ${third}, which is next now. Answer it now. Nothing was changed.`,
      );
      expect(written()).toEqual(before);
      expect(question(q).waits_for).toBe(third);
      expect(holding(d.read(), third).map((h) => h.question.id)).toEqual([q]);
    });

  it('can put off a question the agent let wait until "later" once planning is over', () => {
    const third = chain[2];
    const q = ask(planner, epic, 'Should the third step show amounts per serving?', {
      can_wait: 'later',
    });
    expect(entry(q).state).toBe('waiting');
    expect(refusedPutOff(q, third).message).toBe(
      'This question already waits until planning is over. Answer it whenever you like. Nothing was changed.',
    );
    forceStatus(d, epic, 'ready');
    expect(entry(q)).toMatchObject({ state: 'needed', needed_reason: 'no_ticket' });
    expect(set().tickets.map((t) => t.item_id)).toContain(third);
    expect(entry(q).can).toMatchObject({ later: true });
    putOff(q, third);
    expect(question(q).waits_for).toBe(third);
    expect(entry(q).state).toBe('waiting');
  });
});

describe('which tickets can be picked', () => {
  beforeEach(() => start());

  it('only tickets of this epic that have not started and are not next yet; the server refuses the rest and stores nothing', () => {
    const [first, second, third] = chain;
    forceStatus(d, epic, 'ready');
    const worker = claim(first);
    const q = ask(worker, first, 'Should the first step show amounts per serving?');
    // T1 is being built and T2 is next: only T3 can still wait.
    expect(set().tickets.map((t) => t.item_id)).toEqual([third]);
    expect(entry(q).can).toMatchObject({ later: true, later_refusal: null });
    const before = written();
    expect(refusedPutOff(q, first).message).toMatch(/started/);
    expect(refusedPutOff(q, second).message).toMatch(/next/);
    expect(refusedPutOff(q, other).message).toMatch(/not a ticket of/);
    expect(refusedPutOff(q, epic).message).toMatch(/not a ticket of/);
    refusedPutOff(q, 'TST-999', 'not_found');
    expect(written()).toBe(before);
    putOff(q, third);
    expect(question(q).waits_for).toBe(third);
  });

  it('with none, Answer later says why it is not possible, and the server refuses it', () => {
    const [first, second, third] = chain;
    forceStatus(d, epic, 'ready');
    claim(first);
    forceStatus(d, first, 'done');
    const worker = claim(second);
    // T1 is done, T2 is being built and T3 is next: nothing is left to wait for.
    const q = ask(worker, second, 'Should the second step show amounts per serving?');
    expect(set().tickets).toEqual([]);
    expect(entry(q).can.later).toBe(true);
    expect(entry(q).can.later_refusal).toMatch(/isn’t possible/);
    const before = written();
    refusedPutOff(q, third);
    expect(written()).toBe(before);
  });

  it('is not offered for a planning request or a question Docket asked itself', () => {
    const outcomes = (
      d.write(planner, (w, s) =>
        s.messages.askOwner(w, {
          id: epic,
          ...askForm('Confirm the outcomes of the synthetic meal planner?'),
          options: [
            {
              label: 'Confirm outcomes',
              description: 'Agree.',
              consequences: 'Planning goes on.',
              recommended: true,
            },
            { label: 'Request changes', description: 'Not yet.', consequences: 'It goes back.' },
          ],
          reach: 'epic',
          run_id: planner.run_id!,
          form: { kind: 'confirm_outcomes', outcomes: 'A synthetic plan for a week.' },
        } as never),
      ) as { question_id: string }
    ).question_id;
    expect(entry(outcomes).can.later).toBe(false);
    const before = written();
    expect(refusedPutOff(outcomes, chain[2]).message).toMatch(/can’t wait/);
    expect(written()).toBe(before);
  });
});

describe('a question the owner put off', () => {
  beforeEach(() => start());

  it('can be answered while it waits, and the ticket is no longer held', () => {
    const third = chain[2];
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    putOff(q, third);
    expect(entry(q).can).toMatchObject({ answer: true, answer_refusal: null });
    answer(q);
    expect(question(q).answered_at).not.toBeNull();
    expect(holding(d.read(), third)).toEqual([]);
  });

  it('can be answered once it is needed again', () => {
    const [first, second, third] = chain;
    const q = ask(planner, epic, 'Should the third step show amounts per serving?');
    putOff(q, third);
    forceStatus(d, epic, 'ready');
    claim(first);
    forceStatus(d, first, 'done');
    claim(second);
    expect(entry(q).state).toBe('needed');
    answer(q);
    expect(question(q).answered_at).not.toBeNull();
  });
});
