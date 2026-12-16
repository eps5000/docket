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
import { projectPause } from '../../src/domain/project-pause.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';
import { ORIGIN, SEVERAL_QUESTIONS_OFF, parseSetCookies } from './harness.js';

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
  d.row<{
    scope_kind: string;
    scope_id: string | null;
    all_projects: number;
    decision_md: string;
    status: string;
    version: number;
    supersedes_id: string | null;
  }>('SELECT * FROM decision_records WHERE id = ?', id);
/** An owner decision for the project, as a rule can replace. */
const publishOld = () =>
  (
    owner((w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'project' },
        title: 'Amounts are shown per 100 g',
        decision: 'Recipes show amounts per 100 g.',
      }),
    ).result as { id: string }
  ).id;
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

  it('is only what is still in force: a decision withdrawn after the question was shown is no longer named, and saving touches it not', () => {
    const old = publishOld();
    const id = askRule('project', { rule: { text: RULE, replaces: old } });
    expect(entryOf(id).rule!.replaces).toMatchObject({ kind: 'decision', id: old });
    const before = decision(old);
    owner((w, s) =>
      s.decisions.withdraw(w, {
        decision_id: old,
        expected_version: before.version,
        reason: 'Recipes no longer show amounts per 100 g.',
      }),
    );
    const withdrawn = decision(old);
    expect(withdrawn.status).toBe('withdrawn');
    expect(entryOf(id).rule!.replaces).toBeNull();
    // The window still holds version 1: the save goes through and supersedes nothing.
    const { result } = save(id, { option: 'Per serving' });
    expect(result.questions.find((q) => q.id === id)!.rule!.replaces).toBeNull();
    expect(decision(row(id).decision_id!)).toMatchObject({ supersedes_id: null, status: 'active' });
    expect(decision(old)).toEqual(withdrawn);
  });

  it('is no rule question once that one was answered or withdrawn, also between showing and saving', () => {
    for (const end of ['answered', 'withdrawn'] as const) {
      const first = ask(`Which amount do recipes show, ${end}?`, {
        reach: 'project',
        rule: { text: RULE },
      });
      const next = ask(`Which amount do drinks show, ${end}?`, {
        reach: 'project',
        rule: { text: 'Drinks show amounts per glass.', replaces: first },
      });
      expect(entryOf(next).rule!.replaces).toMatchObject({ kind: 'question', id: first });
      if (end === 'answered') save(first, { option: 'Per serving' });
      else
        d.write(lead, (w, s) =>
          s.messages.withdraw(w, { question_id: first, reason: 'Asked in another way.' }),
        );
      expect(entryOf(next).rule!.replaces).toBeNull();
      save(next, { option: 'Per serving' });
      expect(decision(row(next).decision_id!)).toMatchObject({ supersedes_id: null });
    }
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
  it('is refused: its own words go in the note (the owner API is below)', () => {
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
    start(SEVERAL_QUESTIONS_OFF);
    const id = askRule('project');
    owner((w, s) => s.messages.answer(w, { id: 'RCP-17', question_id: id, text: 'Per serving.' }));
    expect(row(id)).toMatchObject({ answer: 'Per serving.', answer_reach: null });
  });
});

describe('the owner API refuses what it may not store, and writes nothing', () => {
  beforeEach(() => start());

  /** The owner's browser: unlocked, with its cookies and CSRF header. */
  async function browser() {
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
    return async (question: string, body: Record<string, unknown>) => {
      const res = await request(`/api/questions/${question}/answer`, {
        headers,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as { error?: { code: string } } };
    };
  }
  /** Everything an answer could write. */
  const written = () => ({
    questions: d.rows('SELECT * FROM questions ORDER BY id'),
    decisions: d.rows('SELECT * FROM decision_records ORDER BY id'),
    events: d.row<{ n: number }>('SELECT COUNT(*) AS n FROM events').n,
  });
  const refuses = async (
    answer: Awaited<ReturnType<typeof browser>>,
    question: string,
    body: Record<string, unknown>,
    code: string,
  ) => {
    const before = written();
    const res = await answer(question, { expected_version: 1, option: 'Per serving', ...body });
    expect(res.body.error?.code, JSON.stringify(res.body)).toBe(code);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(written()).toEqual(before);
  };

  it('a reach other than this epic, on a rule', async () => {
    const answer = await browser();
    const id = askRule('all');
    for (const reach of ['project', 'all', 'ticket'])
      await refuses(answer, id, { reach }, 'validation');
  });

  it('Only this epic on a question that sets no rule, a permission or a ticket without an epic', async () => {
    const answer = await browser();
    await refuses(answer, ask('Which unit?', { reach: 'epic' }), { reach: 'epic' }, 'validation');
    await refuses(
      answer,
      ask('Which colour?', { reach: 'ticket' }),
      { reach: 'epic' },
      'validation',
    );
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
    await refuses(answer, permission, { reach: 'epic' }, 'validation');
    const other = d.agent('gemini');
    const { run_id } = d.write(other, (w, s) =>
      s.runs.claim(w, { id: 'DOC-5' } as In<'claim_lead'>),
    );
    const alone = ask(
      'Which pages are searched?',
      { reach: 'project', rule: { text: RULE } },
      'DOC-5',
      { ...other, run_id },
    );
    await refuses(answer, alone, { reach: 'epic' }, 'validation');
  });

  it('an answered question read before its answer, a withdrawn one and an older version', async () => {
    const answer = await browser();
    const answered = askRule('project');
    expect((await answer(answered, { expected_version: 1, option: 'Per serving' })).status).toBe(
      200,
    );
    // DKT-668: an answer can be changed, but only from the version as it is now.
    await refuses(answer, answered, { expected_version: 1, reach: 'epic' }, 'conflict');
    const withdrawn = ask('Which amount do drinks show?', {
      reach: 'project',
      rule: { text: RULE },
    });
    d.write(lead, (w, s) =>
      s.messages.withdraw(w, { question_id: withdrawn, reason: 'Asked in another way.' }),
    );
    const version = d.row<{ revision: number }>(
      'SELECT revision FROM questions WHERE id = ?',
      withdrawn,
    ).revision;
    await refuses(answer, withdrawn, { expected_version: version, reach: 'epic' }, 'conflict');
    const older = ask('Which amount do sauces show?', { reach: 'project', rule: { text: RULE } });
    await refuses(answer, older, { expected_version: 0, reach: 'epic' }, 'conflict');
  });

  it('a rule answered with text alone, without a choice', async () => {
    const answer = await browser();
    const id = askRule('project');
    await refuses(answer, id, { option: undefined, text: 'Per serving.' }, 'validation');
    await refuses(
      answer,
      id,
      { option: undefined, text: 'Per serving.', reach: 'epic' },
      'validation',
    );
  });
});

/** The owner's Undo, as the browser sends it. */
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

describe('the answer to a rule supersedes the decision it replaces', () => {
  beforeEach(() => start());

  it('in the same write, when the decision is still active at save time; the old one stays readable', () => {
    const old = publishOld();
    const id = askRule('project', { rule: { text: RULE, replaces: old } });
    const { mutation_id } = save(id, { option: 'Per serving' });
    const made = row(id).decision_id!;
    expect(decision(made)).toMatchObject({ status: 'active', supersedes_id: old });
    expect(decision(old)).toMatchObject({ status: 'superseded' });
    // The owner's list still has it, superseded by the answer's decision.
    const listed = d.services.decisions.list(d.read(OWNER_ACTOR), {
      project: 'RCP',
      include_inactive: true,
    } as Parameters<Services['decisions']['list']>[1]) as unknown as {
      items: { id: string; status: string; superseded_by_id: string | null }[];
    };
    const read = listed.items.find((x) => x.id === old);
    expect(read).toMatchObject({ status: 'superseded', superseded_by_id: made });
    // One write: the supersede is in the answer's own change.
    const events = d.rows<{ type: string; mutation_id: string }>(
      "SELECT type, mutation_id FROM events WHERE type IN ('question.answered', 'decision.superseded', 'decision.published') ORDER BY seq DESC LIMIT 3",
    );
    expect(new Set(events.map((e) => e.mutation_id))).toEqual(new Set([mutation_id]));
    expect(events.map((e) => e.type).sort()).toEqual([
      'decision.published',
      'decision.superseded',
      'question.answered',
    ]);
  });

  it('also a decision of another project, for a rule for every project', () => {
    const other = (
      owner((w, s) =>
        s.decisions.publish(w, {
          project: 'DOC',
          scope: { kind: 'project' },
          title: 'Docs show amounts per 100 g',
          decision: 'The docs show amounts per 100 g.',
        }),
      ).result as { id: string }
    ).id;
    const id = askRule('all', { rule: { text: RULE, replaces: other } });
    save(id, { option: 'Per serving' });
    expect(decision(row(id).decision_id!)).toMatchObject({ all_projects: 1, supersedes_id: other });
    expect(decision(other)).toMatchObject({ status: 'superseded' });
  });

  it('not with Only this epic, which makes no rule', () => {
    const old = publishOld();
    const id = askRule('project', { rule: { text: RULE, replaces: old } });
    save(id, { option: 'Per serving', reach: 'epic' });
    expect(decision(row(id).decision_id!)).toMatchObject({ supersedes_id: null });
    expect(decision(old)).toMatchObject({ status: 'active' });
  });

  it('not a rule question it names, which DKT-666 replaces', () => {
    const first = ask('Which amount do recipes show?', { reach: 'project', rule: { text: RULE } });
    const next = ask('Which amount do drinks show?', {
      reach: 'project',
      rule: { text: 'Drinks show amounts per glass.', replaces: first },
    });
    const before = d.rows('SELECT * FROM decision_records ORDER BY id');
    save(next, { option: 'Per serving' });
    expect(decision(row(next).decision_id!)).toMatchObject({ supersedes_id: null });
    const after = d.rows<{ id: string }>('SELECT * FROM decision_records ORDER BY id');
    expect(after.filter((r) => r.id !== row(next).decision_id)).toEqual(before);
  });

  it('Undo of the answer takes the supersede back with its decision', async () => {
    const undo = await undoButton();
    const old = publishOld();
    const id = askRule('project', { rule: { text: RULE, replaces: old } });
    const { mutation_id } = save(id, { option: 'Per serving' });
    const made = row(id).decision_id!;
    expect(decision(old).status).toBe('superseded');
    expect((await undo(mutation_id!)).status).toBe(200);
    expect(decision(old)).toMatchObject({ status: 'active' });
    expect(row(id)).toMatchObject({ answered_at: null, decision_id: null });
    expect(
      d.rows('SELECT id FROM decision_records WHERE id = ? AND status = ?', made, 'active'),
    ).toEqual([]);
  });
});

describe('a decision an answer supersedes stays in force for agents until that answer is given', () => {
  beforeEach(() => start());

  type Listed = { id: string; status: string; superseded_by_id: string | null };
  /** What an agent reads: list_decisions, in scope of a ticket, and get_context. */
  const agentReads = (reader: Actor, include_inactive = false) => {
    const list = (more: object) =>
      (
        d.services.decisions.list(d.read(reader), {
          project: 'RCP',
          include_inactive,
          limit: 50,
          ...more,
        } as Parameters<Services['decisions']['list']>[1]) as unknown as { items: Listed[] }
      ).items;
    const context = d.services.context.getContext(d.read(reader), {
      id: 'RCP-17',
      budget: 'large',
    }) as unknown as { decisions: Listed[] };
    return [list({}), list({ in_scope_of: 'RCP-17' }), list({ scope: { kind: 'project' } })].concat(
      include_inactive ? [] : [context.decisions],
    );
  };
  const shown = (reads: Listed[][], id: string) => reads.map((r) => r.find((x) => x.id === id));
  /** A rule answer held back by a second open question of the epic (DKT-650). */
  const heldAnswer = (old: string) => {
    const id = askRule('project', { rule: { text: RULE, replaces: old } });
    ask('Which unit for drinks?', { reach: 'epic' });
    save(id, { option: 'Per serving' });
    expect(row(id).answered_at).not.toBeNull();
    return { id, made: row(id).decision_id! };
  };

  it('a held answer: agents see the old decision in force, then only the new one once it is given', () => {
    const old = publishOld();
    const { made } = heldAnswer(old);
    // The owner sees it replaced at once.
    expect(decision(old).status).toBe('superseded');
    for (const reader of [lead, d.agent('codex')]) {
      const reads = agentReads(reader);
      for (const seen of shown(reads, old))
        expect(seen).toMatchObject({ status: 'active', superseded_by_id: null });
      expect(shown(reads, made)).toEqual(reads.map(() => undefined));
      // Also with the inactive ones: nothing names the answer's decision yet.
      const all = agentReads(reader, true);
      expect(shown(all, old).map((x) => x?.status)).toEqual(all.map(() => 'active'));
      expect(JSON.stringify(all)).not.toContain(made);
    }
    // Still held: reading the item gives the agent nothing yet.
    agentReads(lead);
    expect(shown(agentReads(lead), old)[0]).toMatchObject({ status: 'active' });

    owner((w, s) => s.questions.sendNow(w, { item_id: 'RCP-17' }));
    agentReads(lead); // get_context gives the answer to its agent
    for (const reader of [lead, d.agent('codex')]) {
      const reads = agentReads(reader);
      expect(shown(reads, old)).toEqual(reads.map(() => undefined));
      for (const seen of shown(reads, made)) expect(seen).toMatchObject({ status: 'active' });
      for (const seen of shown(agentReads(reader, true), old))
        expect(seen).toMatchObject({ status: 'superseded', superseded_by_id: made });
    }
  });

  it('an agent may still name it in rule.replaces, and changing it says why it waits', () => {
    // An agent's project decision the owner's answer replaces.
    const old = (
      d.write(d.agent('codex'), (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'project' },
          title: 'Amounts per 100 g for now',
          decision: 'Recipes show amounts per 100 g until the owner says.',
        }),
      ) as { id: string }
    ).id;
    const { made } = heldAnswer(old);
    const next = ask('Which amount do drinks show?', {
      reach: 'project',
      rule: { text: 'Drinks show amounts per glass.', replaces: old },
    });
    expect(next).toMatch(/^q_/);
    const err = d.fails(
      d.agent('codex'),
      (w, s) => s.decisions.withdraw(w, { decision_id: old, reason: 'Done with it.' }),
      'conflict',
    );
    expect(err.message).toMatch(/the owner answered a question that replaces it/);
    expect(JSON.stringify(err)).not.toContain(made);
    expect(decision(old).status).toBe('superseded');
  });

  it('the owner withdrawing the answer before it is given puts the old one back for everyone; Undo too', async () => {
    const old = publishOld();
    const { id, made } = heldAnswer(old);
    // The owner closes an answer only once its lead can no longer receive it.
    d.write(lead, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Done here.' } as never),
    );
    const { mutation_id } = owner((w, s) =>
      s.messages.withdraw(w, { question_id: id, reason: 'Not needed any more.' }),
    );
    expect(decision(made).status).toBe('withdrawn');
    expect(decision(old).status).toBe('active');
    for (const seen of shown(agentReads(d.agent('codex')), old))
      expect(seen).toMatchObject({ status: 'active' });
    const undo = await undoButton();
    expect((await undo(mutation_id)).status).toBe(200);
    expect(decision(made).status).toBe('active');
    expect(decision(old).status).toBe('superseded');
  });
});

describe('an answer never replaces a project pause', () => {
  beforeEach(() => start());

  const pause = (key: string) =>
    (
      owner((w, s) => s.projects.pause(w, { key, reason: `${key} waits for the new layout.` }))
        .result as { paused: { decision_id: string } }
    ).paused.decision_id;
  const NOTE = 'Kept quiet until it is given.';

  it('is refused when asked, for every reach: a pause is lifted with Resume', () => {
    const doc = pause('DOC');
    const rcp = pause('RCP');
    const cases = [
      [doc, 'all'],
      [rcp, 'project'],
      [rcp, 'all'],
    ] as const;
    for (const [paused, reach] of cases) {
      const err = d.fails(
        lead,
        (w, s) =>
          s.messages.askOwner(w, {
            id: 'RCP-17',
            ...askForm('Which amount do recipes show?'),
            run_id: lead.run_id,
            reach,
            rule: { text: RULE, replaces: paused },
          } as In<'ask_owner'>),
        'validation',
      );
      expect(err.message).toMatch(/A pause is lifted with Resume, not replaced by a rule\./);
      expect(err.details).toMatchObject({ fields: { 'rule.replaces': expect.any(String) } });
    }
  });

  it('a question stored that way shows no "It replaces" line, and saving leaves the pause', () => {
    for (const [key, reach] of [
      ['DOC', 'all'],
      ['RCP', 'project'],
      ['RCP', 'all'],
    ] as const) {
      const id = askRule(reach);
      const paused = projectPause(d.server.runtime.db, key)?.decision_id ?? pause(key);
      d.sql.prepare('UPDATE questions SET rule_replaces = ? WHERE id = ?').run(paused, id);
      expect(entryOf(id).rule!.replaces).toBeNull();
      save(id, { option: 'Per serving' });
      expect(decision(row(id).decision_id!)).toMatchObject({ supersedes_id: null });
      expect(decision(paused).status).toBe('active');
      expect(projectPause(d.server.runtime.db, key)?.decision_id).toBe(paused);
    }
  });

  it('no pause reason or project_paused error carries a held answer’s text', () => {
    const id = askRule('project');
    ask('Which unit for drinks?', { reach: 'epic' });
    const paused = pause('RCP');
    d.sql.prepare('UPDATE questions SET rule_replaces = ? WHERE id = ?').run(paused, id);
    save(id, { option: 'Per serving', note: NOTE });
    const reader = d.agent('codex');
    const seen = () => {
      const err = d.fails(
        reader,
        (w, s) => s.runs.claim(w, { id: 'RCP-18', agent_label: 'other' } as In<'claim_lead'>),
        'project_paused',
      );
      expect(err.message).toContain('RCP waits for the new layout.');
      return [
        JSON.stringify(err),
        JSON.stringify(projectPause(d.server.runtime.db, 'RCP')),
        JSON.stringify(
          d.services.context.getContext(d.read(reader), { id: 'RCP-17', budget: 'large' }),
        ),
      ];
    };
    for (const text of seen()) expect(text).not.toContain(NOTE);
    owner((w, s) => s.questions.sendNow(w, { item_id: 'RCP-17' }));
    d.services.context.getContext(d.read(lead), { id: 'RCP-17', budget: 'large' });
    // Given, the answer is an ordinary decision; the pause is still the owner's own.
    for (const text of seen().slice(0, 2)) expect(text).not.toContain(NOTE);
    expect(decision(paused).status).toBe('active');
  });
});

describe('an agent recording an answer again while its replacement is held (DKT-570 dedupe)', () => {
  beforeEach(() => start());

  it('gets the answer’s decision back, before and after the replacement is given, and nothing is written', () => {
    // A first rule, answered and given to its agent.
    const first = askRule('project');
    save(first, { option: 'Per serving' });
    d.services.context.getContext(d.read(lead), { id: 'RCP-17', budget: 'large' });
    const kept = row(first).decision_id!;
    const text = decision(kept).decision_md;
    // Its replacement, held back by a second open question.
    const next = ask('Which amount do recipes show now?', {
      reach: 'project',
      rule: { text: 'Amounts are shown per portion everywhere.', replaces: kept },
    });
    ask('Which unit for drinks?', { reach: 'epic' });
    save(next, { option: 'Per serving' });
    const made = row(next).decision_id!;
    expect(decision(kept).status).toBe('superseded');

    const relay = (by: Actor, question: string) =>
      d.write(by, (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'project' },
          title: 'Amounts per serving',
          decision: 'The owner chose per serving.',
          provenance: 'relayed',
          relayed_from: `owner's answer to ${question}`,
        }),
      ) as { id: string; status: string; superseded_by_id: string | null };
    const copy = (by: Actor, md: string) =>
      d.write(by, (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'project' },
          title: 'Copied answer',
          decision: md,
        }),
      ) as { id: string; status: string; superseded_by_id: string | null };
    const before = d.rows('SELECT id, status FROM decision_records ORDER BY id');

    // Held: the first answer's decision is still in force for agents.
    for (const by of [lead, d.agent('codex')]) {
      for (const got of [relay(by, first), copy(by, text)]) {
        expect(got).toMatchObject({ id: kept, status: 'active', superseded_by_id: null });
        expect(JSON.stringify(got)).not.toContain(made);
      }
    }
    expect(d.rows('SELECT id, status FROM decision_records ORDER BY id')).toEqual(before);

    // Given: the first is superseded by the second, and both come back as they are.
    owner((w, s) => s.questions.sendNow(w, { item_id: 'RCP-17' }));
    d.services.context.getContext(d.read(lead), { id: 'RCP-17', budget: 'large' });
    const madeText = decision(made).decision_md;
    for (const by of [lead, d.agent('codex')]) {
      for (const got of [relay(by, first), copy(by, text)])
        expect(got).toMatchObject({ id: kept, status: 'superseded', superseded_by_id: made });
      for (const got of [relay(by, next), copy(by, madeText)])
        expect(got).toMatchObject({ id: made, status: 'active' });
    }
    expect(d.rows('SELECT id, status FROM decision_records ORDER BY id')).toEqual(before);
  });
});
