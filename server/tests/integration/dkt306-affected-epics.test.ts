/**
 * How far an answer reaches, and a rule's own step (DKT-653, epic DKT-306):
 * Docket works out the open epics a rule affects, in its project or in every
 * project; the step names what the rule replaces; *Only this epic* saves the
 * same answer for the epic, with no rule; and a rule is never saved without a
 * choice. All content is synthetic.
 */
import { questionSetSchema, type QuestionEntryItem, type QuestionSet } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { In, Services } from '../../src/domain/contracts.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let lead: Actor;

const RULE = 'Amounts are shown per serving everywhere.';

function start(env: Record<string, string> = { DOCKET_SEVERAL_QUESTIONS: 'on' }) {
  d = startDomain({ env });
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'dkt653-w1' } as In<'claim_lead'>),
  );
  lead = { ...actor, run_id };
}
afterEach(() => d.cleanup());

const ask = (text: string, more: Partial<In<'ask_owner'>> = {}, id = 'RCP-17', by = lead) => {
  d.clock.advance(minutes(1));
  return (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        ...(by.run_id ? { run_id: by.run_id } : {}),
        ...more,
      } as In<'ask_owner'>),
    ) as { question_id: string }
  ).question_id;
};
const askRule = (reach: 'project' | 'all', more: Partial<In<'ask_owner'>> = {}) =>
  ask('Which amount do recipes show?', { reach, rule: { text: RULE }, ...more });
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  );
const set = (item = 'RCP-1', open?: string): QuestionSet =>
  questionSetSchema.parse(d.services.questions.set(d.read(OWNER_ACTOR), { item_id: item, open }));
const entryOf = (id: string, item = 'RCP-1'): QuestionEntryItem =>
  set(item, id).questions.find((q) => q.id === id)!;
type AnswerInput = Parameters<Services['questions']['answer']>[1];
const save = (question_id: string, more: Partial<AnswerInput>) =>
  owner((w, s) =>
    s.questions.answer(w, { question_id, expected_version: 1, ...more } as AnswerInput),
  );
const row = (id: string) =>
  d.row<{
    answer: string | null;
    answered_at: string | null;
    answer_reach: string | null;
    decision_id: string | null;
    revision: number;
  }>('SELECT * FROM questions WHERE id = ?', id);
const decision = (id: string) =>
  d.row<{ scope_kind: string; scope_id: string | null; all_projects: number; decision_md: string }>(
    'SELECT * FROM decision_records WHERE id = ?',
    id,
  );
const status = (id: string, value: string) =>
  d.sql.prepare('UPDATE items SET status = ? WHERE id = ?').run(value, id);
const affected = (id: string) => entryOf(id).rule!.affected.map((e) => e.item_id);

describe('the open epics a rule affects', () => {
  beforeEach(() => start());

  it('are those of its project being planned or built: Planning, Ready, In progress or Review', () => {
    const id = askRule('project');
    // RCP-1 is in progress, RCP-2 in planning; DOC-10 is in another project.
    expect(entryOf(id).rule).toEqual({
      text: RULE,
      affected: [
        { item_id: 'RCP-1', title: 'Meal planning MVP', project: 'RCP', status: 'progress' },
        { item_id: 'RCP-2', title: 'Pantry', project: 'RCP', status: 'planning' },
      ],
      replaces: null,
    });
    for (const open of ['ready', 'review', 'planning'] as const) {
      status('RCP-2', open);
      expect(affected(id)).toEqual(['RCP-1', 'RCP-2']);
    }
    for (const closed of ['inbox', 'done', 'canceled'] as const) {
      status('RCP-2', closed);
      expect(affected(id)).toEqual(['RCP-1']);
    }
    status('RCP-2', 'planning');
    d.sql
      .prepare("UPDATE items SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = 'RCP-2'")
      .run();
    expect(affected(id)).toEqual(['RCP-1']);
  });

  it('are those of every project for a rule for every project, its own project first', () => {
    const id = askRule('all');
    // DOC-10 is in a project the window isn't about, and no question of it is open.
    expect(entryOf(id).rule!.affected).toEqual([
      { item_id: 'RCP-1', title: 'Meal planning MVP', project: 'RCP', status: 'progress' },
      { item_id: 'RCP-2', title: 'Pantry', project: 'RCP', status: 'planning' },
      { item_id: 'DOC-10', title: 'API reference', project: 'DOC', status: 'progress' },
    ]);
    status('DOC-10', 'done');
    expect(affected(id)).toEqual(['RCP-1', 'RCP-2']);
  });

  it('are none for a question that sets no rule', () => {
    expect(entryOf(ask('Which unit?', { reach: 'epic' })).rule).toBeNull();
    expect(entryOf(ask('Which colour?', { reach: 'ticket' })).rule).toBeNull();
  });
});

describe('what a rule replaces', () => {
  beforeEach(() => start());

  it('is the decision it names, or the rule question still being asked', () => {
    const old = owner((w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'project' },
        title: 'Amounts are shown per 100 g',
        decision: 'Recipes show amounts per 100 g.',
      }),
    ).result as { id: string };
    const byDecision = askRule('project', { rule: { text: RULE, replaces: old.id } });
    expect(entryOf(byDecision).rule!.replaces).toEqual({
      kind: 'decision',
      id: old.id,
      text: 'Amounts are shown per 100 g',
    });
    const next = ask('Which amount do drinks show?', {
      reach: 'project',
      rule: { text: 'Drinks show amounts per glass.', replaces: byDecision },
    });
    expect(entryOf(next).rule!.replaces).toEqual({
      kind: 'question',
      id: byDecision,
      text: RULE,
    });
  });
});

describe('Only this epic', () => {
  beforeEach(() => start());

  it('is offered on a rule of an epic, never on a plain question, a permission or a ticket without an epic', () => {
    expect(entryOf(askRule('project')).can.only_epic).toBe(true);
    expect(entryOf(ask('Which unit?', { reach: 'epic' })).can.only_epic).toBe(false);
    const permission = ask('May I merge it?', {
      reach: 'ticket',
      gap: {
        kind: 'action',
        operation: 'merge',
        target: 'synthetic-pr-17',
        environment: 'github',
        role: 'agent',
        uncovered_field: 'exact_grant',
      },
    } as Partial<In<'ask_owner'>>);
    expect(entryOf(permission)).toMatchObject({ kind: 'permission', can: { only_epic: false } });
    // DOC-5 has no epic: its rule is offered for its project only.
    const other = d.agent('gemini');
    const { run_id } = d.write(other, (w, s) =>
      s.runs.claim(w, { id: 'DOC-5' } as In<'claim_lead'>),
    );
    const alone = ask(
      'Which pages are searched?',
      { reach: 'project', rule: { text: RULE } },
      'DOC-5',
      {
        ...other,
        run_id,
      },
    );
    expect(entryOf(alone, 'DOC-5').can.only_epic).toBe(false);
    const before = row(alone);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.questions.answer(w, {
          question_id: alone,
          expected_version: 1,
          option: 'Per serving',
          reach: 'epic',
        }),
      'validation',
    );
    expect(refusal.message).toContain('“Only this epic” needs an epic, and DOC-5 has none');
    expect(row(alone)).toEqual(before);
  });

  it('saves the same answer for the epic: the decision belongs to the epic and sets no rule', () => {
    const id = askRule('all');
    const { result } = save(id, { option: 'Per serving', note: 'Only here.', reach: 'epic' });
    const stored = row(id);
    expect(stored).toMatchObject({
      answer: 'Chose: Per serving (the recommended option). Note: Only here.',
      answer_reach: 'epic',
      revision: 2,
    });
    expect(decision(stored.decision_id!)).toMatchObject({
      scope_kind: 'epic',
      scope_id: 'RCP-1',
      all_projects: 0,
    });
    const text = decision(stored.decision_id!).decision_md;
    expect(text).toContain('Answer: Chose: Per serving (the recommended option). Note: Only here.');
    expect(text).not.toContain('Rule:');
    expect(result.questions.find((q) => q.id === id)!.answer).toMatchObject({ reach: 'epic' });
    const event = d.row<{ summary: string; data: string }>(
      "SELECT * FROM events WHERE type = 'question.answered' ORDER BY seq DESC LIMIT 1",
    );
    expect(event.summary).toMatch(
      /^You answered claude.*'s question for this epic only, so it sets no rule\.$/,
    );
    expect(JSON.parse(event.data)).toMatchObject({ question_id: id, reach: 'epic' });
  });

  it('works with "None of these" too, and the rule as asked keeps its reach and its rule', () => {
    const narrowed = askRule('project');
    save(narrowed, { none: true, text: 'Show both.', reach: 'epic' });
    expect(row(narrowed).answer_reach).toBe('epic');
    expect(decision(row(narrowed).decision_id!)).toMatchObject({ scope_kind: 'epic' });
    const kept = ask('Which amount do drinks show?', { reach: 'project', rule: { text: RULE } });
    save(kept, { option: 'Per serving' });
    expect(row(kept).answer_reach).toBeNull();
    expect(decision(row(kept).decision_id!)).toMatchObject({ scope_kind: 'project' });
    expect(decision(row(kept).decision_id!).decision_md).toContain(`Rule: ${RULE}`);
  });

  it('is refused on a question that sets no rule, and nothing is stored', () => {
    for (const reach of ['epic', 'ticket'] as const) {
      const id = ask(`Which unit for ${reach}?`, { reach });
      const before = row(id);
      const refusal = d.fails(
        OWNER_ACTOR,
        (w, s) =>
          s.questions.answer(w, {
            question_id: id,
            expected_version: 1,
            option: 'Per serving',
            reach: 'epic',
          }),
        'validation',
      );
      expect(refusal.message).toContain('“Only this epic” is only for a question that sets a rule');
      expect(row(id)).toEqual(before);
    }
  });
});

describe('a rule without a choice', () => {
  it('is refused, also through the API: its own words go in the note', () => {
    start();
    const id = askRule('project');
    const before = row(id);
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) =>
        s.questions.answer(w, { question_id: id, expected_version: 1, text: 'Per serving.' }),
      'validation',
    );
    expect(refusal.message).toContain('needs one of its choices or “None of these”');
    expect(row(id)).toEqual(before);
    // Nothing is picked for the owner: the window starts without a choice.
    expect(entryOf(id)).toMatchObject({ kind: 'rule', can: { recommendation: false } });
  });

  it('keeps today’s answer with several questions off', () => {
    start({});
    const id = askRule('project');
    owner((w, s) => s.messages.answer(w, { id: 'RCP-17', question_id: id, text: 'Per serving.' }));
    expect(row(id)).toMatchObject({ answer: 'Per serving.', answer_reach: null });
  });
});
