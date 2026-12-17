/** DKT-776: a held answer cannot disclose an owner write through a decision version. */
import { afterEach, expect, it } from 'vitest';
import type { In, Services } from '../../src/domain/contracts.js';
import { decisionPrint } from '../../src/domain/decisions.js';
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
  const beforePrint = decisionPrint(d.server.runtime.db, 'RCP-17', true);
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
  expect(decisionPrint(d.server.runtime.db, 'RCP-17', true)).toBe(beforePrint);
});

it('checks agent writes against the agent version and raises it monotonically through Undo', () => {
  d = startDomain();
  const agent = d.agent('codex');
  const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
    d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      fn(w, d.services),
    );
  const publish = (title: string) =>
    (
      d.write(agent, (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'project' },
          title,
          decision: `${title} applies.`,
        }),
      ) as { id: string }
    ).id;
  const versions = (id: string) =>
    d.row<{ version: number; agent_version: number }>(
      'SELECT version, agent_version FROM decision_records WHERE id = ?',
      id,
    );
  const agentRead = (id: string) =>
    d.services.decisions
      .list(d.read(agent), {
        project: 'RCP',
        include_inactive: true,
        limit: 50,
      } as Parameters<Services['decisions']['list']>[1])
      .items.find((x) => x.id === id)!;

  const linked = publish('Measure ingredients');
  expect(versions(linked)).toEqual({ version: 1, agent_version: 1 });
  owner((w, s) => s.decisions.acknowledge(w, { decision_ids: [linked] }));
  expect(versions(linked)).toEqual({ version: 2, agent_version: 1 });
  expect(agentRead(linked).version).toBe(1);

  const linkedChange = owner((w, s) =>
    s.decisions.setBuild(w, {
      decision_id: linked,
      expected_version: 2,
      building_ticket_id: 'RCP-17',
    }),
  );
  expect(versions(linked)).toEqual({ version: 3, agent_version: 2 });
  expect(agentRead(linked).version).toBe(2);
  const staleBuild = d.fails(
    agent,
    (w, s) =>
      s.decisions.setBuild(w, {
        decision_id: linked,
        expected_version: 3,
        building_ticket_id: null,
      }),
    'conflict',
  );
  expect(staleBuild.message).toMatch(/now v2/);
  expect(staleBuild.current).toMatchObject({ version: 2 });
  expect(JSON.stringify(staleBuild.current)).not.toContain('agent_version');
  owner((w, s) => s.undo.undo(w, { mutation_id: linkedChange.mutation_id }));
  expect(versions(linked)).toEqual({ version: 4, agent_version: 3 });
  expect(agentRead(linked).building_ticket_id).toBeNull();
  const agentBuild = d.write(agent, (w, s) =>
    s.decisions.setBuild(w, {
      decision_id: linked,
      expected_version: 3,
      building_ticket_id: 'RCP-17',
    }),
  );
  expect(agentBuild.version).toBe(4);
  expect(versions(linked)).toEqual({ version: 5, agent_version: 4 });

  const withdrawn = publish('Keep labels visible');
  owner((w, s) => s.decisions.acknowledge(w, { decision_ids: [withdrawn] }));
  const staleWithdraw = d.fails(
    agent,
    (w, s) =>
      s.decisions.withdraw(w, {
        decision_id: withdrawn,
        expected_version: 2,
        reason: 'No longer needed',
      }),
    'conflict',
  );
  expect(staleWithdraw.message).toMatch(/now v1/);
  expect(staleWithdraw.current).toMatchObject({ version: 1 });
  expect(JSON.stringify(staleWithdraw.current)).not.toContain('agent_version');
  const withdrawChange = d.write(agent, (w, s) =>
    s.decisions.withdraw(w, {
      decision_id: withdrawn,
      expected_version: 1,
      reason: 'No longer needed',
    }),
  );
  expect(withdrawChange.version).toBe(2);
  expect(versions(withdrawn)).toEqual({ version: 3, agent_version: 2 });
  expect(agentRead(withdrawn).version).toBe(2);

  const confirmed = publish('Use stable units');
  owner((w, s) => s.decisions.confirm(w, { decision_id: confirmed, expected_version: 1 }));
  expect(versions(confirmed)).toEqual({ version: 2, agent_version: 2 });
  expect(agentRead(confirmed)).toMatchObject({ authority: 'owner', version: 2 });

  const replaced = publish('Show prices with tax');
  const replacement = owner((w, s) =>
    s.decisions.publish(w, {
      project: 'RCP',
      scope: { kind: 'project' },
      title: 'Show prices before tax',
      decision: 'Show prices before tax.',
      supersedes: replaced,
    }),
  );
  expect(versions(replaced)).toEqual({ version: 2, agent_version: 2 });
  expect(agentRead(replaced)).toMatchObject({ status: 'superseded', version: 2 });
  owner((w, s) => s.undo.undo(w, { mutation_id: replacement.mutation_id }));
  expect(versions(replaced)).toEqual({ version: 3, agent_version: 3 });
  expect(agentRead(replaced)).toMatchObject({ status: 'active', version: 3 });
});

it('keeps a rule-named decision identical through held save, narrowing, widening and withdrawal', () => {
  d = startDomain({ env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'dkt776-rule' } as In<'claim_lead'>),
  );
  const lead: Actor = { ...actor, run_id };
  const reader = d.agent('codex');
  const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
    d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      fn(w, d.services),
    );
  const named = (
    owner((w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'project' },
        title: 'Amounts per 100 g',
        decision: 'Recipes show amounts per 100 g.',
      }),
    ).result as { id: string }
  ).id;
  const ask = (text: string, rule = false) =>
    (
      d.write(lead, (w, s) =>
        s.messages.askOwner(w, {
          id: 'RCP-17',
          ...askForm(text),
          reach: rule ? 'project' : 'ticket',
          ...(rule ? { rule: { text: 'Recipes show amounts per serving.', replaces: named } } : {}),
          run_id,
        } as In<'ask_owner'>),
      ) as { question_id: string }
    ).question_id;
  const question = ask('Which amount do recipes show?', true);
  ask('Which unit should drinks use?');
  const seen = () => {
    const list = d.services.decisions
      .list(d.read(reader), {
        project: 'RCP',
        in_scope_of: 'RCP-17',
        limit: 50,
      } as Parameters<Services['decisions']['list']>[1])
      .items.find((x) => x.id === named);
    const context = d.services.context
      .getContext(d.read(reader), {
        id: 'RCP-17',
        budget: 'large',
      })
      .decisions.find((x) => x.id === named);
    return { list, context, print: decisionPrint(d.server.runtime.db, 'RCP-17', true) };
  };
  const before = seen();
  const save = (reach?: 'epic') =>
    owner((w, s) =>
      s.questions.answer(w, {
        question_id: question,
        expected_version: d.row<{ revision: number }>(
          'SELECT revision FROM questions WHERE id = ?',
          question,
        ).revision,
        option: 'Per serving',
        ...(reach ? { reach } : {}),
      }),
    );
  save();
  expect(seen()).toEqual(before);
  save('epic');
  expect(seen()).toEqual(before);
  save();
  expect(seen()).toEqual(before);
  d.write(lead, (w, s) => s.runs.release(w, { id: 'RCP-17', run_id, reason: 'Finished asking.' }));
  owner((w, s) => s.messages.withdraw(w, { question_id: question, reason: 'No longer needed.' }));
  expect(seen()).toEqual(before);
});
