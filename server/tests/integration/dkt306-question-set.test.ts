/**
 * The set one answer window shows and how it saves (DKT-651, epic DKT-306):
 * the open questions of an epic and its tickets in order, an answered one when
 * the window opens on it, "None of these", and the same effects as today's
 * route for a permission. All content is synthetic.
 */
import { NONE_OF_THESE, questionSetSchema, type QuestionSet } from '@docket/shared';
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
      s.messages.askOwner(w, { id, ...askForm(text), run_id: by.run_id!, ...more }),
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
      can: { several: true, later: false, discuss: false },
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
      reach: null,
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

  it('shows an answered question only when it opens on it, with its answer', () => {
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
        given: false,
      },
      can: { answer: false, answer_refusal: 'You already answered this question.' },
    });
    expect(result.unsent).toBe(1);
    expect(result.next_ready_at).toBe(new Date(d.clock.now().getTime() + minutes(2)).toISOString());
    expect(texts(set())).toEqual(['Who may change a shared plan?']);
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
  it('is stored as the choice, with the text when there is one, and the agent reads it', () => {
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    const { result } = save(first, { none: true, text: 'Open the last week I edited.' });
    expect(result.questions.find((q) => q.id === first)!.answer).toMatchObject({
      text: 'Chose: None of these. Note: Open the last week I edited.',
      choice: { option: NONE_OF_THESE, recommended: false, note: 'Open the last week I edited.' },
      none: true,
    });
    save(second, { none: true });
    expect(row(second)).toMatchObject({ answer: 'Chose: None of these', revision: 2 });

    const item = d.services.items.get(d.read(lead), { id: 'RCP-17' } as In<'get_item'>).item;
    expect(item.open_question).toMatchObject({
      answer: 'Chose: None of these. Note: Open the last week I edited.',
      choice: { option: NONE_OF_THESE, recommended: false, note: 'Open the last week I edited.' },
    });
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

it('a permission answered in the window has the effects it has today, and Undo takes them back', async () => {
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
    proposed_grant: { approve_option: 'Per serving', grant },
  } as Partial<In<'ask_owner'>>);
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

  const grants = () => d.rows<{ operation: string }>('SELECT * FROM owner_grants');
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
