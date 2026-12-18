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
    save(second);
    expect(d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', run_id).state).toBe(
      'parked',
    );
    expect(card().next_owner.step).not.toContain('resume it');
    expect(card().next_owner.step).toMatch(/waiting|Send|2 minutes/i);
    expect(shown().item.questions?.filter((q) => q.answer !== null)).toEqual([]);

    if (delivery === 'Send these now')
      owner((w, s) => s.questions.sendNow(w, { item_id: 'RCP-17' }));
    else d.clock.advance(2 * 60_000);
    expect(card().next_owner.step).toBe('RCP-17: the owner has answered; resume it');
    const delivered = shown()
      .item.questions?.filter((q) => q.answer !== null)
      .map((q) => q.id);
    expect(delivered).toEqual([first, second]);
    expect(shown().item.questions?.filter((q) => q.answer !== null) ?? []).toEqual([]);
  },
);
