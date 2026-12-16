/**
 * The set one answer window shows and how it saves (DKT-651, epic DKT-306):
 * the open questions of an epic and its tickets in order, an answered one when
 * the window opens on it, "None of these", and the same effects as today's
 * route for a permission. All content is synthetic.
 */
import { questionSetSchema, type QuestionSet } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { In, Services } from '../../src/domain/contracts.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';
import { ORIGIN, parseSetCookies } from './harness.js';

let d: Domain;
let epic: Actor;
let lead: Actor;

const start = (several: 'on' | 'off' = 'on') => {
  d = startDomain({ env: { DOCKET_SEVERAL_QUESTIONS: several } });
  const claim = (client: string, id: string) => {
    const actor = d.agent(client);
    const { run_id } = d.write(actor, (w, s) => s.runs.claim(w, { id } as In<'claim_lead'>));
    return { ...actor, run_id };
  };
  epic = claim('codex', 'RCP-1');
  lead = claim('claude', 'RCP-17');
};
beforeEach(() => start());
afterEach(() => d.cleanup());

const ask = (by: Actor, id: string, text: string, more: Partial<In<'ask_owner'>> = {}) => {
  d.clock.advance(minutes(1));
  return (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        reach: id === 'RCP-1' ? 'epic' : 'ticket',
        run_id: by.run_id!,
        ...more,
      }),
    ) as { question_id: string }
  ).question_id;
};
/** Asks a question that waits for a ticket; agents can do it from DKT-647 on. */
const waits = (question: string, ticket: string) =>
  d.sql.prepare('UPDATE questions SET waits_for = ? WHERE id = ?').run(ticket, question);
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  );
const set = (item = 'RCP-1', open?: string): QuestionSet =>
  questionSetSchema.parse(d.services.questions.set(d.read(OWNER_ACTOR), { item_id: item, open }));
const save = (question_id: string, more: Record<string, unknown> = { option: 'Per 100 g' }) =>
  owner((w, s) =>
    s.questions.answer(w, { question_id, expected_version: 1, ...more } as Parameters<
      Services['questions']['answer']
    >[1]),
  );
const row = (id: string) =>
  d.row<{ answer: string | null; answer_choice: string | null; revision: number }>(
    'SELECT * FROM questions WHERE id = ?',
    id,
  );
/**
 * Gives the recommended option the name of the built-in answer, as a question can
 * have that was asked before DKT-647 reserved it.
 */
const nameFirstOption = (id: string) =>
  d.sql
    .prepare(
      'UPDATE questions SET form = replace(form, \'"Per serving"\', \'"None of these"\') WHERE id = ?',
    )
    .run(id);
const texts = (s: QuestionSet) => s.questions.map((q) => q.text);

describe('the set', () => {
  it('has every open question of the epic and its tickets: needed now first, then those that can wait', () => {
    const print = ask(epic, 'RCP-1', 'Which paper sizes must a printed plan fit?');
    // RCP-22 can wait while RCP-12, which blocks it, hasn't started.
    d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-12'").run();
    waits(print, 'RCP-22');
    ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    ask(epic, 'RCP-1', 'Who may change a shared plan?');
    ask(epic, 'RCP-1', 'What happens to a shared plan without an owner?');
    // Another epic's question is not in it.
    const other = d.agent('gemini');
    const { run_id } = d.write(other, (w, s) =>
      s.runs.claim(w, { id: 'DOC-5' } as In<'claim_lead'>),
    );
    ask({ ...other, run_id }, 'DOC-5', 'Which pages are searched?');

    const got = set();
    expect(got).toMatchObject({
      item_id: 'RCP-1',
      title: 'Meal planning MVP',
      project: 'RCP',
      // DKT-655: *Answer later* comes with several questions.
      can: { several: true, later: true, discuss: true },
      unsent: 0,
      next_ready_at: null,
    });
    expect(texts(got)).toEqual([
      'Where does the week go after a reload?',
      'Who may change a shared plan?',
      'What happens to a shared plan without an owner?',
      'Which paper sizes must a printed plan fit?',
    ]);
    expect(got.questions[0]).toMatchObject({
      item_id: 'RCP-17',
      item_title: 'Planner jumps back to the current week after reload',
      version: 1,
      kind: 'plain',
      state: 'needed',
      needed_reason: null,
      asked_by: 'claude',
      asker_gone: false,
      reach: 'ticket',
      rule: null,
      waits_for: null,
      answer: null,
      closed: null,
      can: { answer: true, answer_refusal: null, only_epic: false, recommendation: true },
    });
    expect(got.questions[0]!.form!.options.map((o) => o.label)).toEqual([
      'Per serving',
      'Per 100 g',
    ]);
    expect(got.questions[3]).toMatchObject({
      state: 'waiting',
      waits_for: { item_id: 'RCP-22', title: 'Share weekly plan link' },
    });
    // *Answer later* offers the tickets that haven't started.
    const ids = got.tickets.map((t) => t.item_id);
    expect(ids).toContain('RCP-22');
    expect(ids).not.toContain('RCP-14'); // in progress
    expect(ids).not.toContain('RCP-11'); // done
    // A ticket opens the set of its epic.
    expect(set('RCP-17')).toEqual(got);
  });

  it('of a ticket without an epic is its own questions', () => {
    const other = d.agent('gemini');
    const { run_id } = d.write(other, (w, s) =>
      s.runs.claim(w, { id: 'DOC-5' } as In<'claim_lead'>),
    );
    ask({ ...other, run_id }, 'DOC-5', 'Which pages are searched?');
    expect(set('DOC-5')).toMatchObject({ item_id: 'DOC-5', tickets: [] });
    expect(texts(set('DOC-5'))).toEqual(['Which pages are searched?']);
  });

  it('shows an answered question while its answer waits to be sent, or when it opens on it', () => {
    const id = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    ask(epic, 'RCP-1', 'Who may change a shared plan?');
    const { result } = save(id, { option: 'Per 100 g', note: 'Keep it short.' });
    // The reply to a save has it, so the window never guesses.
    expect(result).toEqual(set('RCP-1', id));
    expect(result.questions[0]).toMatchObject({
      id,
      version: 2,
      state: 'answered',
      answer: {
        text: 'Chose: Per 100 g. Note: Keep it short.',
        choice: { option: 'Per 100 g', recommended: false, note: 'Keep it short.' },
        none: false,
        note: 'Keep it short.',
        given: false,
      },
      // DKT-668: a saved answer can be changed while its item is open.
      can: { answer: true, answer_refusal: null },
    });
    expect(result.unsent).toBe(1);
    expect(result.next_ready_at).toBe(new Date(d.clock.now().getTime() + minutes(2)).toISOString());
    // DKT-652: while it waits to be sent, the last page lists it.
    expect(texts(set())).toEqual([
      'Where does the week go after a reload?',
      'Who may change a shared plan?',
    ]);
    // Sent, it shows only when the window opens on it.
    owner((w, s) => s.questions.sendNow(w, { item_id: 'RCP-1' }));
    expect(texts(set())).toEqual(['Who may change a shared plan?']);
    expect(set('RCP-1', id).questions[0]).toMatchObject({ id, state: 'answered' });
    // Opening on a question of another epic shows nothing of it.
    expect(set('DOC-10', id).questions.map((q) => q.id)).not.toContain(id);
  });

  it('says why a question it opens on is no longer asked', () => {
    const id = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    d.write(lead, (w, s) =>
      s.messages.withdraw(w, { question_id: id, reason: 'The page keeps the week now.' }),
    );
    expect(texts(set())).toEqual([]);
    expect(set('RCP-1', id).questions[0]).toMatchObject({
      state: 'closed',
      closed: { reason: 'The page keeps the week now.', replaced_by: null },
      can: {
        answer: false,
        answer_refusal: 'This question was withdrawn. It no longer needs an answer.',
      },
    });
  });

  it('says that it can not show several while the switch is off', async () => {
    await d.cleanup();
    start('off');
    ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    expect(set().can.several).toBe(false);
  });
});

describe('None of these', () => {
  const NOTHING_CHOSEN = 'None of the offered options was chosen.';
  const agentReads = () => ({
    item: d.services.items.get(d.read(lead), { id: 'RCP-17' } as In<'get_item'>).item.open_question,
    context: d.services.context.getContext(d.read(lead), { id: 'RCP-17', budget: 'small' }).item
      .open_question,
  });

  it('says that no option was chosen, with the text when there is one, and the agent reads it', () => {
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    const { result } = save(first, { none: true, text: 'Open the last week I edited.' });
    expect(result.questions.find((q) => q.id === first)!.answer).toMatchObject({
      text: `${NOTHING_CHOSEN} Note: Open the last week I edited.`,
      choice: null,
      none: true,
    });
    save(second, { none: true });
    expect(row(second)).toMatchObject({ answer: NOTHING_CHOSEN, revision: 2 });

    // DKT-650: two answers go to the agent 2 minutes after the last one.
    d.clock.advance(2 * 60_000);
    for (const read of Object.values(agentReads())) {
      expect(read).toMatchObject({
        answer: `${NOTHING_CHOSEN} Note: Open the last week I edited.`,
      });
      expect(read).not.toHaveProperty('choice');
    }
  });

  it('is not the agent’s own option of that name', () => {
    const id = ask(lead, 'RCP-17', 'Which meals does the plan repeat?');
    nameFirstOption(id);
    const picked = save(id, { option: 'None of these' });
    const choice = { option: 'None of these', recommended: true, note: null };
    const text = 'Chose: None of these (the recommended option)';
    expect(picked.result.questions.find((q) => q.id === id)!.answer).toMatchObject({
      text,
      choice,
      none: false,
    });
    for (const read of Object.values(agentReads()))
      expect(read).toMatchObject({ answer: text, choice });

    // The same question, answered with the built-in answer.
    d.sql
      .prepare(
        'UPDATE questions SET answer = NULL, answer_choice = NULL, answered_at = NULL, read_by_agent_at = NULL, revision = 1 WHERE id = ?',
      )
      .run(id);
    const none = save(id, { none: true });
    expect(none.result.questions.find((q) => q.id === id)!.answer).toMatchObject({
      text: NOTHING_CHOSEN,
      choice: null,
      none: true,
    });
    for (const read of Object.values(agentReads())) {
      expect(read).toMatchObject({ answer: NOTHING_CHOSEN });
      expect(read).not.toHaveProperty('choice');
    }
  });

  it('is refused where today’s form has no such choice, and stores nothing', () => {
    const id = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const stored = d.row<{ form: string }>('SELECT form FROM questions WHERE id = ?', id).form;
    const form = JSON.parse(stored) as Record<string, unknown>;
    const refused = (value: string | null) => {
      d.sql.prepare('UPDATE questions SET form = ? WHERE id = ?').run(value, id);
      const refusal = d.fails(
        OWNER_ACTOR,
        (w, s) => s.questions.answer(w, { question_id: id, expected_version: 1, none: true }),
        'validation',
      );
      expect(refusal.message).toBe(
        '“None of these” isn’t an answer to this question. Pick one of its choices or write your own answer.',
      );
      expect(row(id).answer).toBeNull();
    };
    refused(null); // An older question without choices.
    refused(JSON.stringify({ ...form, form: { kind: 'confirm_outcomes', outcomes: 'One.' } }));
    refused(JSON.stringify({ ...form, ready_with_gaps: { gaps: ['One.'] } }));
    refused(
      JSON.stringify({
        ...form,
        gap: {
          kind: 'action',
          operation: 'merge',
          target: 'synthetic-pr-17',
          environment: 'github',
          role: 'agent',
          uncovered_field: 'exact_grant',
        },
      }),
    );
  });
});

it('an answer to an older version is refused with the question as it is now', () => {
  const id = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
  save(id);
  const refusal = d.fails(
    OWNER_ACTOR,
    (w, s) =>
      s.questions.answer(w, { question_id: id, expected_version: 1, option: 'Per serving' }),
    'conflict',
  );
  expect(refusal.current).toMatchObject({ id, version: 2, answer: 'Chose: Per 100 g' });
  expect(row(id).answer).toBe('Chose: Per 100 g');
});

/** A permission to merge, asked with `more`; `approve` is the option that grants it. */
const askPermission = (approve: string, more: Partial<In<'ask_owner'>> = {}) => {
  const grant = {
    project: 'RCP',
    scope: { kind: 'item' as const, id: 'RCP-17' },
    descendants: [],
    operation: 'merge',
    target: 'synthetic-pr-17',
    environment: 'github',
    role: 'agent' as const,
    required_outcome: 'One synthetic merge',
    red_lines: [],
    delegated_choices: [],
    owner_only_choices: [],
    max_uses: 1,
    expires_at: new Date(d.clock.now().getTime() + 86_400_000).toISOString(),
  };
  const id = ask(lead, 'RCP-17', 'May I merge it?', {
    gap: {
      kind: 'action',
      operation: 'merge',
      target: 'synthetic-pr-17',
      environment: 'github',
      role: 'agent',
      uncovered_field: 'exact_grant',
    },
    proposed_grant: { approve_option: approve, grant },
    ...more,
  } as Partial<In<'ask_owner'>>);
  return { id, grant };
};
const grants = () => d.rows<{ operation: string }>('SELECT * FROM owner_grants');

it('the built-in “None of these” never grants, also when the option that does has that name', () => {
  const { id, grant } = askPermission('Per serving');
  nameFirstOption(id);
  for (const more of [{}, { grant }, { text: 'Not now.' }])
    expect(
      d.fails(
        OWNER_ACTOR,
        (w, s) =>
          s.questions.answer(w, { question_id: id, expected_version: 1, none: true, ...more }),
        'validation',
      ).message,
    ).toContain('isn’t an answer to this question');
  expect(grants()).toEqual([]);
  expect(row(id).answer).toBeNull();

  // The agent's own option of that name still approves, with the reviewed limits.
  save(id, { option: 'None of these', grant });
  expect(set('RCP-1', id).questions.find((q) => q.id === id)!.answer).toMatchObject({
    none: false,
    choice: { option: 'None of these' },
  });
  expect(grants()).toHaveLength(1);
});

it('a permission answered in the window has the effects it has today, and Undo takes them back', async () => {
  const { id, grant } = askPermission('Per serving');
  expect(set().questions[0]).toMatchObject({
    kind: 'permission',
    can: { recommendation: false },
  });
  // Without the reviewed limits nothing is granted.
  const refusal = d.fails(
    OWNER_ACTOR,
    (w, s) =>
      s.questions.answer(w, { question_id: id, expected_version: 1, option: 'Per serving' }),
    'validation',
  );
  expect(refusal.message).toContain('review the grant fields');

  expect(grants()).toEqual([]);
  const { mutation_id } = save(id, { option: 'Per serving', grant });
  expect(grants()).toMatchObject([{ operation: 'merge', target: 'synthetic-pr-17', max_uses: 1 }]);

  const request = (path: string, init: RequestInit) =>
    Promise.resolve(d.server.app.request(`${ORIGIN}${path}`, { method: 'POST', ...init }));
  const cookies = parseSetCookies(
    await request('/api/session/unlock', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: d.server.runtime.secrets.ownerKey() }),
    }),
  );
  const csrf = cookies.docket_csrf!.value;
  const res = await request(`/api/mutations/${mutation_id}/undo`, {
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${csrf}`,
      'x-docket-csrf': csrf,
      'content-type': 'application/json',
    },
    body: '{}',
  });
  expect(res.status, await res.clone().text()).toBe(200);
  expect(row(id).answer).toBeNull();
  expect(set().questions[0]).toMatchObject({ id, state: 'needed', version: 3 });
});
