/**
 * DKT-570: the owner's answer is a decision in the owner's name, where the
 * answer applies, written in the same change as the answer. All content is synthetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderContext, type ContextBundle, type DecisionRecord } from '@docket/shared';
import type { In, ServiceDeps, Services } from '../../src/domain/contracts.js';
import * as records from '../../src/domain/questions/records.js';
import { kindOf, type StoredQuestion } from '../../src/domain/questions/state.js';
import type * as StateModule from '../../src/domain/questions/state.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm, readVersion } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { ORIGIN, parseSetCookies } from './harness.js';

vi.mock('../../src/domain/questions/state.js', async (original) => {
  const real = await original<typeof StateModule>();
  return { ...real, kindOf: vi.fn(real.kindOf) };
});

interface DecisionRow {
  id: string;
  project_key: string;
  scope_kind: string;
  scope_id: string | null;
  title: string;
  decision_md: string;
  authority: string;
  author: string;
  status: string;
  question_id: string | null;
  all_projects: number;
}

let d: Domain;
let lead: Actor;

function start(env: Record<string, string>) {
  d = startDomain({ env });
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'dkt570-w1' } as In<'claim_lead'>),
  );
  lead = { ...actor, run_id };
}

const RULE = { text: 'Amounts are shown per serving everywhere.' };
const ask = (text: string, more: Partial<In<'ask_owner'>> = {}, id = 'RCP-17', by = lead) =>
  (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        ...(by.run_id ? { run_id: by.run_id } : {}),
        ...more,
      } as In<'ask_owner'>),
    ) as { question_id: string }
  ).question_id;
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  );
const pick = (id: string, note?: string, item = 'RCP-17') =>
  owner((w, s) =>
    s.messages.answer(w, {
      id: item,
      question_id: id,
      ...readVersion(d.server.runtime.db.sqlite, id),
      option: 'Per 100 g',
      ...(note ? { note } : {}),
    }),
  ).mutation_id;
/** The asking agent reads its item, which gives it the answers (DKT-649). */
const receive = (item = 'RCP-17', by = lead) =>
  d.services.context.getContext(d.read(by), { id: item, budget: 'large' });
const question = (id: string) => d.row<StoredQuestion>('SELECT * FROM questions WHERE id = ?', id);
const decisionsOf = (questionId: string) =>
  d.rows<DecisionRow>('SELECT * FROM decision_records WHERE question_id = ?', questionId);
const only = (questionId: string) => {
  const rows = decisionsOf(questionId);
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

/** The refusal a write gets, whatever its code. */
function refused(by: Actor, fn: (w: WriteContext, s: Services) => unknown) {
  try {
    d.write(by, fn);
  } catch (err) {
    return err as { code: string; message: string };
  }
  throw new Error('expected a refusal');
}

/** The owner's Undo, as the browser sends it; returns the response. */
async function undoButton() {
  const request = (path: string, init: RequestInit) =>
    Promise.resolve(d.server.app.request(`${ORIGIN}${path}`, { method: 'POST', ...init }));
  const cookies = parseSetCookies(
    await request('/api/session/unlock', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: d.server.runtime.secrets.ownerKey() }),
    }),
  );
  const csrf = cookies.docket_csrf!.value;
  const headers = {
    cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${csrf}`,
    'x-docket-csrf': csrf,
    'content-type': 'application/json',
  };
  return (mutation: string) => request(`/api/mutations/${mutation}/undo`, { headers, body: '{}' });
}

afterEach(() => d.cleanup());

describe('owner answer decisions', () => {
  beforeEach(() => start({}));

  it('writes one owner decision per answer, in the place its reach names', () => {
    const cases = [
      ['ticket', { reach: 'ticket' }, { scope_kind: 'item', scope_id: 'RCP-17', all_projects: 0 }],
      ['epic', { reach: 'epic' }, { scope_kind: 'epic', scope_id: 'RCP-1', all_projects: 0 }],
      [
        'project',
        { reach: 'project', rule: RULE },
        { scope_kind: 'project', scope_id: null, all_projects: 0 },
      ],
      [
        'all',
        { reach: 'all', rule: RULE },
        { scope_kind: 'project', scope_id: null, all_projects: 1 },
      ],
    ] as const;
    for (const [reach, more, place] of cases) {
      const id = ask(`Which amount for the ${reach}?`, more);
      const mutation = pick(id, 'Keep labels short.');
      const decision = only(id);
      expect(decision, reach).toMatchObject({
        project_key: 'RCP',
        ...place,
        authority: 'owner',
        author: 'owner',
        status: 'active',
        question_id: id,
      });
      expect(decision.title).toBe(`Which amount for the ${reach}?`);
      expect(decision.decision_md).toContain(`Which amount for the ${reach}?`);
      expect(decision.decision_md).toContain('Chose: Per 100 g');
      expect(decision.decision_md).toContain('Note: Keep labels short.');
      if (reach === 'project' || reach === 'all') expect(decision.decision_md).toContain(RULE.text);
      expect(question(id).decision_id).toBe(decision.id);
      // In the same change as the answer.
      const published = d.row<{ mutation_id: string }>(
        `SELECT mutation_id FROM events WHERE type = 'decision.published'
         AND json_extract(data, '$.decision_id') = ?`,
        decision.id,
      );
      expect(published.mutation_id).toBe(mutation);
    }
  });

  it('refuses a question without an explicit reach', () => {
    const error = refused(lead, (w) =>
      d.server.runtime.services.messages.askOwner(w, {
        id: 'RCP-17',
        run_id: lead.run_id,
        ...askForm('Which amount on the ticket?'),
      } as In<'ask_owner'>),
    );
    expect(error.code).toBe('validation');
    expect(error.message).toMatch(/Add reach/);
  });

  it('answers questions stored before reach was required at their asking item', () => {
    const beforeUpdate = (id: string) =>
      d.sql.prepare('UPDATE questions SET reach = NULL WHERE id = ?').run(id);
    const onTicket = ask('Which amount on the ticket?', { reach: 'ticket' });
    beforeUpdate(onTicket);
    pick(onTicket);
    expect(only(onTicket)).toMatchObject({ scope_kind: 'item', scope_id: 'RCP-17' });

    const producer = d.agent('codex');
    const { run_id } = d.write(producer, (w, s) =>
      s.runs.claim(w, { id: 'RCP-2', agent_label: 'dkt570-p1' } as In<'claim_lead'>),
    );
    const onEpic = ask('Which amount on the epic?', { reach: 'epic' }, 'RCP-2', {
      ...producer,
      run_id,
    });
    beforeUpdate(onEpic);
    pick(onEpic, undefined, 'RCP-2');
    expect(only(onEpic)).toMatchObject({ scope_kind: 'epic', scope_id: 'RCP-2' });
  });

  it('records "None of these" as the owner\'s own words, never as a picked option', () => {
    const id = ask('Which amount, if any?', { reach: 'ticket' });
    owner((w, s) =>
      s.questions.answer(w, {
        question_id: id,
        expected_version: question(id).revision,
        none: true,
        text: 'Show no amount at all.',
      }),
    );
    const decision = only(id);
    expect(decision.decision_md).toContain('None of the offered options was chosen.');
    expect(decision.decision_md).toContain('Show no amount at all.');
    expect(decision.decision_md).not.toContain('Chose:');
  });

  it('agents see it wherever it applies', () => {
    const ticket = ask('Which amount for the ticket?', { reach: 'ticket' });
    pick(ticket);
    receive();
    const all = ask('Which amount everywhere?', { reach: 'all', rule: RULE });
    pick(all);
    const ticketDecision = only(ticket).id;
    const allDecision = only(all).id;

    const ids = (list: readonly DecisionRecord[]) => list.map((x) => x.id);
    const reader = d.agent('codex');
    const docIds = () =>
      ids(
        (
          d.services.context.getContext(d.read(reader), {
            id: 'DOC-10',
            budget: 'large',
          }) as unknown as { decisions: DecisionRecord[] }
        ).decisions,
      );
    // Until the asking agent has its answers, they are its own to read first; the owner sees them.
    expect(docIds()).not.toContain(allDecision);
    const ownerList = d.services.decisions.list(d.read(OWNER_ACTOR), {
      project: 'DOC',
      scope: { kind: 'all' },
      include_inactive: false,
      limit: 50,
    });
    expect(ids(ownerList.items)).toEqual([allDecision]);
    receive();
    expect(docIds()).toContain(allDecision);
    // A ticket decision from its epic.
    const epicContext = d.services.context.getContext(d.read(reader), {
      id: 'RCP-1',
      budget: 'large',
    }) as unknown as { decisions: DecisionRecord[] };
    expect(ids(epicContext.decisions)).toContain(ticketDecision);
    const epicList = d.services.decisions.list(d.read(reader), {
      project: 'RCP',
      in_scope_of: 'RCP-1',
      include_inactive: false,
      limit: 50,
    });
    expect(ids(epicList.items)).toContain(ticketDecision);
    // An every-project decision in another project, as a place of its own.
    const docContext = d.services.context.getContext(d.read(reader), {
      id: 'DOC-10',
      budget: 'large',
    }) as unknown as { decisions: DecisionRecord[] };
    const seen = docContext.decisions.find((x) => x.id === allDecision);
    expect(seen?.scope).toEqual({ kind: 'all', id: null });
    expect(ids(docContext.decisions)).not.toContain(ticketDecision);
    const docList = d.services.decisions.list(d.read(reader), {
      project: 'DOC',
      include_inactive: false,
      limit: 50,
    });
    expect(ids(docList.items)).toContain(allDecision);
    const everywhere = d.services.decisions.list(d.read(reader), {
      project: 'DOC',
      scope: { kind: 'all' },
      include_inactive: false,
      limit: 50,
    });
    expect(ids(everywhere.items)).toEqual([allDecision]);
    // Not a project decision of DOC.
    const docProject = d.services.decisions.list(d.read(reader), {
      project: 'DOC',
      scope: { kind: 'project' },
      include_inactive: false,
      limit: 50,
    });
    expect(ids(docProject.items)).not.toContain(allDecision);
  });

  it('Undo removes it with the answer; an undo of the undo is refused; answering again writes one', async () => {
    const undo = await undoButton();
    const id = ask('Which amount to undo?', { reach: 'epic' });
    const mutation = pick(id);
    const decision = only(id).id;

    const res = await undo(mutation);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(decisionsOf(id)).toEqual([]);
    expect(d.rows('SELECT id FROM decision_records WHERE id = ?', decision)).toEqual([]);
    expect(question(id)).toMatchObject({ answer: null, decision_id: null });

    const undoMutation = d.row<{ mutation_id: string }>(
      `SELECT mutation_id FROM events WHERE json_extract(data, '$.undo_of') = ? LIMIT 1`,
      mutation,
    ).mutation_id;
    expect((await undo(undoMutation)).status).not.toBe(200);
    expect((await undo(mutation)).status).not.toBe(200);
    expect(decisionsOf(id)).toEqual([]);

    pick(id);
    expect(only(id).id).not.toBe(decision);
  });

  it("the owner's withdrawal of an unread answer withdraws its decision in the same change", async () => {
    const id = ask('Which amount to withdraw?', { reach: 'ticket' });
    pick(id);
    d.write(lead, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Done here.' } as never),
    );
    const { mutation_id } = owner((w, s) =>
      s.messages.withdraw(w, { question_id: id, reason: 'Not needed any more.' }),
    );
    expect(only(id).status).toBe('withdrawn');
    const undo = await undoButton();
    expect((await undo(mutation_id)).status).toBe(200);
    expect(only(id).status).toBe('active');
  });

  it('an agent recording the same answer again creates none, once the answer was given', () => {
    const id = ask('Which amount to relay?', { reach: 'epic' });
    pick(id);
    const decision = only(id);
    const relay = (by: Actor) =>
      d.write(by, (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'epic', id: 'RCP-1' },
          title: 'Amounts per 100 g',
          decision: 'The owner chose per 100 g.',
          provenance: 'relayed',
          relayed_from: `owner's answer to ${id}`,
        }),
      );
    const copy = (by: Actor) =>
      d.write(by, (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'epic', id: 'RCP-1' },
          title: 'Copied answer',
          decision: decision.decision_md,
        }),
      );
    // Before the answer was given, naming its question returns nothing of it: the
    // agent's own record is written, as for any other relay.
    const early = relay(d.agent('codex'));
    expect(early.id).not.toBe(decision.id);
    expect(JSON.stringify(early)).not.toContain('Per 100 g');
    expect(copy(d.agent('codex')).id).not.toBe(decision.id);

    receive();
    const before = d.rows('SELECT id FROM decision_records');
    expect(relay(lead).id).toBe(decision.id);
    expect(copy(d.agent('codex')).id).toBe(decision.id);
    expect(d.rows('SELECT id FROM decision_records')).toEqual(before);
  });

  it('an agent that may not read the answer sees its decision only once the answer was given', () => {
    const id = ask('Which amount for the other agent?', { reach: 'ticket' });
    pick(id, 'Round to one gram.');
    const decision = only(id);
    const reader = d.agent('codex');
    const seen = () => {
      const context = d.services.context.getContext(d.read(reader), {
        id: 'RCP-17',
        budget: 'large',
      }) as unknown as { decisions: DecisionRecord[] };
      const item = d.services.items.get(d.read(reader), { id: 'RCP-17', view: 'standard' });
      const list = d.services.decisions.list(d.read(reader), {
        project: 'RCP',
        in_scope_of: 'RCP-17',
        include_inactive: true,
        limit: 50,
      });
      return [context.decisions, item.item.decisions ?? [], list.items].map((x) =>
        x.some((r) => r.id === decision.id),
      );
    };
    expect(seen()).toEqual([false, false, false]);
    // Naming it changes nothing and gives nothing back.
    for (const write of [
      (w: WriteContext, s: Services) =>
        s.decisions.withdraw(w, { decision_id: decision.id, reason: 'Mine now.' }),
      (w: WriteContext, s: Services) =>
        s.decisions.setBuild(w, {
          decision_id: decision.id,
          building_ticket_id: null,
          expected_version: 99,
        }),
      (w: WriteContext, s: Services) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'item', id: 'RCP-17' },
          title: 'Instead',
          decision: 'Something else.',
          supersedes: decision.id,
        }),
    ]) {
      const err = d.fails(reader, write as never, 'not_found');
      expect(JSON.stringify(err)).not.toContain('Round to one gram');
    }

    receive();
    // Given to its own agent, it is an ordinary owner decision for every agent in its scope.
    expect(seen()).toEqual([true, true, true]);
    d.fails(
      reader,
      (w, s) => s.decisions.withdraw(w, { decision_id: decision.id, reason: 'Mine now.' }),
      'forbidden',
    );
  });

  it("naming an answer's decision before the answer is given tells an agent nothing", () => {
    const id = ask('Which amount should every page use?', { reach: 'project', rule: RULE });
    pick(id);
    const decision = only(id).id;
    const fake = decision.slice(0, -1) + (decision.endsWith('A') ? 'B' : 'A');
    const other = d.agent('codex');
    // A rule that replaces it, asked by its own agent before the answer reached it.
    const replacing = (target: string) => (w: WriteContext, s: Services) =>
      s.messages.askOwner(w, {
        id: 'RCP-17',
        run_id: lead.run_id!,
        ...askForm('Should every page show amounts per 100 g instead?'),
        reach: 'project',
        rule: { text: 'Amounts are shown per 100 g everywhere.', replaces: target },
      } as In<'ask_owner'>);
    // A ticket added to the started epic, whose mid-flight reason cites it.
    const { id: added } = d.write(other, (w, s) =>
      s.items.create(w, {
        project: 'RCP',
        type: 'Task',
        title: 'Synthetic per-page amounts',
        priority: 2,
        status: 'inbox',
        epic: 'RCP-1',
      }),
    );
    const cite =
      (reason: 'known_gap' | 'new_scope', target: string) => (w: WriteContext, s: Services) =>
        s.items.update(w, {
          id: added,
          midflight_reason: reason,
          midflight_note: `${target} settled this.`,
        } as never);
    const same = (a: { code: string; message: string }, b: { code: string; message: string }) =>
      expect([a.code, a.message.replaceAll(decision, '<id>')]).toEqual([
        b.code,
        b.message.replaceAll(fake, '<id>'),
      ]);
    for (const [by, write] of [
      [lead, replacing],
      [other, (t: string) => cite('known_gap', t)],
      [other, (t: string) => cite('new_scope', t)],
    ] as const) {
      same(refused(by, write(decision)), refused(by, write(fake)));
    }

    receive();
    const asked = d.write(lead, replacing(decision)) as { question_id: string };
    expect(question(asked.question_id)).toMatchObject({ rule_replaces: decision });
    d.write(other, cite('known_gap', decision));
  });

  it('the decision of a moot or withdrawn answer never reaches an agent', () => {
    d.write(OWNER_ACTOR, (w, s) =>
      s.projects.setDefaultSatisfiedWhen(w, { key: 'RCP', coordinators: ['orca-coordinator'] }),
    );
    const moot = ask('Which amount turned out moot?', { reach: 'project', rule: RULE });
    pick(moot);
    const withdrawn = ask('Which amount was withdrawn?', { reach: 'project', rule: RULE });
    pick(withdrawn);
    d.write(lead, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Handoff.' } as never),
    );
    d.write(d.agent('claude', { label: 'orca-coordinator' }), (w, s) =>
      s.messages.withdraw(w, {
        question_id: moot,
        reason: 'The dependent task is done.',
        coordinator: 'orca-coordinator',
      }),
    );
    owner((w, s) => s.messages.withdraw(w, { question_id: withdrawn, reason: 'Not needed.' }));
    // A new lead reads the item: neither answer is given, nor shown as a decision.
    const next = d.agent('codex');
    const { run_id } = d.write(next, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'dkt570-w2' } as In<'claim_lead'>),
    );
    const reader = { ...next, run_id };
    for (let n = 0; n < 2; n++) {
      const context = renderContext(
        d.services.context.getContext(d.read(reader), {
          id: 'RCP-17',
          budget: 'large',
        }) as unknown as ContextBundle,
      );
      const list = d.services.decisions.list(d.read(reader), {
        project: 'RCP',
        include_inactive: true,
        limit: 50,
      });
      for (const q of [moot, withdrawn]) {
        expect(context).not.toContain(only(q).id);
        expect(list.items.map((x) => x.id)).not.toContain(only(q).id);
      }
    }
  });

  it('"already decided" leaves out answers on the same epic, and settles the same words elsewhere', () => {
    const words = 'Should salt show in grams?';
    const id = ask(words, { reach: 'project', rule: RULE });
    pick(id);
    receive();
    // DKT-666: a follow-up in the same words on the same epic reaches the owner.
    expect(ask(words, { reach: 'project', rule: RULE })).toMatch(/^q_/);
    // On another epic the owner's decision already answers it.
    const other = d.row<{ id: string }>(
      `SELECT id FROM items WHERE project_key = 'RCP' AND type != 'Epic' AND epic_id IS NOT NULL
       AND epic_id != 'RCP-1' AND status NOT IN ('done', 'canceled') ORDER BY id LIMIT 1`,
    ).id;
    const elsewhere = d.write(d.agent('codex'), (w, s) =>
      s.messages.askOwner(w, {
        id: other,
        ...askForm(words),
        reach: 'project',
        rule: RULE,
      } as In<'ask_owner'>),
    ) as { settled?: { matches: { id: string }[] } };
    expect(elsewhere.settled?.matches.map((m) => m.id)).toContain(only(id).id);
  });

  it('never appears in Needs you', () => {
    const id = ask('Which amount for Needs you?', { reach: 'project', rule: RULE });
    pick(id);
    const decision = only(id);
    const view = JSON.stringify(d.services.views.needsYou(d.read(), { scope: 'RCP' } as never));
    expect(view).not.toContain(decision.id);
    expect(view).not.toContain(decision.title);
  });

  it('only the owner records a decision for every project', () => {
    const err = d.fails(
      lead,
      (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'all' },
          title: 'Everywhere',
          decision: 'Applies everywhere.',
        }),
      'forbidden',
    );
    expect(err.message).toContain('ask_owner');
    const mine = owner((w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'all' },
        title: 'Everywhere',
        decision: 'Applies everywhere.',
      }),
    ).result;
    expect(mine.scope).toEqual({ kind: 'all', id: null });
  });
});

describe('approvals, scope choices, known gaps and permissions keep their own record', () => {
  beforeEach(() => start({}));

  const deps = (): ServiceDeps =>
    ({ ...d.server.runtime, services: () => d.services }) as unknown as ServiceDeps;
  it.each(['outcomes', 'approval', 'scope', 'known_gaps', 'permission'] as const)(
    '%s: no second record',
    (kind) => {
      const id = ask(`Synthetic ${kind}?`, { reach: 'ticket' });
      vi.mocked(kindOf).mockReturnValue(kind);
      try {
        pick(id);
      } finally {
        vi.mocked(kindOf).mockReset();
      }
      expect(question(id).answered_at).not.toBeNull();
      expect(decisionsOf(id)).toEqual([]);
    },
  );

  it('an answer that already has its decision gets none', () => {
    const id = ask('Which amount twice?', { reach: 'ticket' });
    pick(id);
    const q = question(id);
    const before = d.rows('SELECT id FROM decision_records');
    owner((w) => records.answered(w, deps(), q));
    expect(d.rows('SELECT id FROM decision_records')).toEqual(before);
  });
});

describe("an epic's context with its tickets' answers", () => {
  beforeEach(() => start({}));

  it('lists them last: ten of them push out no other section, at any budget', () => {
    const reader = d.agent('codex');
    const context = (budget: 'small' | 'medium' | 'large') =>
      d.services.context.getContext(d.read(reader), {
        id: 'RCP-1',
        budget,
      }) as unknown as ContextBundle;
    const rest = (b: ContextBundle) => ({
      ...b,
      // The token names the newest change, and the answers on its ticket are newer.
      workflow_state: { ...b.workflow_state, token: undefined },
      decisions: undefined,
      truncated_sections: b.truncated_sections.filter((t) => !t.includes('from answers')),
    });
    const budgets = ['small', 'medium', 'large'] as const;
    const before = budgets.map(context);
    const answers: string[] = [];
    const topics = [
      'salt',
      'sugar',
      'flour',
      'butter',
      'rice',
      'pepper',
      'honey',
      'milk',
      'oats',
      'eggs',
    ];
    for (const [i, topic] of topics.entries()) {
      if (i > 0) receive();
      // Different words each time, or Docket says the question is already decided.
      const id = ask(`Should ${topic} show in grams?`, { reach: 'ticket' });
      // Long notes, so the small budget can't hold them all.
      pick(
        id,
        `Synthetic note ${i}. ${'Weigh it on the kitchen scale before cooking. '.repeat(5)}`,
      );
      answers.push(only(id).id);
    }
    receive();
    for (const [i, budget] of budgets.entries()) {
      const after = context(budget);
      expect(rest(after), budget).toEqual(rest(before[i]!));
      // The epic's own decisions first, as before; the tickets' answers after them.
      const own = before[i]!.decisions.map((x) => x.id);
      expect(after.decisions.slice(0, own.length).map((x) => x.id)).toEqual(own);
      const shown = after.decisions.slice(own.length).map((x) => x.id);
      expect(answers).toEqual(expect.arrayContaining(shown));
      if (shown.length < answers.length)
        expect(after.truncated_sections.join('\n')).toContain(
          'decisions from answers on its tickets',
        );
      const tokens = (b: ContextBundle) =>
        Math.ceil(renderContext(b, { now: new Date(d.clock.now()) }).length / 4);
      if (process.env.DOCKET_TOKEN_MEASURE === '1')
        console.info(
          `RCP-1 ${budget}: ${tokens(before[i]!)} tokens before, ${tokens(after)} after, ${shown.length} of 10 ticket answers shown`,
        );
      if (budget === 'small') expect(shown.length).toBeLessThan(10);
    }
    // With room, all ten are there.
    expect(context('large').decisions.map((x) => x.id)).toEqual(expect.arrayContaining(answers));
  });
});
