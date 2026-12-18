/** DKT-808: a saved answer is not an answer the parked agent can read yet. */
import { afterEach, expect, it } from 'vitest';
import type { In, Services } from '../../src/domain/contracts.js';
import { OWNER_ACTOR, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
afterEach(() => d.cleanup());

it.each(['Send these now', 'two-minute deadline'])(
  'keeps the parked wait truthful while a saved answer is held, then says ready after %s',
  (delivery) => {
    d = startDomain();
    const agent = d.agent('claude');
    const { run_id } = d.write(agent, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'waiter' } as In<'claim_lead'>),
    );
    const lead = { ...agent, run_id };
    const ask = (text: string) =>
      (
        d.write(lead, (w, s) =>
          s.messages.askOwner(w, {
            id: 'RCP-17',
            ...askForm(text),
            reach: 'ticket',
            run_id,
          }),
        ) as { question_id: string }
      ).question_id;
    const first = ask('Which unit belongs on the synthetic card?');
    const second = ask('Which date belongs on the synthetic card?');
    d.write(lead, (w, s) =>
      s.runs.park(w, {
        run_id,
        reason: 'Waiting for the owner answers',
        waiting_on: { person: true },
      }),
    );
    const owner = <T>(fn: (w: WriteContext, s: Services) => T): T =>
      d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
        fn(w, d.services),
      ).result;
    const save = (question_id: string) =>
      owner((w, s) =>
        s.questions.answer(w, { question_id, expected_version: 1, option: 'Per 100 g' }),
      );
    const card = () =>
      d.services.context.getContext(d.read(), { id: 'RCP-17', budget: 'small' }).wait!;
    const shown = () =>
      d.services.context.getContext(d.read(lead), { id: 'RCP-17', budget: 'small' });

    save(first);
    expect(card().next_owner.step).toContain('an open question to answer');
    expect(card().resumes_when).toContain('any saved answers become ready');
    expect(card().resumes_when).not.toContain('External wake: a person answers');
    save(second);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', run_id).state).toBe(
      'parked',
    );
    expect(card().next_owner.step).not.toContain('resume it');
    expect(card().next_owner.step).toMatch(/waiting|Send|2 minutes/i);
    expect(card().resumes_when).toContain('Send these now is pressed or the 2-minute deadline');
    expect(card().resumes_when).not.toContain('a person answers');
    expect(shown().item.questions?.filter((q) => q.answer !== null)).toEqual([]);

    if (delivery === 'Send these now')
      owner((w, s) => s.questions.sendNow(w, { item_id: 'RCP-17' }));
    else d.clock.advance(2 * 60_000);
    expect(card().next_owner.step).toBe('RCP-17: the owner has answered; resume it');
    expect(card().resumes_when).toContain('the saved answer is ready');
    const delivered = shown()
      .item.questions?.filter((q) => q.answer !== null)
      .map((q) => q.id);
    expect(delivered).toEqual([first, second]);
    expect(shown().item.questions?.filter((q) => q.answer !== null) ?? []).toEqual([]);
    expect(card().resumes_when).toContain('the saved answer is ready');
  },
);

it('routes a discussion to the agent, then names the withdrawn request', () => {
  d = startDomain();
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'waiter' } as In<'claim_lead'>),
  );
  const lead = { ...actor, run_id };
  const { question_id } = d.write(lead, (w, s) =>
    s.messages.askOwner(w, {
      id: 'RCP-17',
      ...askForm('Which unit belongs on the synthetic card?'),
      reach: 'ticket',
      run_id,
    }),
  ) as { question_id: string };
  d.write(lead, (w, s) =>
    s.runs.park(w, { run_id, reason: 'Waiting for the owner', waiting_on: { person: true } }),
  );
  const card = () =>
    d.services.context.getContext(d.read(), { id: 'RCP-17', budget: 'small' }).wait!;
  const version = () =>
    d.row<{ revision: number }>('SELECT revision FROM questions WHERE id = ?', question_id)
      .revision;

  d.write(OWNER_ACTOR, (w, s) =>
    s.questions.discuss(w, {
      request: { kind: 'question', id: question_id },
      expected_version: version(),
      text: 'Please explain the tradeoff.',
    }),
  );
  expect(card().next_owner).toMatchObject({
    kind: 'lead',
    step: expect.stringContaining('the agent responds'),
  });
  expect(card().resumes_when).toContain('the discussed question is resolved');
  expect(card().resumes_when).not.toContain('a person answers');

  d.write(lead, (w, s) =>
    s.messages.withdraw(w, { question_id, reason: 'The question is no longer needed.' }),
  );
  expect(card().next_owner.step).toBe('RCP-17: the question was withdrawn; resume it');
  expect(card().resumes_when).toContain('the question is withdrawn');
});

it('waits for readiness when a discussion ends with an answer held beside another saved answer', () => {
  d = startDomain();
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'waiter' } as In<'claim_lead'>),
  );
  const lead = { ...actor, run_id };
  const ask = (text: string) =>
    (
      d.write(lead, (w, s) =>
        s.messages.askOwner(w, { id: 'RCP-17', ...askForm(text), reach: 'ticket', run_id }),
      ) as { question_id: string }
    ).question_id;
  const first = ask('Which synthetic unit?');
  const second = ask('Which synthetic date?');
  d.write(lead, (w, s) =>
    s.runs.park(w, { run_id, reason: 'Waiting for the owner', waiting_on: { person: true } }),
  );
  const owner = <T>(fn: (w: WriteContext, s: Services) => T) => d.write(OWNER_ACTOR, fn);
  const version = (id: string) =>
    d.row<{ revision: number }>('SELECT revision FROM questions WHERE id = ?', id).revision;
  const card = () =>
    d.services.context.getContext(d.read(), { id: 'RCP-17', budget: 'small' }).wait!;

  owner((w, s) =>
    s.questions.answer(w, {
      question_id: second,
      expected_version: version(second),
      option: 'Per 100 g',
    }),
  );
  owner((w, s) =>
    s.questions.discuss(w, {
      request: { kind: 'question', id: first },
      expected_version: version(first),
      text: 'Please explain the tradeoff.',
    }),
  );
  expect(card().resumes_when).toContain('any saved answers become ready');
  owner((w, s) =>
    s.questions.answer(w, {
      question_id: first,
      expected_version: version(first),
      option: 'Per 100 g',
    }),
  );
  expect(card().next_owner.step).toContain('waiting for Send these now');
  expect(card().resumes_when).toContain('Send these now is pressed or the 2-minute deadline');
  expect(
    d.services.context
      .getContext(d.read(lead), { id: 'RCP-17', budget: 'small' })
      .item.questions?.filter((q) => q.answer !== null),
  ).toEqual([]);
});
