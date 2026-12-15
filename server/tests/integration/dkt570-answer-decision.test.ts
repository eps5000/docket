/**
 * DKT-570: the owner's answer is a decision in the owner's name, where the
 * answer applies, written in the same change as the answer. Live at merge, so
 * every case runs with several questions off and on. All content is synthetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DecisionRecord } from '@docket/shared';
import type { In, ServiceDeps, Services } from '../../src/domain/contracts.js';
import * as records from '../../src/domain/questions/records.js';
import { kindOf, type StoredQuestion } from '../../src/domain/questions/state.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { ORIGIN, parseSetCookies } from './harness.js';

vi.mock('../../src/domain/questions/state.js', async (original) => {
  const real = await original<typeof import('../../src/domain/questions/state.js')>();
  return { ...real, kindOf: vi.fn(real.kindOf) };
});

const SWITCHES = [
  ['off', {}],
  ['on', { DOCKET_SEVERAL_QUESTIONS: 'on' }],
] as const;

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
      option: 'Per 100 g',
      ...(note ? { note } : {}),
    }),
  ).mutation_id;
const question = (id: string) => d.row<StoredQuestion>('SELECT * FROM questions WHERE id = ?', id);
const decisionsOf = (questionId: string) =>
  d.rows<DecisionRow>('SELECT * FROM decision_records WHERE question_id = ?', questionId);
const only = (questionId: string) => {
  const rows = decisionsOf(questionId);
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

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

describe.each(SWITCHES)('with several questions %s', (_name, env) => {
  beforeEach(() => start(env));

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

  it('without a recorded reach it goes on the item that asked', () => {
    if (env !== SWITCHES[0][1]) return; // A missing reach is refused with the switch on.
    const onTicket = ask('Which amount on the ticket?');
    pick(onTicket);
    expect(only(onTicket)).toMatchObject({ scope_kind: 'item', scope_id: 'RCP-17' });

    const producer = d.agent('codex');
    const { run_id } = d.write(producer, (w, s) =>
      s.runs.claim(w, { id: 'RCP-1', agent_label: 'dkt570-p1' } as In<'claim_lead'>),
    );
    const onEpic = ask('Which amount on the epic?', {}, 'RCP-1', { ...producer, run_id });
    pick(onEpic, undefined, 'RCP-1');
    expect(only(onEpic)).toMatchObject({ scope_kind: 'epic', scope_id: 'RCP-1' });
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
    const all = ask('Which amount everywhere?', { reach: 'all', rule: RULE });
    pick(all);
    const ticketDecision = only(ticket).id;
    const allDecision = only(all).id;

    const ids = (list: readonly DecisionRecord[]) => list.map((x) => x.id);
    const reader = d.agent('codex');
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
    });
    expect(ids(docList.items)).toContain(allDecision);
    const everywhere = d.services.decisions.list(d.read(reader), {
      project: 'DOC',
      scope: { kind: 'all' },
      include_inactive: false,
    });
    expect(ids(everywhere.items)).toEqual([allDecision]);
    // Not a project decision of DOC.
    const docProject = d.services.decisions.list(d.read(reader), {
      project: 'DOC',
      scope: { kind: 'project' },
      include_inactive: false,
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

  it('an agent recording the same answer again creates none', () => {
    const id = ask('Which amount to relay?', { reach: 'epic' });
    pick(id);
    const decision = only(id);
    const before = d.rows('SELECT id FROM decision_records');
    const relayed = d.write(lead, (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'epic', id: 'RCP-1' },
        title: 'Amounts per 100 g',
        decision: 'The owner chose per 100 g.',
        provenance: 'relayed',
        relayed_from: `owner's answer to ${id}`,
      }),
    );
    expect(relayed.id).toBe(decision.id);
    const copied = d.write(lead, (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'epic', id: 'RCP-1' },
        title: 'Copied answer',
        decision: decision.decision_md,
      }),
    );
    expect(copied.id).toBe(decision.id);
    expect(d.rows('SELECT id FROM decision_records')).toEqual(before);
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
