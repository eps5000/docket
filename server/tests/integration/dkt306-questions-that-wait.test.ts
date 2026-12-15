/**
 * A question that can wait holds only the ticket that needs it (DKT-654, epic
 * DKT-306; FR-024). Docket makes it needed now when that ticket is next: the
 * last thing before it is being built, or nothing is before it and the epic is
 * Ready. When its ticket is canceled or leaves the epic it is needed now, with
 * the reason. Nothing has to run: every read works it out. All content is
 * synthetic.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { factsOf, stateOf, type StoredQuestion } from '../../src/domain/questions/state.js';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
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
let chain: [string, string, string];

const create = (input: Record<string, unknown>) =>
  d.write(planner, (w, s) =>
    s.items.create(w, { project: 'TST', status: 'planning', ...input } as never),
  ).id;
const blocks = (from: string, to: string) =>
  d.write(planner, (w, s) => s.links.link(w, { from, to, type: 'blocks' }));

/** An epic in Planning, claimed by its planner, with the chain T1 → T2 → T3, all Ready. */
function start(several: 'on' | 'off' = 'on') {
  d = startDomain({ seed: false, env: { DOCKET_SEVERAL_QUESTIONS: several } });
  addProject(d, 'TST');
  planner = d.agent('codex', { label: 'planner' });
  epic = create({ type: 'Epic', title: 'Synthetic meal planner' });
  readyRelease(d, epic);
  chain = ['First', 'Second', 'Third'].map((n) =>
    create({ type: 'Implementation', title: `${n} synthetic step`, epic: epic }),
  ) as [string, string, string];
  declareNone(d, ...chain);
  for (const id of chain) forceStatus(d, id, 'ready');
  blocks(chain[0], chain[1]);
  blocks(chain[1], chain[2]);
  const { run_id } = d.write(planner, (w, s) =>
    s.runs.claim(w, { id: epic, agent_label: 'planner' } as In<'claim_lead'>),
  );
  planner = { ...planner, run_id };
}
beforeEach(() => start());
afterEach(() => d.cleanup());

const ask = (text: string, more: Record<string, unknown> = {}) =>
  (
    d.write(planner, (w, s) =>
      s.messages.askOwner(w, {
        id: epic,
        ...askForm(text),
        reach: 'epic',
        run_id: planner.run_id!,
        ...more,
      }),
    ) as { question_id: string }
  ).question_id;
const question = (id: string) => d.row<StoredQuestion>('SELECT * FROM questions WHERE id = ?', id);
const state = (id: string) => {
  const q = question(id);
  const now = d.clock.now().toISOString();
  const { state, reason } = stateOf(q, factsOf({ ...d.read(), now }, q), now);
  return reason ? `${state}: ${reason}` : state;
};
/** Whether Docket counts an open question that holds `id` (the workflow's own fact). */
const held = (id: string) =>
  computeFacts(d.server.runtime.db, id, d.clock.now().toISOString()).owner_question_open;
const workflow = (id: string) =>
  evaluate(d.server.runtime.db, id, d.clock.now().toISOString(), {
    config: d.server.runtime.config,
  });
let workers = 0;
const claim = (id: string) => {
  const worker = d.agent(`worker-${++workers}`, { label: `worker-${workers}` });
  const { run_id } = d.write(worker, (w, s) =>
    s.runs.claim(w, { id, agent_label: worker.label } as In<'claim_lead'>),
  );
  return { ...worker, run_id };
};
const refusedClaim = (id: string) => {
  const worker = d.agent(`worker-${++workers}`, { label: `worker-${workers}` });
  return d.fails(
    worker,
    (w, s) => s.runs.claim(w, { id, agent_label: worker.label } as In<'claim_lead'>),
    'validation',
  );
};
const answer = (question_id: string) =>
  d.write(OWNER_ACTOR, (w, s) =>
    s.questions.answer(w, {
      question_id,
      expected_version: question(question_id).revision,
      option: 'Per serving',
    }),
  );

describe('a question that waits for the third ticket of a chain', () => {
  it('holds only that ticket: the others are claimed and finished, and that one is refused with the question named', () => {
    const [first, second, third] = chain;
    const q = ask('Should the third step show amounts per serving?', { can_wait: third });
    expect(state(q)).toBe('waiting');
    // Planning goes on: the epic isn't held, and its planner, not the owner, acts next.
    expect(held(epic)).toBe(false);
    expect(workflow(epic).next_owner).not.toBe('owner');

    forceStatus(d, epic, 'ready');
    expect(state(q)).toBe('waiting');
    expect([held(epic), held(first), held(second)]).toEqual([false, false, false]);
    // The ticket it waits for is held, by the question.
    expect(held(third)).toBe(true);

    claim(first);
    forceStatus(d, first, 'done');
    expect(state(q)).toBe('waiting');

    // The last thing before the third ticket is being built: needed now.
    claim(second);
    expect(state(q)).toBe('needed: ticket_next');
    expect(held(epic)).toBe(true);
    forceStatus(d, second, 'done');

    const refusal = refusedClaim(third);
    expect(refusal.message).toContain(q);
    expect(refusal.message).toContain('Should the third step show amounts per serving?');
    expect(refusal.details).toMatchObject({ question_id: q });

    answer(q);
    expect(held(third)).toBe(false);
    claim(third);
  });
});

describe('a waiting question becomes needed now', () => {
  it('when its ticket has nothing before it and the epic is Ready', () => {
    const q = ask('Which unit does the first step use?', { can_wait: chain[0] });
    expect(state(q)).toBe('waiting');
    expect(held(epic)).toBe(false);
    forceStatus(d, epic, 'ready');
    expect(state(q)).toBe('needed: ticket_unblocked');
    expect(held(epic)).toBe(true);
  });

  it('when the last thing before its ticket is being built', () => {
    const q = ask('Which unit does the third step use?', { can_wait: chain[2] });
    forceStatus(d, epic, 'ready');
    claim(chain[0]);
    expect(state(q)).toBe('waiting');
    forceStatus(d, chain[0], 'done');
    claim(chain[1]);
    expect(state(q)).toBe('needed: ticket_next');
  });

  it('with the reason, when its ticket is canceled', () => {
    const q = ask('Which unit does the third step use?', { can_wait: chain[2] });
    forceStatus(d, chain[2], 'canceled');
    expect(state(q)).toBe('needed: ticket_canceled');
    expect(held(epic)).toBe(true);
  });

  it('with the reason, when its ticket leaves the epic', () => {
    const q = ask('Which unit does the third step use?', { can_wait: chain[2] });
    d.sql.prepare('UPDATE items SET epic_id = NULL WHERE id = ?').run(chain[2]);
    expect(state(q)).toBe('needed: ticket_left_epic');
    expect(held(epic)).toBe(true);
    // It no longer holds the ticket that left.
    expect(held(chain[2])).toBe(false);
  });

  it('as the owner sees it, with the reason, in the window', () => {
    const q = ask('Which unit does the third step use?', { can_wait: chain[2] });
    forceStatus(d, chain[2], 'canceled');
    const set = d.services.questions.set(d.read(OWNER_ACTOR), { item_id: epic });
    expect(set.questions.find((one) => one.id === q)).toMatchObject({
      state: 'needed',
      needed_reason: 'ticket_canceled',
    });
  });
});

describe('with the switch off', () => {
  it('an open question holds its item, as today, and no claim is refused for it', () => {
    d.cleanup();
    start('off');
    ask('Should the steps show amounts per serving?');
    expect(held(epic)).toBe(true);
    expect(workflow(epic).next_owner).toBe('owner');
    forceStatus(d, epic, 'ready');
    claim(chain[0]);
  });
});
