/**
 * DKT-666: an agent replaces a question in one call (FR-006, FR-029), asking
 * the same thing again returns the open question and can give it its ticket
 * (FR-005, FR-007), a rule names what it replaces (FR-003), and nothing new is
 * dropped as "already decided" (FR-001). With several questions off every call
 * answers as before. Every agent call goes through MCP. All content is synthetic.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ErrorCode } from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { askForm, readVersion } from '../helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

/** In progress, with the tickets RCP-16, RCP-17 and RCP-22. */
const TICKET = 'RCP-17';
const SIBLING = 'RCP-22';
const OTHER = 'RCP-16';
/** In planning, with the ticket RCP-21. */
const PLANNED_EPIC = 'RCP-2';
const PLANNED_TICKET = 'RCP-21';
/** In another epic. */
const FAR = PLANNED_TICKET;
const EPICS = ['RCP-1', PLANNED_EPIC];
const PATH = 'C:/w/dkt-666-question';
const BRANCH = 'u/rcp-17-question';
const RULE = 'Every recipe card shows amounts per serving.';
const AGREED = ['Cards show grams, not ounces.'];

let h: ContractHarness;
/** The open questions of the sample data, left out of `open()`. */
let seeded: Set<string>;
const start = async (several = true) => {
  h = await startHarness({
    env: several ? { DOCKET_SEVERAL_QUESTIONS: 'on' } : { DOCKET_SEVERAL_QUESTIONS: 'off' },
  });
  seeded = new Set(openAll());
};
afterEach(() => h.close());

type Json = Record<string, unknown>;
const sql = () => h.server.runtime.db.sqlite;
const row = (id: unknown) => sql().prepare('SELECT * FROM questions WHERE id = ?').get(id) as Json;
const count = () => (sql().prepare('SELECT count(*) AS n FROM questions').get() as { n: number }).n;
const openAll = () =>
  (
    sql()
      .prepare(
        'SELECT id FROM questions WHERE answered_at IS NULL AND withdrawn_at IS NULL ORDER BY id',
      )
      .all() as { id: string }[]
  ).map((q) => q.id);
/** The questions this test asked that are still open. */
const open = () => openAll().filter((id) => !seeded.has(id));

async function claim(id: string, label: string, client: Client = h.a): Promise<string> {
  const result = await h.call(
    'claim_lead',
    {
      id,
      agent_label: label,
      branch: BRANCH,
      workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
    },
    client,
  );
  return String(expectOk(result).structured.run_id);
}

/** The question without the old plain gap of `askForm`. */
const form = (text: string) => ({ ...askForm(text), gap: undefined });
const ask = (id: string, text: string, fields: Json = {}, client: Client = h.a) =>
  h.call(
    'ask_owner',
    { id, ...form(text), reach: EPICS.includes(id) ? 'epic' : 'ticket', ...fields },
    client,
  );
const asked = async (id: string, text: string, fields: Json = {}, client: Client = h.a) =>
  String(expectOk(await ask(id, text, fields, client)).structured.question_id);

/** Refused with `code`, naming `field` when given, with nothing stored or closed. */
async function refused(
  call: Promise<Awaited<ReturnType<typeof ask>>>,
  code: ErrorCode,
  field?: string,
): Promise<{ message: string; details: Json }> {
  const before = { count: count(), open: open() };
  const error = expectToolError(await call, code);
  if (field) expect(Object.keys((error.details as { fields: Json }).fields)).toContain(field);
  expect({ count: count(), open: open() }).toEqual(before);
  return { message: error.message, details: (error.details ?? {}) as Json };
}

const decisionId = (result: Awaited<ReturnType<typeof ask>>) =>
  String((expectOk(result).structured.decision as Json).id);
const answerRoute = (itemId: string, question_id: string, body: Json) =>
  h.server.request(`/api/items/${itemId}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id,
      ...readVersion(h.server.runtime.db.sqlite, question_id),
      ...body,
    }),
  });
const needsYou = async () =>
  JSON.stringify(await (await h.server.request('/api/needs-you?scope=all')).json());
const activity = async (id: string) =>
  JSON.stringify(await (await h.server.request(`/api/items/${id}/activity`)).json());
const events = (type: string, questionId: string) =>
  sql()
    .prepare(
      `SELECT type, summary, data, mutation_id FROM events
       WHERE type = ? AND json_extract(data, '$.question_id') = ? ORDER BY seq`,
    )
    .all(type, questionId) as { summary: string; data: string; mutation_id: string }[];

describe('replacing a question in one call', () => {
  it('closes the old one and asks the new one in one step, and both name each other', async () => {
    await start();
    const run_id = await claim(TICKET, 'cook');
    const first = await asked(TICKET, 'Which unit should cards use?', { run_id });
    expect(await needsYou()).toContain(first);

    const second = await asked(TICKET, 'Which metric unit should cards use?', {
      run_id,
      replaces: first,
    });
    expect(row(second)).toMatchObject({ replaces_id: first, agreed: null, withdrawn_at: null });
    expect(row(first)).toMatchObject({
      withdrawn_at: expect.any(String),
      withdrawn_by: 'claude · cook',
      withdrawn_reason: 'Asked again as: Which metric unit should cards use?',
      answered_at: null,
    });
    expect(open()).toEqual([second]);
    const list = await needsYou();
    expect(list).not.toContain(first);
    expect(list).toContain(second);
    // The run waits for the new question.
    expect(
      (sql().prepare('SELECT state FROM runs WHERE id = ?').get(run_id) as { state: string }).state,
    ).toBe('needs_input');

    // One step: one mutation, the old question names the new one, and the new one the old.
    const [closed] = events('question.withdrawn', first);
    const [asking] = events('question.asked', second);
    expect(closed!.mutation_id).toBe(asking!.mutation_id);
    expect(JSON.parse(closed!.data)).toMatchObject({ question_id: first, replaced_by: second });
    expect(closed!.summary).toBe(
      'claude · cook replaced a question: “Which unit should cards use?” with “Which metric unit should cards use?”',
    );
    const history = await activity(TICKET);
    expect(history).toContain('claude · cook replaced a question');
    expect(history).toContain('Which metric unit should cards use?');
  });

  it('works for a question the agent inherited from one that has ended', async () => {
    await start();
    const oldRun = await claim(TICKET, 'old-cook', h.b);
    const first = await asked(TICKET, 'Which unit should cards use?', { run_id: oldRun }, h.b);
    expectOk(await h.call('release_lead', { id: TICKET, run_id: oldRun, reason: 'Handoff.' }, h.b));
    const next = await h.connect({ name: 'claude-code', version: '1.0.0' });
    const lead = await claim(TICKET, 'new-cook', next);
    const second = await asked(
      TICKET,
      'Which metric unit should cards use?',
      { run_id: lead, replaces: first },
      next,
    );
    expect(row(first)).toMatchObject({ withdrawn_by: 'claude · new-cook' });
    expect(row(second)).toMatchObject({ run_id: lead, replaces_id: first });
    expect(open()).toEqual([second]);
  });

  it('refuses an agent that may not withdraw the question, and leaves it open', async () => {
    await start();
    const run_id = await claim(TICKET, 'cook', h.b);
    const first = await asked(TICKET, 'Which unit should cards use?', { run_id }, h.b);
    const { message, details } = await refused(
      ask(TICKET, 'Which metric unit should cards use?', { replaces: first }),
      'forbidden',
      'replaces',
    );
    expect(message).toContain('withdraw_decision (question_id, reason, coordinator)');
    expect(details).toMatchObject({ question_id: first });
  });

  it('refuses a new question that is refused for any other reason, and leaves the old one open', async () => {
    await start();
    const run_id = await claim(TICKET, 'cook');
    const first = await asked(TICKET, 'Which unit should cards use?', { run_id });
    await refused(
      ask(TICKET, 'Which metric unit should cards use?', {
        run_id,
        replaces: first,
        reach: 'project',
      }),
      'validation',
      'rule',
    );
    await refused(
      ask(TICKET, 'Which metric unit should cards use?', {
        run_id,
        replaces: first,
        can_wait: FAR,
      }),
      'validation',
      'can_wait',
    );
    expect(row(first)).toMatchObject({ withdrawn_at: null });
  });

  it('refuses an answered, a closed, a missing and another item’s question, saying what to do', async () => {
    await start();
    const run_id = await claim(TICKET, 'cook');
    const ask2 = (replaces: string) =>
      ask(TICKET, 'Which metric unit should cards use?', { run_id, replaces });

    const answered = await asked(TICKET, 'Which unit should cards use?', { run_id });
    expect((await answerRoute(TICKET, answered, { text: 'Grams.' })).status).toBe(200);
    expect((await refused(ask2(answered), 'validation', 'replaces')).message).toContain(
      'already answered',
    );
    expectOk(await h.call('get_item', { id: TICKET, run_id }));

    const closed = await asked(TICKET, 'Which scale should cards use?', { run_id });
    expectOk(
      await h.call('withdraw_decision', {
        question_id: closed,
        reason: 'No longer needed.',
        run_id,
      }),
    );
    expect((await refused(ask2(closed), 'validation', 'replaces')).message).toContain(
      'already withdrawn',
    );

    expect(
      (await refused(ask2('q_01M9SYNTHETICQUESTION000'), 'validation', 'replaces')).message,
    ).toContain('No open question');

    const elsewhere = await asked(OTHER, 'Which unit should lists use?');
    const { message } = await refused(ask2(elsewhere), 'validation', 'replaces');
    expect(message).toContain(`is on ${OTHER}`);
    expect(row(elsewhere)).toMatchObject({ withdrawn_at: null });
  });

  it('a second planning request can replace the open one', async () => {
    await start();
    const outcomes = (text: string) => ({
      form: { kind: 'confirm_outcomes', outcomes: text },
      options: [
        { ...form('x').options[0], label: 'Confirm outcomes' },
        { ...form('x').options[1], label: 'Request changes' },
      ],
    });
    const run_id = await claim(PLANNED_EPIC, 'planner');
    const first = await asked(PLANNED_EPIC, 'Are these the outcomes?', {
      run_id,
      ...outcomes('Cards show amounts.'),
    });
    expect(
      (
        await refused(
          ask(PLANNED_EPIC, 'Are these the outcomes now?', {
            run_id,
            ...outcomes('Cards show amounts per serving.'),
          }),
          'validation',
        )
      ).message,
    ).toContain(`replaces: "${first}"`);
    const second = await asked(PLANNED_EPIC, 'Are these the outcomes now?', {
      run_id,
      replaces: first,
      ...outcomes('Cards show amounts per serving.'),
    });
    expect(open()).toEqual([second]);
  });
});

describe('after a discussion', () => {
  const discussed = (id: string) =>
    sql()
      .prepare('UPDATE questions SET discussion_at = ?, discussion_text = ? WHERE id = ?')
      .run(h.server.clock.now().toISOString(), 'Let us talk about units.', id);

  it('a replacement needs the list of what was agreed', async () => {
    await start();
    const run_id = await claim(TICKET, 'cook');
    const first = await asked(TICKET, 'Which unit should cards use?', { run_id });
    discussed(first);
    const again = (more: Json) =>
      ask(TICKET, 'Which metric unit should cards use?', { run_id, replaces: first, ...more });
    expect((await refused(again({}), 'validation', 'agreed')).message).toContain(
      'agreed: the list of what was agreed',
    );
    await refused(again({ agreed: [] }), 'validation', 'agreed');
    await refused(again({ agreed: [`As said in ${first}.`] }), 'validation', 'agreed[0]');

    const second = String(expectOk(await again({ agreed: AGREED })).structured.question_id);
    expect(row(second)).toMatchObject({ replaces_id: first, agreed: JSON.stringify(AGREED) });
    expect(row(first)).toMatchObject({ withdrawn_at: expect.any(String) });
  });

  it('agreed without a question it replaces is refused', async () => {
    await start();
    await refused(
      ask(TICKET, 'Which metric unit should cards use?', { agreed: AGREED }),
      'validation',
      'agreed',
    );
  });
});

describe('asking the same thing again', () => {
  it('returns the open question and stores nothing', async () => {
    await start();
    const first = await asked(TICKET, 'Which unit should cards use?');
    const before = count();
    expect(await asked(TICKET, 'Which unit should cards use?')).toBe(first);
    expect(count()).toBe(before);
  });

  it('a ticket on the second call ties it to that ticket, also one that waited for later', async () => {
    await start();
    const first = await asked(PLANNED_EPIC, 'Which unit should cards use?', {
      can_wait: 'later',
    });
    const version = row(first).revision as number;
    expect(
      await asked(PLANNED_EPIC, 'Which unit should cards use?', { can_wait: PLANNED_TICKET }),
    ).toBe(first);
    expect(row(first)).toMatchObject({ waits_for: PLANNED_TICKET, revision: version + 1 });
    const [set] = events('question.wait_set', first);
    expect(JSON.parse(set!.data)).toMatchObject({ question_id: first, waits_for: PLANNED_TICKET });

    // Needed now, then with a ticket of its epic.
    const now = await asked(TICKET, 'Which scale should cards use?');
    expect(await asked(TICKET, 'Which scale should cards use?', { can_wait: SIBLING })).toBe(now);
    expect(row(now)).toMatchObject({ waits_for: SIBLING });
    // Leaving can_wait out says nothing about it.
    expect(await asked(TICKET, 'Which scale should cards use?')).toBe(now);
    expect(row(now)).toMatchObject({ waits_for: SIBLING });
  });

  it('another reach, rule, wait or content is another question: refused, saying how to replace it', async () => {
    await start();
    const run_id = await claim(PLANNED_EPIC, 'planner');
    const first = await asked(PLANNED_EPIC, 'Which unit should cards use?', {
      run_id,
      can_wait: PLANNED_TICKET,
    });
    const options = form('x').options.map((o, i) => (i === 0 ? { ...o, label: 'Grams' } : o));
    for (const [fields, field] of [
      [{ reach: 'project', rule: { text: RULE } }, 'reach'],
      [{ can_wait: 'later' }, 'can_wait'],
      [{ options }, 'options'],
      [{ context: 'Cards are printed now.' }, 'context'],
    ] as [Json, string][]) {
      const { message, details } = await refused(
        ask(PLANNED_EPIC, 'Which unit should cards use?', { run_id, ...fields }),
        'validation',
        field,
      );
      expect(message).toContain(`replaces: "${first}"`);
      expect(details).toMatchObject({ question_id: first });
    }
    expect(row(first)).toMatchObject({ reach: 'epic', waits_for: PLANNED_TICKET });
  });
});

describe('a rule names what it replaces', () => {
  it('an open rule question or a decision', async () => {
    await start();
    const first = await asked(TICKET, 'Should cards show amounts per serving?', {
      reach: 'project',
      rule: { text: RULE },
    });
    const second = await asked(TICKET, 'Should cards show amounts per portion?', {
      reach: 'project',
      rule: { text: 'Every recipe card shows amounts per portion.', replaces: first },
    });
    expect(row(second)).toMatchObject({ rule_replaces: first });
    // Naming it as what the rule replaces doesn't close it: the owner sees both rules.
    expect(row(first)).toMatchObject({ withdrawn_at: null });
  });
});

describe('nothing new is dropped as already decided', () => {
  const TEXT = 'Which retry attempt limit should we use?';
  const publish = async (scope: Json, title = 'Retry attempt limit') =>
    decisionId(
      await h.call('publish_decision', {
        project: 'RCP',
        scope,
        title,
        decision: 'Retry attempts stop after three failures.',
      }),
    );
  /** The decision came from the owner's answer to a question on `itemId`. */
  const fromAnswer = async (decision: string, itemId: string, given = false) => {
    const question = await asked(itemId, 'Which retry limit should the import use?');
    sql()
      .prepare('UPDATE decision_records SET question_id = ? WHERE id = ?')
      .run(question, decision);
    // DKT-570: agents see an answer's decision once its answer was given.
    if (given) {
      sql()
        .prepare(
          `UPDATE questions SET answer = 'Three.', answered_at = ?, read_by_agent_at = ? WHERE id = ?`,
        )
        .run(new Date().toISOString(), new Date().toISOString(), question);
    }
  };
  const settled = async (id: string, fields: Json = {}) =>
    expectOk(await ask(id, TEXT, fields)).structured.settled;

  it('what is settled today stays settled', async () => {
    await start();
    const decision = await publish({ kind: 'item', id: TICKET });
    expect(await settled(TICKET)).toMatchObject({ matches: [{ kind: 'decision', id: decision }] });
  });

  it('a decision from an answer on the same epic is no reason to drop a question', async () => {
    await start();
    const decision = await publish({ kind: 'epic', id: 'RCP-1' });
    await fromAnswer(decision, SIBLING);
    expect(await settled(TICKET)).toBeUndefined();
    expect(open()).toHaveLength(2);
  });

  it('a decision from an answer on another epic still settles it', async () => {
    await start();
    const decision = await publish({ kind: 'project' });
    await fromAnswer(decision, FAR, true);
    expect(await settled(TICKET)).toMatchObject({ matches: [{ id: decision }] });
  });

  it('a question that names what it replaces reaches the owner', async () => {
    await start();
    const decision = await publish({ kind: 'item', id: TICKET });
    const run_id = await claim(TICKET, 'cook');
    const first = await asked(TICKET, 'Which retry policy should we use?', { run_id });
    const replacing = expectOk(await ask(TICKET, TEXT, { run_id, replaces: first })).structured;
    expect(replacing.question_id).toEqual(expect.any(String));
    expect(replacing.settled).toBeUndefined();
    const rule = expectOk(
      await ask(TICKET, 'Should every retry attempt limit be three?', {
        run_id,
        reach: 'project',
        rule: { text: 'Retry attempts stop after three failures.', replaces: decision },
      }),
    ).structured;
    expect(rule.settled).toBeUndefined();
    expect(row(rule.question_id)).toMatchObject({ rule_replaces: decision });
  });
});

describe('a permission question', () => {
  const APPROVE = 'Yes, delete it once';
  const ACTION = {
    operation: 'delete_database',
    target: 'host:recipes-old',
    environment: 'production',
    role: 'agent',
  };
  const GAP = { kind: 'action', ...ACTION, uncovered_field: 'exact_grant' };
  const grant = (more: Json = {}) => ({
    project: 'RCP',
    scope: { kind: 'item', id: TICKET },
    descendants: [],
    ...ACTION,
    required_outcome: 'The old database is gone.',
    red_lines: [],
    delegated_choices: [],
    owner_only_choices: [],
    max_uses: 1,
    expires_at: new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    ...more,
  });
  const permission = (more: Json = {}) => ({
    gap: GAP,
    options: [
      { ...form('x').options[0], label: APPROVE },
      { ...form('x').options[1], label: 'No, keep it' },
    ],
    proposed_grant: { approve_option: APPROVE, grant: grant(more) },
  });
  const grants = async () =>
    expectOk(await h.call('list_grants', { item_id: TICKET })).structured.grants;

  it('asked again keeps its exact limits and grants nothing; other limits are another question', async () => {
    await start();
    const run_id = await claim(TICKET, 'cleaner');
    const first = await asked(TICKET, 'May I delete the old database?', {
      run_id,
      ...permission(),
    });
    const stored = row(first).form;
    expect(await asked(TICKET, 'May I delete the old database?', { run_id, ...permission() })).toBe(
      first,
    );
    expect(row(first).form).toBe(stored);
    const { message } = await refused(
      ask(TICKET, 'May I delete the old database?', {
        run_id,
        ...permission({ required_outcome: 'The old and the new database are gone.' }),
      }),
      'validation',
      'proposed_grant',
    );
    expect(message).toContain(`replaces: "${first}"`);
    expect(await grants()).toEqual([]);
  });

  describe.each([
    ['on', true],
    ['off', false],
  ])('asked again for the same action in other words, several questions %s', (_name, several) => {
    it.each<[string, () => Json, string]>([
      [
        'another question',
        () => ({ question: 'May I delete the old recipe database now?' }),
        'question',
      ],
      ['another background', () => ({ context: 'Nothing has read it for a month.' }), 'context'],
      [
        'other options',
        () => ({
          options: permission().options.map((o, i) =>
            i === 1 ? { ...o, description: 'It stays, read only.' } : o,
          ),
        }),
        'options',
      ],
      [
        'another recommendation',
        () => ({ recommendation_reason: 'The copy was checked twice.' }),
        'recommendation_reason',
      ],
    ])(
      `with %s ${several ? 'is refused with how to replace it' : 'returns the open one, as before'}`,
      async (_what, words, field) => {
        await start(several);
        const run_id = await claim(TICKET, 'cleaner');
        const first = await asked(TICKET, 'May I delete the old database?', {
          run_id,
          ...permission(),
        });
        const stored = row(first);
        const again = ask(TICKET, 'May I delete the old database?', {
          run_id,
          ...permission(),
          ...words(),
        });
        if (several) {
          const { message, details } = await refused(again, 'validation', field);
          expect(message).toContain(`replaces: "${first}"`);
          expect(details).toMatchObject({ question_id: first });
        } else expect(expectOk(await again).structured.question_id).toBe(first);
        expect(row(first)).toEqual(stored);
        expect(await grants()).toEqual([]);
      },
    );
  });

  it('once replaced it can no longer be approved, also from a page that is still open', async () => {
    await start();
    const run_id = await claim(TICKET, 'cleaner');
    const first = await asked(TICKET, 'May I delete the old database?', {
      run_id,
      ...permission(),
    });
    const second = await asked(TICKET, 'Should the old database stay?', {
      run_id,
      replaces: first,
    });
    expect(row(second)).toMatchObject({ replaces_id: first });
    expect(JSON.parse(String(row(second).form))).not.toHaveProperty('proposed_grant');
    const late = await answerRoute(TICKET, first, { option: APPROVE, grant: grant() });
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('withdrawn');
    expect(await grants()).toEqual([]);
    expectToolError(
      await h.call('reserve_grant_action', {
        item_id: TICKET,
        run_id,
        ...ACTION,
        action_key: 'delete-1',
      }),
      'forbidden',
    );
  });
});

describe('with several questions off, every call answers as before', () => {
  it('replaces and agreed are refused as not available', async () => {
    await start(false);
    const run_id = await claim(TICKET, 'cook');
    const first = await asked(TICKET, 'Which unit should cards use?', { run_id });
    for (const field of ['replaces', 'agreed'] as const) {
      const { message } = await refused(
        ask(TICKET, 'Which metric unit should cards use?', {
          run_id,
          [field]: field === 'replaces' ? first : AGREED,
        }),
        'validation',
        field,
      );
      expect(message).toBe(
        `${field} isn't available yet. Leave it out. To ask an open question in another way, withdraw it first with withdraw_decision (question_id, reason, run_id).`,
      );
    }
  });

  it('the same question with another reach is refused as before, and other content returns it', async () => {
    await start(false);
    const first = await asked(TICKET, 'Which unit should cards use?');
    const { message } = await refused(
      ask(TICKET, 'Which unit should cards use?', { reach: 'epic' }),
      'validation',
      'reach',
    );
    expect(message).toBe(
      `This question is open on ${TICKET} already, with another reach. Withdraw it with withdraw_decision (question_id, reason, run_id), then ask it again.`,
    );
    expect(
      await asked(TICKET, 'Which unit should cards use?', { context: 'Cards are printed now.' }),
    ).toBe(first);
  });

  it('a rule that names a decision it resembles is still settled by it', async () => {
    await start(false);
    const decision = decisionId(
      await h.call('publish_decision', {
        project: 'RCP',
        scope: { kind: 'item', id: TICKET },
        title: 'Retry attempt limit',
        decision: 'Retry attempts stop after three failures.',
      }),
    );
    const result = expectOk(
      await ask(TICKET, 'Which retry attempt limit should we use?', {
        reach: 'project',
        rule: { text: 'Retry attempts stop after three failures.', replaces: decision },
      }),
    ).structured;
    expect(result.settled).toMatchObject({ matches: [{ id: decision }] });
  });
});
