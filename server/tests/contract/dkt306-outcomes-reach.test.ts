/**
 * DKT-648: the outcomes the owner confirms apply to the epic or one of its tickets,
 * and nothing wider (FR-004). A wider one is refused with "ask this as its own
 * question", unless it names a rule question the owner answered; the old form, one
 * text, keeps working and applies to the epic (FR-034). Every agent call goes
 * through MCP; nothing is written when a call is refused. All content is synthetic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

/** In planning, with the ticket RCP-21. */
const EPIC = 'RCP-2';
const TICKET = 'RCP-21';
/** A ticket of another epic (RCP-1). */
const OTHER_TICKET = 'RCP-17';
const RULE = 'Anything a person deletes can be restored for 30 days.';

let h: ContractHarness;
const start = async (several = true) => {
  h = await startHarness({ env: several ? { DOCKET_SEVERAL_QUESTIONS: 'on' } : {} });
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
    body: JSON.stringify({ question_id, option }),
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
