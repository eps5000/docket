/**
 * DKT-647: what `ask_owner` accepts and refuses about how far an answer
 * reaches (FR-002, FR-003), what a question waits for (FR-005) and the old
 * plain `gap` (FR-034), with several questions on and off. Every call goes
 * through MCP. All content is synthetic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import {
  expectOk,
  expectToolError,
  startHarness,
  textOf,
  type ContractHarness,
} from './harness.js';

/** In progress, with the tickets RCP-16, RCP-17 and RCP-22. */
const EPIC = 'RCP-1';
const TICKET = 'RCP-17';
const SIBLING = 'RCP-22';
/** In planning, with the ticket RCP-21. */
const PLANNED_EPIC = 'RCP-2';
const PLANNED_TICKET = 'RCP-21';
/** A ticket without an epic. */
const ALONE = 'DOC-5';
const RULE = 'Every recipe card shows amounts per serving.';

let h: ContractHarness;
const start = async (several: boolean) => {
  h = await startHarness({
    env: several ? { DOCKET_SEVERAL_QUESTIONS: 'on' } : { DOCKET_SEVERAL_QUESTIONS: 'off' },
  });
};
afterEach(() => h.close());

type Json = Record<string, unknown>;
const { gap: PLAIN_GAP, ...FORM } = askForm('Should the recipe card show a tiny flag?');
const sql = () => h.server.runtime.db.sqlite;
// The tool itself, not `h.call`: the harness fills in a missing reach (DKT-662),
// and these tests check what Docket does with what the agent sends.
const ask = async (id: string, fields: Json = {}) =>
  (await h.a.callTool({
    name: 'ask_owner',
    arguments: { id, ...FORM, ...fields },
  })) as Awaited<ReturnType<ContractHarness['call']>>;
const row = (id: unknown) => sql().prepare('SELECT * FROM questions WHERE id = ?').get(id) as Json;
const count = () => (sql().prepare('SELECT count(*) AS n FROM questions').get() as { n: number }).n;

/** Accepted: the stored question. */
async function stored(id: string, fields: Json = {}): Promise<Json> {
  const { question_id } = expectOk(await ask(id, fields)).structured;
  expect(question_id).toEqual(expect.any(String));
  return row(question_id);
}

/** Refused, naming `field`, with nothing stored. Returns the message. */
async function refused(id: string, fields: Json, field: string): Promise<string> {
  const before = count();
  const error = expectToolError(await ask(id, fields), 'validation');
  expect(Object.keys((error.details as { fields: Json }).fields)).toContain(field);
  expect(count()).toBe(before);
  return error.message;
}

const anOwnerDecision = (project = 'RCP', status = 'active') => {
  const id = `dec_${project}${status}`;
  sql()
    .prepare(
      `INSERT INTO decision_records
         (id, project_key, scope_kind, title, decision_md, authority, author, status, created_at, updated_at)
       VALUES (?, ?, 'project', 'Amounts', 'Cards use grams.', 'owner', 'owner', ?, ?, ?)`,
    )
    .run(id, project, status, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');
  return id;
};

describe.each([
  ['on', true],
  ['off', false],
])('with several questions %s', (_name, several) => {
  describe('how far the answer reaches', () => {
    it.each([
      [TICKET, 'ticket'],
      [TICKET, 'epic'],
      [EPIC, 'epic'],
      [ALONE, 'ticket'],
    ])('%s asks with reach %s', async (id, reach) => {
      await start(several);
      expect(await stored(id, { reach })).toMatchObject({
        reach,
        rule: null,
        rule_replaces: null,
        waits_for: null,
      });
    });

    it.each(['project', 'all'])('a reach of %s is stored with its rule', async (reach) => {
      await start(several);
      expect(await stored(TICKET, { reach, rule: { text: RULE } })).toMatchObject({
        reach,
        rule: RULE,
        rule_replaces: null,
      });
    });

    it.each(['project', 'all'])('a reach of %s without its rule is refused', async (reach) => {
      await start(several);
      const message = await refused(TICKET, { reach }, 'rule');
      expect(message).toContain('rule: { text }');
      expect(message).toContain('one sentence');
      expect(message).toContain('"ticket" or "epic"');
    });

    it.each(['ticket', 'epic'])('a rule with reach %s is refused', async (reach) => {
      await start(several);
      const message = await refused(TICKET, { reach, rule: { text: RULE } }, 'reach');
      expect(message).toContain('"project" or "all"');
      expect(message).toContain('leave out rule');
    });

    it('a rule without any reach is refused, never stored as an ordinary question', async () => {
      await start(several);
      await refused(TICKET, { rule: { text: RULE } }, 'reach');
    });

    it('an unknown reach is refused with the four it can be', async () => {
      await start(several);
      expect(await refused(TICKET, { reach: 'everyone' }, 'reach')).toContain(
        '"ticket", "epic", "project", "all"',
      );
    });

    it('a ticket reach on an epic, or an epic reach without an epic, says what to use', async () => {
      await start(several);
      expect(await refused(EPIC, { reach: 'ticket' }, 'reach')).toContain('Use "epic"');
      expect(await refused(ALONE, { reach: 'epic' }, 'reach')).toContain('Use "ticket"');
    });

    it.each([
      ['two sentences', 'Cards show amounts per serving. Lists use grams.'],
      ['a second sentence in small letters', 'Cards use grams. lists use ounces.'],
      ['two lines', 'Cards show amounts per serving\nand lists use grams'],
      ['a tool ID', 'Cards follow dec_01M9TFD362629NA7ARXS12H1V6'],
      ['nothing', ' '],
      ['too much text', 'a'.repeat(301)],
    ])('a rule with %s is refused', async (_what, text) => {
      await start(several);
      await refused(TICKET, { reach: 'project', rule: { text } }, 'rule.text');
    });

    it.each([
      'Cards use metric units, e.g. Grams or ml.',
      'Apps follow Node.js v22.12, i.e. the pinned one',
      'Cards show approx. amounts with max. two decimals',
    ])('“%s” is one sentence', async (text) => {
      await start(several);
      expect(await stored(TICKET, { reach: 'project', rule: { text } })).toMatchObject({
        rule: text,
      });
    });
  });

  describe('what a rule replaces', () => {
    const rule = (replaces: string) => ({ reach: 'project', rule: { text: RULE, replaces } });

    it('is a decision that counts, or an open question about a rule', async () => {
      await start(several);
      const decision = anOwnerDecision();
      expect(await stored(TICKET, rule(decision))).toMatchObject({ rule_replaces: decision });
      const open = await stored(SIBLING, { reach: 'project', rule: { text: 'Cards use grams.' } });
      expect(await stored('RCP-16', rule(String(open.id)))).toMatchObject({
        rule_replaces: open.id,
      });
    });

    it('is refused when it names something else', async () => {
      await start(several);
      const plain = await stored(SIBLING, { reach: 'ticket' });
      for (const id of [
        'dec_missing',
        'q_missing',
        TICKET,
        String(plain.id),
        anOwnerDecision('RCP', 'withdrawn'),
        anOwnerDecision('DOC'),
      ])
        expect(await refused(TICKET, rule(id), 'rule.replaces')).toContain(id);
    });

    it('can be a decision of another project for a rule in every project', async () => {
      await start(several);
      const replaces = anOwnerDecision('DOC');
      expect(await stored(TICKET, { reach: 'all', rule: { text: RULE, replaces } })).toMatchObject({
        rule_replaces: replaces,
      });
    });
  });

  // DKT-666 makes both work with several questions on (dkt306-replace-question.test.ts).
  it(`refuses replaces and agreed ${several ? 'that name nothing of this item' : 'as not available'}`, async () => {
    await start(several);
    const { id } = await stored(SIBLING, { reach: 'ticket' });
    const message = await refused(TICKET, { reach: 'ticket', replaces: id }, 'replaces');
    expect(message).toContain(several ? `is on ${SIBLING}` : "isn't available");
    if (!several) expect(message).toContain('withdraw_decision');
    expect(
      await refused(TICKET, { reach: 'ticket', agreed: ['Per serving it is.'] }, 'agreed'),
    ).toContain(several ? 'Add replaces' : "isn't available");
  });

  describe('the old plain gap', () => {
    it('is accepted and ignored', async () => {
      await start(several);
      const question = await stored(TICKET, { reach: 'ticket', gap: PLAIN_GAP });
      expect(JSON.parse(String(question.form))).not.toHaveProperty('gap');
      expect(JSON.parse(String(question.form))).toMatchObject({ context: FORM.context });
    });

    it('is still refused when it names a protected operation', async () => {
      await start(several);
      await refused(
        TICKET,
        { reach: 'ticket', gap: { ...PLAIN_GAP, category: 'protected_operation' } },
        'gap.category',
      );
    });

    it('makes no second question of the same one', async () => {
      await start(several);
      const { id } = await stored(TICKET, { reach: 'ticket', gap: PLAIN_GAP });
      expect((await stored(TICKET, { reach: 'ticket' })).id).toBe(id);
      const other = { ...PLAIN_GAP, choice: 'Another wording.' };
      expect((await stored(TICKET, { reach: 'ticket', gap: other })).id).toBe(id);
    });
  });

  it('never takes the same question with another reach for the one that is open', async () => {
    await start(several);
    const { id } = await stored(TICKET, { reach: 'ticket' });
    for (const fields of [{ reach: 'epic' }, { reach: 'project', rule: { text: RULE } }]) {
      const before = count();
      const error = expectToolError(await ask(TICKET, fields), 'validation');
      expect(error.message).toContain('withdraw_decision');
      expect(error.details).toMatchObject({ question_id: id });
      expect(count()).toBe(before);
    }
    expect(row(id)).toMatchObject({ reach: 'ticket', rule: null });
  });

  it('a request to confirm outcomes reaches its epic, never further', async () => {
    await start(several);
    const outcomes = {
      form: { kind: 'confirm_outcomes', outcomes: 'Cards show amounts.' },
      options: [
        { ...FORM.options[0], label: 'Confirm outcomes' },
        { ...FORM.options[1], label: 'Request changes' },
      ],
    };
    const message = await refused(
      PLANNED_EPIC,
      { ...outcomes, reach: 'project', rule: { text: RULE } },
      'reach',
    );
    expect(message).toContain('"epic"');
    expect(message).toContain('question of its own');
    expect(await stored(PLANNED_EPIC, { ...outcomes, reach: 'epic' })).toMatchObject({
      reach: 'epic',
    });
  });
});

describe('with several questions on', () => {
  it.each([TICKET, EPIC])('a question on %s without a reach is refused', async (id) => {
    await start(true);
    const message = await refused(id, {}, 'reach');
    expect(message).toContain('Add reach');
    for (const reach of ['"epic"', '"project"', '"all"']) expect(message).toContain(reach);
    expect(message.includes('"ticket"')).toBe(id === TICKET);
  });

  it('a permission or planning request without a reach is told the one it can have', async () => {
    await start(true);
    const gap = {
      kind: 'action',
      operation: 'merge',
      target: 'synthetic-pr-17',
      environment: 'github',
      role: 'agent',
      uncovered_field: 'exact_grant',
    };
    const message = await refused(TICKET, { gap }, 'reach');
    expect(message).toContain('set reach to "ticket"');
    expect(message).not.toContain('"project"');
  });

  describe('what it waits for', () => {
    const waiting = (can_wait: string) => ({ reach: 'epic', can_wait });

    it('is nothing when the agent says nothing', async () => {
      await start(true);
      expect(await stored(TICKET, { reach: 'ticket' })).toMatchObject({ waits_for: null });
    });

    it.each([EPIC, TICKET])('can be a ticket of the epic, asked on %s', async (id) => {
      await start(true);
      expect(await stored(id, waiting(SIBLING))).toMatchObject({ waits_for: SIBLING });
    });

    it('can be later during planning', async () => {
      await start(true);
      expect(await stored(PLANNED_EPIC, waiting('later'))).toMatchObject({ waits_for: 'later' });
      expect(await stored(PLANNED_TICKET, waiting('later'))).toMatchObject({ waits_for: 'later' });
    });

    it('is not later once the epic is being built', async () => {
      await start(true);
      const message = await refused(TICKET, waiting('later'), 'can_wait');
      expect(message).toContain('planning');
      expect(message).toContain('Name the ticket');
    });

    it.each([
      ['a ticket of another epic', TICKET, PLANNED_TICKET, 'another epic'],
      ['a ticket without an epic', TICKET, ALONE, 'no epic'],
      ['the ticket it is on', TICKET, TICKET, 'leave can_wait out'],
      ['an epic', TICKET, EPIC, 'is an epic'],
      ['a finished ticket', TICKET, 'RCP-11', 'done'],
      ['a ticket that does not exist', TICKET, 'RCP-9999', 'No ticket'],
    ])('is not %s', async (_what, id, target, says) => {
      await start(true);
      const message = await refused(id, waiting(target), 'can_wait');
      expect(message).toContain(target);
      expect(message).toContain(says);
    });

    it('is not a canceled or archived ticket', async () => {
      await start(true);
      sql().prepare("UPDATE items SET status = 'canceled' WHERE id = ?").run(SIBLING);
      expect(await refused(TICKET, waiting(SIBLING), 'can_wait')).toContain('canceled');
      sql()
        .prepare("UPDATE items SET status = 'ready', archived_at = updated_at WHERE id = ?")
        .run(SIBLING);
      expect(await refused(TICKET, waiting(SIBLING), 'can_wait')).toContain('archived');
    });

    it('is no ticket when the question is on a ticket without an epic', async () => {
      await start(true);
      expect(await refused(ALONE, { reach: 'ticket', can_wait: 'DOC-7' }, 'can_wait')).toContain(
        'has no epic',
      );
    });

    it('is nothing for a request to confirm outcomes', async () => {
      await start(true);
      await refused(
        PLANNED_EPIC,
        {
          ...waiting('later'),
          form: { kind: 'confirm_outcomes', outcomes: 'Cards show amounts.' },
          options: [
            { ...FORM.options[0], label: 'Confirm outcomes' },
            { ...FORM.options[1], label: 'Request changes' },
          ],
        },
        'can_wait',
      );
    });

    // DKT-666: asked again with its ticket, the open question waits for that ticket.
    it('ties a question that is open already to the ticket named when it is asked again', async () => {
      await start(true);
      const { id } = await stored(TICKET, { reach: 'epic' });
      expect((await stored(TICKET, waiting(SIBLING))).id).toBe(id);
      expect(row(id)).toMatchObject({ waits_for: SIBLING });
    });
  });

  it.each([
    'None of these',
    'NONE OF THESE',
    '  none  of these. ',
    'None-of-these',
    'none of these',
  ])('refuses an option named “%s”, which the owner always has', async (label) => {
    await start(true);
    const options = [FORM.options[0], { ...FORM.options[1], label }];
    const message = await refused(TICKET, { reach: 'ticket', options }, 'options[1].label');
    expect(message).toContain('None of these');
    expect(message).toContain('another name');
  });

  it('takes an option that only contains those words', async () => {
    await start(true);
    const options = [FORM.options[0], { ...FORM.options[1], label: 'None of these two units' }];
    await stored(TICKET, { reach: 'ticket', options });
  });
});

describe('with several questions off, an agent of today', () => {
  it('asks as before, and the reach is not recorded', async () => {
    await start(false);
    expect(await stored(TICKET, { gap: PLAIN_GAP })).toMatchObject({
      reach: null,
      rule: null,
      rule_replaces: null,
      waits_for: null,
      replaces_id: null,
      agreed: null,
    });
    expect((await stored(TICKET, { gap: PLAIN_GAP })).text).toBe(FORM.question);
    expect(await stored(EPIC)).toMatchObject({ reach: null });
    expect(count()).toBeGreaterThan(1);
  });

  it('asks again without a reach for a question that has one', async () => {
    await start(false);
    const { id } = await stored(TICKET, { reach: 'ticket' });
    expect((await stored(TICKET, { gap: PLAIN_GAP })).id).toBe(id);
  });

  it('can name an option “None of these”', async () => {
    await start(false);
    await stored(TICKET, {
      options: [FORM.options[0], { ...FORM.options[1], label: 'None of these' }],
    });
  });

  it('is told that can_wait is not available', async () => {
    await start(false);
    for (const can_wait of [SIBLING, 'later']) {
      const message = await refused(TICKET, { can_wait }, 'can_wait');
      expect(message).toContain("isn't available");
      expect(message).toContain('Leave it out');
    }
  });
});

describe('the old single-text call', () => {
  it('learns how to say the reach', async () => {
    await start(false);
    const result = await h.call('ask_owner', { id: TICKET, question: 'Per serving?' });
    expect(textOf(result)).toContain('reach');
  });
});
