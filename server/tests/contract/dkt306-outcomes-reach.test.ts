/**
 * DKT-648: the outcomes the owner confirms apply to the epic or one of its tickets,
 * and nothing wider (FR-004). A wider one is refused with "ask this as its own
 * question", unless it names a rule question the owner answered; the old form, one
 * text, keeps working and applies to the epic (FR-034). Every agent call goes
 * through MCP; nothing is written when a call is refused. All content is synthetic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { askForm, readVersion } from '../helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

/** In planning, with the ticket RCP-21. */
const EPIC = 'RCP-2';
const TICKET = 'RCP-21';
/** A ticket of another epic (RCP-1). */
const OTHER_TICKET = 'RCP-17';
const RULE = 'Anything a person deletes can be restored for 30 days.';

let h: ContractHarness;
const start = async (several = true) => {
  h = await startHarness({
    env: several ? { DOCKET_SEVERAL_QUESTIONS: 'on' } : { DOCKET_SEVERAL_QUESTIONS: 'off' },
  });
};
afterEach(() => h.close());

type Json = Record<string, unknown>;
const sql = () => h.server.runtime.db.sqlite;
// Its plain gap is accepted and ignored (DKT-647).
const FORM = askForm('Do these outcomes say what you want?');
const OPTIONS = [
  { ...FORM.options[0], label: 'Confirm outcomes' },
  { ...FORM.options[1], label: 'Request changes' },
];
const outcomesAsk = (outcomes: unknown) => ({
  id: EPIC,
  ...FORM,
  options: OPTIONS,
  reach: 'epic',
  form: { kind: 'confirm_outcomes', outcomes },
});
const ask = (outcomes: unknown) => h.call('ask_owner', outcomesAsk(outcomes));
/** Everything a refused call could have written. */
const written = () =>
  sql()
    .prepare(
      `SELECT (SELECT count(*) FROM questions) AS questions,
              (SELECT count(*) FROM planning_approvals) AS approvals,
              (SELECT count(*) FROM decision_records) AS decisions,
              (SELECT max(seq) FROM events) AS events`,
    )
    .get();
const storedForm = (id: unknown) =>
  JSON.parse(
    (sql().prepare('SELECT form FROM questions WHERE id = ?').get(id) as { form: string }).form,
  ).form as { kind: string; outcomes: unknown };

/** Accepted: the stored outcomes. */
async function accepted(outcomes: unknown) {
  const question_id = expectOk(await ask(outcomes)).structured.question_id;
  expect(question_id).toEqual(expect.any(String));
  return { question_id: String(question_id), form: storedForm(question_id) };
}

/** Refused, naming `field`, with nothing written. Returns the message. */
async function refused(outcomes: unknown, field: string): Promise<string> {
  const before = written();
  const error = expectToolError(await ask(outcomes), 'validation');
  expect(Object.keys((error.details as { fields: Json }).fields)).toContain(field);
  expect(written()).toEqual(before);
  return error.message;
}

async function ownerAnswers(itemId: string, question_id: string, option: string) {
  const response = await h.server.request(`/api/items/${itemId}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question_id, ...readVersion(sql(), question_id), option }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

/** A rule question on the epic, asked by this agent; answered and read when told so. */
async function ruleQuestion(
  how: { answer?: 'rule' | 'only_epic' | false; read?: boolean; reach?: 'project' | 'all' } = {},
) {
  const { answer = 'rule', read = true, reach = 'project' } = how;
  const question_id = String(
    expectOk(
      await h.call('ask_owner', {
        id: EPIC,
        ...askForm('Should deleted things be kept for 30 days?'),
        reach,
        rule: { text: RULE },
      }),
    ).structured.question_id,
  );
  if (answer === 'rule') await ownerAnswers(EPIC, question_id, 'Per serving');
  if (answer === 'only_epic') {
    const response = await h.server.request(`/api/questions/${question_id}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_version: 1, option: 'Per serving', reach: 'epic' }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
  }
  if (read) expectOk(await h.call('get_item', { id: EPIC }));
  return question_id;
}

describe('with several questions on', () => {
  it('takes a list, each outcome for the epic or one of its tickets', async () => {
    await start();
    const list = [
      { text: 'You can send a list to anyone.', reach: 'epic' },
      { text: 'Ticked-off items move to the bottom.', reach: 'ticket', ticket: TICKET },
    ];
    const { question_id, form } = await accepted(list);
    expect(form).toEqual({ kind: 'confirm_outcomes', outcomes: list });
    expect(
      sql().prepare('SELECT kind FROM planning_approvals WHERE question_id = ?').get(question_id),
    ).toEqual({ kind: 'outcomes' });
  });

  it.each([
    ['project', 'all of RCP'],
    ['all', 'every project'],
  ])('refuses an outcome for %s: ask this as its own question', async (reach, where) => {
    await start();
    const message = await refused(
      [
        { text: 'You can send a list to anyone.', reach: 'epic' },
        { text: 'Deleted things are kept for 30 days everywhere.', reach },
      ],
      'form.outcomes[1].reach',
    );
    expect(message).toContain('ask this as its own question');
    expect(message).toContain(where);
    // The refusal names the way out: a rule question the owner answered.
    expect(message).toContain('question');
    expect(message).toContain('rule');
  });

  it('accepts a rule the owner answered in its own question, apart, with when', async () => {
    await start();
    const rule = await ruleQuestion();
    const decidedAt = (
      sql().prepare('SELECT answered_at AS at FROM questions WHERE id = ?').get(rule) as {
        at: string;
      }
    ).at;
    const { form } = await accepted([
      { text: 'You can send a list to anyone.', reach: 'epic' },
      { text: 'Deleted things are kept for 30 days.', reach: 'project', question: rule },
    ]);
    expect(form.outcomes).toEqual([
      { text: 'You can send a list to anyone.', reach: 'epic' },
      {
        text: 'Deleted things are kept for 30 days.',
        reach: 'project',
        question: rule,
        decided_at: decidedAt,
      },
    ]);
  });

  describe('a forged wider outcome is refused, and nothing is written', () => {
    const wider = (question: string, reach = 'project') => [
      { text: 'You can send a list to anyone.', reach: 'epic' },
      { text: 'Deleted things are kept for 30 days.', reach, question },
    ];
    const forged = async (question: string, reach = 'project') => {
      const message = await refused(wider(question, reach), 'form.outcomes[1].question');
      expect(message).toContain('ask this as its own question');
      return message;
    };

    it('a made-up question', async () => {
      await start();
      await forged('q_01ZZZZZZZZZZZZZZZZZZZZZZZZ');
    });

    it('a rule question nobody answered yet', async () => {
      await start();
      await forged(await ruleQuestion({ answer: false, read: false }));
    });

    it('an answer the agent has not been given yet reads like a made-up question', async () => {
      await start();
      const unread = await forged(await ruleQuestion({ read: false }));
      expect(unread).toBe(await forged('q_01ZZZZZZZZZZZZZZZZZZZZZZZZ'));
    });

    it('a rule the owner limited to this epic', async () => {
      await start();
      await forged(await ruleQuestion({ answer: 'only_epic' }));
    });

    it('an answered question that sets no rule', async () => {
      await start();
      const plain = String(
        expectOk(
          await h.call('ask_owner', {
            id: EPIC,
            ...askForm('Should a shared list show who changed it?'),
            reach: 'epic',
          }),
        ).structured.question_id,
      );
      await ownerAnswers(EPIC, plain, 'Per serving');
      expectOk(await h.call('get_item', { id: EPIC }));
      await forged(plain);
    });

    it('a rule for the project, said to be for every project', async () => {
      await start();
      await forged(await ruleQuestion(), 'all');
    });
  });

  it.each([
    ['without a ticket', { reach: 'ticket' }, 'form.outcomes[0].ticket'],
    [
      'a ticket of another epic',
      { reach: 'ticket', ticket: OTHER_TICKET },
      'form.outcomes[0].ticket',
    ],
    ['the epic named as its ticket', { reach: 'ticket', ticket: EPIC }, 'form.outcomes[0].ticket'],
    ['a ticket with reach epic', { reach: 'epic', ticket: TICKET }, 'form.outcomes[0].ticket'],
    [
      'a rule question with reach epic',
      { reach: 'epic', question: 'q_01ZZZZZZZZZZZZZZZZZZZZZZZZ' },
      'form.outcomes[0].question',
    ],
  ])('refuses an outcome %s', async (_name, fields, field) => {
    await start();
    await refused([{ text: 'Ticked-off items move to the bottom.', ...fields }], field);
  });

  it('refuses a list of rules without an outcome of the epic', async () => {
    await start();
    const rule = await ruleQuestion();
    const message = await refused(
      [{ text: 'Deleted things are kept for 30 days.', reach: 'project', question: rule }],
      'form.outcomes',
    );
    expect(message).toContain('at least one outcome');
  });

  it('keeps the old form, one text, for the epic (FR-034)', async () => {
    await start();
    const { form } = await accepted('Share a list. Keep it when its maker leaves.');
    expect(form.outcomes).toBe('Share a list. Keep it when its maker leaves.');
  });

  it('the record of what was confirmed names each outcome with its reach, rules apart', async () => {
    await start();
    const rule = await ruleQuestion();
    const { question_id } = await accepted([
      { text: 'You can send a list to anyone.', reach: 'epic' },
      { text: 'Ticked-off items move to the bottom.', reach: 'ticket', ticket: TICKET },
      { text: 'Deleted things are kept for 30 days.', reach: 'project', question: rule },
    ]);
    await ownerAnswers(EPIC, question_id, 'Confirm outcomes');
    const { decision_md } = sql()
      .prepare(
        `SELECT d.decision_md FROM decision_records d
         JOIN planning_approvals p ON p.decision_id = d.id WHERE p.question_id = ?`,
      )
      .get(question_id) as { decision_md: string };
    expect(decision_md).toBe(
      [
        `The owner confirmed the outcomes in question ${question_id}:`,
        `1. You can send a list to anyone. (for ${EPIC})`,
        `2. Ticked-off items move to the bottom. (for ${TICKET} only)`,
        '',
        'Rules agreed on the way, each in its own question; confirming the outcomes does not change them:',
        `- Deleted things are kept for 30 days. (a rule for all of RCP, question ${rule})`,
      ].join('\n'),
    );
  });
});

interface ShownForm {
  options: { label: string; recommended?: boolean }[];
  recommendation_reason: string;
  form: { outcomes: Json[] };
}

describe('at confirmation, each reach is worked out again from what is stored now', () => {
  const LIST = (rule: string) => [
    { text: 'You can send a list to anyone.', reach: 'epic' },
    { text: 'Ticked-off items move to the bottom.', reach: 'ticket', ticket: TICKET },
    { text: 'Deleted things are kept for 30 days.', reach: 'project', question: rule },
  ];
  const confirm = (question_id: string) =>
    h.server.request(`/api/items/${EPIC}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question_id,
        ...readVersion(sql(), question_id),
        option: 'Confirm outcomes',
      }),
    });
  /** The outcomes as the owner sees them now, in Needs you, the window and the item page. */
  async function shownForm(question_id: string): Promise<ShownForm> {
    const needs = (await (await h.server.request('/api/needs-you?scope=all')).json()) as {
      for_you_now: { question_id?: string; form?: ShownForm }[];
    };
    const row = needs.for_you_now.find((entry) => entry.question_id === question_id);
    const page = (await (await h.server.request(`/api/items/${EPIC}`)).json()) as {
      question_form: ShownForm | null;
    };
    const entry = (
      (await (await h.server.request(`/api/items/${EPIC}/questions`)).json()) as {
        set: { questions: { id: string; form?: ShownForm | null }[] };
      }
    ).set.questions.find((q) => q.id === question_id);
    expect(row?.form).toBeDefined();
    expect(page.question_form).toEqual(row?.form);
    expect(entry?.form).toEqual(row?.form);
    return row!.form!;
  }
  const shown = async (question_id: string) => (await shownForm(question_id)).form.outcomes;
  /** A changed form: Request changes is recommended, and says why; Confirm isn't. */
  /** A changed form keeps what the agent asked: its options and its recommendation. */
  async function keepsTheAgentsForm(question_id: string) {
    const form = await shownForm(question_id);
    expect(form.options.map((o) => [o.label, o.recommended === true])).toEqual([
      ['Confirm outcomes', true],
      ['Request changes', false],
    ]);
    expect(form.recommendation_reason).toBe(FORM.recommendation_reason);
  }
  /** Refused as a conflict that says what changed; nothing written, still to answer. */
  async function conflict(question_id: string, says: string) {
    const before = written();
    const response = await confirm(question_id);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(response.status, JSON.stringify(body)).toBe(409);
    expect(body.error.code).toBe('conflict');
    expect(body.error.message).toContain(says);
    expect(body.error.message).toContain('Nothing was saved');
    expect(written()).toEqual(before);
    expect(
      sql().prepare('SELECT answered_at FROM questions WHERE id = ?').get(question_id),
    ).toEqual({ answered_at: null });
    expect(
      sql()
        .prepare('SELECT approved_at, decision_id FROM planning_approvals WHERE question_id = ?')
        .get(question_id),
    ).toEqual({ approved_at: null, decision_id: null });
  }

  it('a rule the owner narrowed to this epic since: a conflict, shown for the epic', async () => {
    await start();
    const rule = await ruleQuestion();
    const { question_id } = await accepted(LIST(rule));
    const { revision } = sql().prepare('SELECT revision FROM questions WHERE id = ?').get(rule) as {
      revision: number;
    };
    const narrowed = await h.server.request(`/api/questions/${rule}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_version: revision, option: 'Per serving', reach: 'epic' }),
    });
    expect(narrowed.status, await narrowed.clone().text()).toBe(200);
    await conflict(question_id, 'for this epic only');
    expect((await shown(question_id))[2]).toEqual({
      text: 'Deleted things are kept for 30 days.',
      reach: 'epic',
      question: rule,
      changed: 'You answered its rule question for this epic only, so it applies to this epic now.',
    });
    await keepsTheAgentsForm(question_id);
  });

  it('a changed answer to the rule since: a conflict', async () => {
    await start();
    const rule = await ruleQuestion();
    const { question_id } = await accepted(LIST(rule));
    const { revision } = sql().prepare('SELECT revision FROM questions WHERE id = ?').get(rule) as {
      revision: number;
    };
    const changed = await h.server.request(`/api/questions/${rule}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_version: revision, option: 'Per 100 g' }),
    });
    expect(changed.status, await changed.clone().text()).toBe(200);
    await conflict(question_id, 'You changed your answer to its rule question');
    expect((await shown(question_id))[2]).toMatchObject({
      reach: 'project',
      changed: 'You changed your answer to its rule question after these outcomes were asked.',
    });
    await keepsTheAgentsForm(question_id);
  });

  it('a rule question that no longer sets the rule: shown for the epic, with why', async () => {
    await start();
    const rule = await ruleQuestion();
    const { question_id } = await accepted(LIST(rule));
    // Nothing the owner does today takes a given rule back; the row is set as it would be.
    sql()
      .prepare(
        "UPDATE questions SET withdrawn_at = answered_at, withdrawn_reason = 'x' WHERE id = ?",
      )
      .run(rule);
    await conflict(question_id, 'no longer sets a rule');
    // The chip says the reach it has now, as the text does.
    expect((await shown(question_id))[2]).toEqual({
      text: 'Deleted things are kept for 30 days.',
      reach: 'epic',
      question: rule,
      changed: 'Its rule question no longer sets a rule, so it applies to this epic now.',
    });
    await keepsTheAgentsForm(question_id);
  });

  describe("Request changes on a changed form is the owner's own choice, with why in its note", () => {
    const reason = [
      'These outcomes changed since the agent asked.',
      'Outcome 3: You answered its rule question for this epic only, so it applies to this epic now.',
    ].join('\n');
    async function requestChanges(note?: string) {
      await start();
      const rule = await ruleQuestion();
      const { question_id, form: asked } = await accepted(LIST(rule));
      const { revision } = sql()
        .prepare('SELECT revision FROM questions WHERE id = ?')
        .get(rule) as { revision: number };
      const narrowed = await h.server.request(`/api/questions/${rule}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expected_version: revision, option: 'Per serving', reach: 'epic' }),
      });
      expect(narrowed.status).toBe(200);
      const response = await h.server.request(`/api/items/${EPIC}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          question_id,
          ...readVersion(sql(), question_id),
          option: 'Request changes',
          ...(note ? { note } : {}),
        }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(
        sql()
          .prepare('SELECT invalidated_reason FROM planning_approvals WHERE question_id = ?')
          .get(question_id),
      ).toEqual({ invalidated_reason: 'changes_requested' });
      // The record keeps the form the agent asked.
      expect(storedForm(question_id)).toEqual(asked);
      const saved = sql()
        .prepare('SELECT form, answer_choice FROM questions WHERE id = ?')
        .get(question_id) as { form: string; answer_choice: string };
      expect(
        (JSON.parse(saved.form) as { options: { label: string; recommended?: boolean }[] }).options
          .filter((o) => o.recommended)
          .map((o) => o.label),
      ).toEqual(['Confirm outcomes']);
      return JSON.parse(saved.answer_choice) as Json;
    }

    it("with the owner's words: the reason first, their words kept", async () => {
      expect(await requestChanges('Ask me about the rule again.')).toEqual({
        option: 'Request changes',
        recommended: false,
        note: `${reason}\n\nAsk me about the rule again.`,
      });
    });

    it('without a note: the reason is the note', async () => {
      expect(await requestChanges()).toEqual({
        option: 'Request changes',
        recommended: false,
        note: reason,
      });
    });

    it('a note that already has the reason keeps it once', async () => {
      expect(await requestChanges(`${reason}\n\nAsk me again.`)).toMatchObject({
        note: `${reason}\n\nAsk me again.`,
      });
    });
  });

  it('a ticket moved out of the epic since: a conflict, shown as no longer its ticket', async () => {
    await start();
    // A ticket of its own, with no links that would keep it in the epic.
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Task',
          title: 'Ticked-off items move to the bottom',
          status: 'planning',
          epic: EPIC,
        }),
      ).structured.item as { id: string }
    ).id;
    const list = LIST(await ruleQuestion()).map((entry, i) =>
      i === 1 ? { ...entry, ticket } : entry,
    );
    const { question_id } = await accepted(list);
    const { version } = sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as {
      version: number;
    };
    expectOk(await h.call('update_item', { id: ticket, expected_version: version, epic: 'RCP-1' }));
    await conflict(question_id, `${ticket} is no longer a ticket of ${EPIC}`);
    expect((await shown(question_id))[1]).toEqual({
      text: 'Ticked-off items move to the bottom.',
      reach: 'ticket',
      ticket,
      changed: `${ticket} is no longer a ticket of ${EPIC}.`,
    });
  });

  it('nothing changed: shown as asked, and confirms as before', async () => {
    await start();
    const rule = await ruleQuestion();
    const { question_id, form } = await accepted(LIST(rule));
    expect(await shown(question_id)).toEqual(form.outcomes);
    expect((await shownForm(question_id)).options[0]).toMatchObject({
      label: 'Confirm outcomes',
      recommended: true,
    });
    const response = await confirm(question_id);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(
      sql()
        .prepare(
          'SELECT approved_at IS NOT NULL AS approved FROM planning_approvals WHERE question_id = ?',
        )
        .get(question_id),
    ).toEqual({ approved: 1 });
  });
});

describe('with several questions off', () => {
  it('keeps the old form as before', async () => {
    await start(false);
    const { form } = await accepted('Share a list.');
    expect(form).toEqual({ kind: 'confirm_outcomes', outcomes: 'Share a list.' });
  });

  it('refuses a list as not available yet, and writes nothing', async () => {
    await start(false);
    const message = await refused(
      [{ text: 'You can send a list to anyone.', reach: 'epic' }],
      'form.outcomes',
    );
    expect(message).toContain('one text');
  });
});
