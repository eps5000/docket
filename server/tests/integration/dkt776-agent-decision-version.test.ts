/** DKT-776: a held answer cannot disclose an owner write through a decision version. */
import { afterEach, expect, it } from 'vitest';
import type { In, Services } from '../../src/domain/contracts.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
afterEach(() => d?.cleanup());

it('keeps the agent version and changes-only print unchanged when a held plain answer supersedes a given decision', () => {
  d = startDomain({ env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'dkt776-w1' } as In<'claim_lead'>),
  );
  const lead: Actor = { ...actor, run_id };
  const ask = (text: string) =>
    (
      d.write(lead, (w, s) =>
        s.messages.askOwner(w, {
          id: 'RCP-17',
          ...askForm(text),
          reach: 'ticket',
          run_id,
        } as In<'ask_owner'>),
      ) as { question_id: string }
    ).question_id;
  const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
    d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      fn(w, d.services),
    );
  const decision = (id: string) =>
    d.row<{ decision_id: string; revision: number }>(
      'SELECT decision_id, revision FROM questions WHERE id = ?',
      id,
    );
  const read = () => {
    const list = d.services.decisions.list(d.read(lead), {
      project: 'RCP',
      in_scope_of: 'RCP-17',
      limit: 50,
    } as Parameters<Services['decisions']['list']>[1]);
    const context = d.services.context.getContext(d.read(lead), {
      id: 'RCP-17',
      budget: 'large',
    });
    return { list, context };
  };

  const first = ask('Which amount does the card show?');
  owner((w, s) =>
    s.questions.answer(w, { question_id: first, expected_version: 1, option: 'Per serving' }),
  );
  read(); // Give the first answer and its decision to the agent.
  const kept = decision(first).decision_id;
  ask('Which unit should drinks use?'); // Keep the changed answer held.
  const before = read();
  owner((w, s) =>
    s.questions.answer(w, {
      question_id: first,
      expected_version: decision(first).revision,
      option: 'Per 100 g',
    }),
  );
  const after = read();
  const listed = (r: ReturnType<typeof read>) => r.list.items.find((x) => x.id === kept);
  expect(listed(after)).toEqual(listed(before));
  expect(after.context.decisions.find((x) => x.id === kept)).toEqual(
    before.context.decisions.find((x) => x.id === kept),
  );
  expect(after.context.token).toBe(before.context.token);
});
