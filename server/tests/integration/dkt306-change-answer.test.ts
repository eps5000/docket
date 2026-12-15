/**
 * DKT-668: the owner changes an answer while its item is open (FR-013). Before
 * an agent has it, the new answer simply replaces it; after, the agent is told
 * once, with "changed" and both answers, also after a takeover, and the
 * coordinator gets a new relay (FR-018). The new decision replaces the old one,
 * which stays readable, and agents follow the old one until the new answer is
 * given (FR-023, DKT-653's inForce). A save against an older version is
 * refused with the current one and stores nothing (FR-014). Outcomes,
 * approvals, permissions and Docket's own questions keep their own way back
 * (FR-021). Changing works with several questions off and on. All content is
 * synthetic.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { questionSetSchema, type QuestionSet } from '@docket/shared';
import type { In, Services } from '../../src/domain/contracts.js';
import { kindOf, type StoredQuestion } from '../../src/domain/questions/state.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { ORIGIN, parseSetCookies } from './harness.js';

const SWITCHES = [
  ['off', {}],
  ['on', { DOCKET_SEVERAL_QUESTIONS: 'on' }],
] as const;

let d: Domain;
let lead: Actor;

function start(env: Record<string, string>, coordinator = false) {
  d = startDomain({ env });
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'dkt668-w1' } as In<'claim_lead'>),
  );
  lead = { ...actor, run_id };
  if (coordinator)
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(
        JSON.stringify({ name: 'codex', dispatch_id: 'ctx_synthetic', session_id: 'sess-codex' }),
        run_id,
      );
}
afterEach(() => d.cleanup());

const ask = (text: string, more: Partial<In<'ask_owner'>> = {}, by = lead) =>
  (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id: 'RCP-17',
        ...askForm(text),
        reach: 'ticket',
        ...(by.run_id ? { run_id: by.run_id } : {}),
        ...more,
      } as In<'ask_owner'>),
    ) as { question_id: string }
  ).question_id;
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  );
type AnswerInput = Parameters<Services['questions']['answer']>[1];
const question = (id: string) => d.row<StoredQuestion>('SELECT * FROM questions WHERE id = ?', id);
/** Save an answer, first or changed, with the version the owner read. */
const save = (question_id: string, more: Partial<AnswerInput>) =>
  owner((w, s) =>
    s.questions.answer(w, {
      question_id,
      expected_version: question(question_id).revision,
      ...more,
    } as AnswerInput),
  );
const set = (open: string): QuestionSet =>
  questionSetSchema.parse(
    d.services.questions.set(d.read(OWNER_ACTOR), { item_id: 'RCP-17', open }),
  );
const entry = (id: string) => set(id).questions.find((q) => q.id === id)!;

type Seen = { id: string; answer: string | null };
/** What an agent reading the item is given (`get_context` marks it given, DKT-649). */
const reads = (by: Actor = lead): Seen[] => {
  const { item } = d.services.context.getContext(d.read(by), { id: 'RCP-17', budget: 'large' });
  const shown = [...(item.questions ?? []), ...(item.open_question ? [item.open_question] : [])];
  return shown.filter((q) => q.answer !== null);
};
const answerOf = (id: string, by: Actor = lead) => reads(by).find((q) => q.id === id)?.answer;

interface DecisionRow {
  id: string;
  status: string;
  supersedes_id: string | null;
  decision_md: string;
}
const decisionsOf = (id: string) =>
  d.rows<DecisionRow>(
    'SELECT * FROM decision_records WHERE question_id = ? ORDER BY created_at, id',
    id,
  );
type Listed = { id: string; status: string; superseded_by_id: string | null };
/** What an agent reads of the decisions of RCP-17. */
const agentDecisions = (reader: Actor, include_inactive = false) =>
  (
    d.services.decisions.list(d.read(reader), {
      project: 'RCP',
      in_scope_of: 'RCP-17',
      include_inactive,
      limit: 50,
    } as Parameters<Services['decisions']['list']>[1]) as unknown as { items: Listed[] }
  ).items;

const statusOf = (id: string) =>
  d.row<{ status: string }>('SELECT status FROM decision_records WHERE id = ?', id).status;
/** How the owner reads a decision (the Decisions page). */
const ownerDecision = (id: string) => {
  const r = d.read(OWNER_ACTOR);
  const { items } = d.services.decisions.list(r, {
    project: 'RCP',
    include_inactive: true,
    limit: 100,
  } as Parameters<Services['decisions']['list']>[1]);
  return d.services.decisions.ownerRead(r, items).find((x) => x.id === id)!;
};
/** A project decision a rule can name. */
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

/** Everything a save could write. */
const written = () =>
  JSON.stringify([
    d.rows('SELECT * FROM questions ORDER BY id'),
    d.rows('SELECT * FROM decision_records ORDER BY id'),
    d.rows('SELECT * FROM question_relays ORDER BY id'),
    d.row<{ n: number }>('SELECT COUNT(*) AS n FROM events').n,
  ]);

/** The refusal a write gets, whatever its code. */
function refused(fn: () => unknown) {
  try {
    fn();
  } catch (err) {
    return err as { code: string; message: string; current?: Record<string, unknown> };
  }
  throw new Error('expected a refusal');
}

/** The owner's browser: unlocked, with its cookies and CSRF header. */
async function browser() {
  const request = (path: string, init: RequestInit) =>
    Promise.resolve(d.server.app.request(`${ORIGIN}${path}`, init));
  const cookies = parseSetCookies(
    await request('/api/session/unlock', {
      method: 'POST',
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
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await request(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: res.status,
      body: (await res.json()) as {
        mutation_id?: string;
        set?: QuestionSet;
        error?: { code: string; message: string };
      },
    };
  };
  return {
    get: (path: string) => call('GET', path),
    post: (path: string, body: unknown) => call('POST', path, body),
  };
}

describe.each(SWITCHES)('with several questions %s', (_name, env) => {
  beforeEach(() => start(env, true));

  it('before an agent has it, the new answer simply replaces the old one', () => {
    const id = ask('Which amount does the card show?');
    save(id, { option: 'Per serving' });
    const first = decisionsOf(id)[0]!;
    save(id, { option: 'Per 100 g', note: 'People compare recipes.' });

    // The agent only ever gets the new one, once, with no word of a change.
    const given = answerOf(id);
    expect(given).toBe('Chose: Per 100 g. Note: People compare recipes.');
    expect(given).not.toMatch(/Per serving|[Cc]hanged/);
    expect(answerOf(id)).toBeUndefined();

    // One decision is in force, with the new answer; the old one never reached an agent.
    const now = decisionsOf(id);
    expect(now.filter((x) => x.status === 'active')).toHaveLength(1);
    expect(now.find((x) => x.status === 'active')!.decision_md).toContain('Per 100 g');
    expect(question(id).decision_id).toBe(now.find((x) => x.status === 'active')!.id);
    for (const reader of [lead, d.agent('codex')])
      expect(JSON.stringify(agentDecisions(reader, true))).not.toContain(first.id);
    // The owner reads it as replaced by the new answer's decision, in the Decisions and the history.
    const current = question(id).decision_id!;
    expect(statusOf(first.id)).toBe('superseded');
    expect(ownerDecision(first.id).superseded_by_id).toBe(current);
    const history = d.row<{ type: string; summary: string; data: string }>(
      `SELECT type, summary, data FROM events WHERE json_extract(data, '$.decision_id') = ?
        ORDER BY seq DESC LIMIT 1`,
      first.id,
    );
    expect(history.type).toBe('decision.superseded');
    expect(history.summary).toMatch(/replaced by the new answer/);
    expect(JSON.parse(history.data)).toMatchObject({ superseded_by: current });
  });

  it('after an agent has it, the agent is told once with both answers and the old decision is replaced', () => {
    const id = ask('Which amount does the card show?');
    save(id, { option: 'Per serving' });
    expect(answerOf(id)).toMatch(/^Chose: Per serving/);
    const old = question(id).decision_id!;
    const firstRelay = question(id).relay_id;
    expect(firstRelay).not.toBeNull();

    save(id, { option: 'Per 100 g' });
    // The owner sees it replaced at once, and the old one stays readable.
    const made = question(id).decision_id!;
    expect(made).not.toBe(old);
    expect(decisionsOf(id).map((x) => [x.id, x.status, x.supersedes_id])).toEqual([
      [old, 'superseded', null],
      [made, 'active', old],
    ]);
    // Agents follow the old one until the new answer is given.
    for (const reader of [lead, d.agent('codex')]) {
      const listed = agentDecisions(reader);
      expect(listed.find((x) => x.id === old)).toMatchObject({
        status: 'active',
        superseded_by_id: null,
      });
      expect(listed.find((x) => x.id === made)).toBeUndefined();
    }
    // The coordinator gets a new relay for it, never the same one twice.
    expect(question(id).relay_id).not.toBeNull();
    expect(question(id).relay_id).not.toBe(firstRelay);
    expect(
      d.rows("SELECT seq FROM events WHERE type = 'question.relayed' AND item_id = 'RCP-17'"),
    ).toHaveLength(2);

    // Told once: "changed", and both answers.
    const told = answerOf(id)!;
    expect(told).toMatch(/^Chose: Per 100 g/);
    expect(told).toContain('changed');
    expect(told).toContain('Chose: Per serving');
    expect(answerOf(id)).toBeUndefined();
    // Then only the new decision.
    const listed = agentDecisions(lead);
    expect(listed.find((x) => x.id === old)).toBeUndefined();
    expect(listed.find((x) => x.id === made)).toMatchObject({ status: 'active' });
    expect(agentDecisions(lead, true).find((x) => x.id === old)).toMatchObject({
      status: 'superseded',
      superseded_by_id: made,
    });
  });

  it('a second change before the agent has the first one: told once, from what it had', () => {
    const id = ask('Which amount does the card show?');
    save(id, { option: 'Per serving' });
    answerOf(id);
    const old = question(id).decision_id!;
    save(id, { option: 'Per 100 g' });
    const between = question(id).decision_id!;
    save(id, { option: 'Per serving', note: 'Portions are what people eat.' });
    const made = question(id).decision_id!;

    const told = answerOf(id)!;
    expect(told).toMatch(
      /^Chose: Per serving \(the recommended option\)\. Note: Portions are what people eat\./,
    );
    expect(told).toContain('changed');
    expect(told).not.toContain('Per 100 g');
    expect(answerOf(id)).toBeUndefined();
    // The answer in between never reached an agent: the owner sees it replaced by the
    // new answer, agents never see it. The one the agent had is replaced as usual.
    expect(
      Object.fromEntries(decisionsOf(id).map((x) => [x.id, [x.status, x.supersedes_id]])),
    ).toEqual({
      [old]: ['superseded', null],
      [between]: ['superseded', old],
      [made]: ['active', old],
    });
    expect(ownerDecision(between).superseded_by_id).toBe(made);
    expect(JSON.stringify(agentDecisions(lead, true))).not.toContain(between);
  });

  it('after a takeover, the agent that leads now is told once', () => {
    const id = ask('Which amount does the card show?');
    save(id, { option: 'Per serving' });
    answerOf(id);
    d.write(lead, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Handing over.' }),
    );
    const actor = d.agent('codex');
    const { run_id } = d.write(actor, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'dkt668-w2' } as In<'claim_lead'>),
    );
    const next = { ...actor, run_id };
    save(id, { text: 'Show both, per serving first.' });
    const told = answerOf(id, next)!;
    expect(told).toMatch(/^Show both, per serving first\./);
    expect(told).toContain('Chose: Per serving');
    expect(answerOf(id, next)).toBeUndefined();
  });

  it('refuses a save against an older version with the current one, and stores nothing', () => {
    const id = ask('Which amount does the card show?');
    save(id, { option: 'Per serving' });
    const read = question(id).revision;
    save(id, { option: 'Per 100 g' });
    for (const stale of [1, read]) {
      const before = written();
      const err = refused(() =>
        owner((w, s) =>
          s.questions.answer(w, {
            question_id: id,
            expected_version: stale,
            option: 'Per serving',
          }),
        ),
      );
      expect(err.code).toBe('conflict');
      expect(err.current).toMatchObject({
        id,
        version: question(id).revision,
        answer: 'Chose: Per 100 g',
      });
      expect(written()).toBe(before);
    }
  });

  it('refuses the same answer again, and stores nothing', () => {
    const id = ask('Which amount does the card show?');
    save(id, { option: 'Per serving' });
    const before = written();
    expect(refused(() => save(id, { option: 'Per serving' })).code).toBe('validation');
    expect(written()).toBe(before);
  });

  it('is offered in the set and on the decision while the item is open; not once it is closed', () => {
    const id = ask('Which amount does the card show?');
    save(id, { none: true, text: 'Let me choose in settings.' });
    const shown = entry(id);
    expect(shown.can).toMatchObject({ answer: true, answer_refusal: null });
    expect(shown.answer).toMatchObject({ none: true, note: 'Let me choose in settings.' });
    const decision = () => {
      const r = d.read(OWNER_ACTOR);
      const { items } = d.services.decisions.list(r, {
        project: 'RCP',
        in_scope_of: 'RCP-17',
        limit: 50,
      } as Parameters<Services['decisions']['list']>[1]);
      return d.services.decisions
        .ownerRead(r, items)
        .find((x) => x.id === question(id).decision_id)!;
    };
    expect(decision().question).toEqual({ id, item_id: 'RCP-17', can_change: true });
    // The item page's Decisions read it the same way, and its answers offer it too.
    const page = () => d.services.views.itemDetail(d.read(OWNER_ACTOR), { id: 'RCP-17' });
    const onPage = page().decisions.find((x) => x.id === question(id).decision_id);
    expect(onPage?.question).toEqual({ id, item_id: 'RCP-17', can_change: true });
    const listed = () => page().questions?.answers.find((a) => a.question_id === id);
    expect(listed()).toMatchObject({
      item_id: 'RCP-17',
      question: 'Which amount does the card show?',
      version: question(id).revision,
      answer: { none: true, note: 'Let me choose in settings.' },
      can_change: true,
    });

    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-17'").run();
    expect(entry(id).can.answer).toBe(false);
    expect(entry(id).can.answer_refusal).toContain('closed');
    expect(decision().question?.can_change).toBe(false);
    expect(listed()?.can_change).toBe(false);
    const before = written();
    const err = refused(() => save(id, { option: 'Per 100 g' }));
    expect(err.message).toContain('closed');
    expect(written()).toBe(before);
  });

  it('Undo of a change puts the earlier answer, its decision and its relay back', async () => {
    const id = ask('Which amount does the card show?');
    save(id, { option: 'Per serving' });
    answerOf(id);
    const before = question(id);
    const relays = d.rows('SELECT * FROM question_relays ORDER BY id');
    const { mutation_id } = save(id, { option: 'Per 100 g' });
    const api = await browser();
    expect((await api.post(`/api/mutations/${mutation_id}/undo`, {})).status).toBe(200);
    expect(question(id)).toMatchObject({
      answer: before.answer,
      answer_choice: before.answer_choice,
      read_by_agent_at: before.read_by_agent_at,
      relay_id: before.relay_id,
      decision_id: before.decision_id,
    });
    expect(decisionsOf(id).map((x) => x.status)).toEqual(['active']);
    expect(d.rows('SELECT * FROM question_relays ORDER BY id')).toEqual(relays);
    // The agent has the earlier answer already and is told nothing more.
    expect(answerOf(id)).toBeUndefined();
  });
});

describe('the decision a rule names is worked out from the answers', () => {
  beforeEach(() => start({ DOCKET_SEVERAL_QUESTIONS: 'on' }, true));

  type Reach = 'epic' | 'full';
  type Step = 'give' | 'widen' | 'narrow' | 'withdraw';
  /** What decides it: the answer as it is now, the last one given, and a withdrawal. */
  interface Model {
    now: Reach;
    given: Reach | null;
    withdrawn: boolean;
  }
  const RULE = 'Recipes show amounts per serving.';
  const ROWS: [Reach, Step[]][] = [
    ['epic', ['widen']],
    ['epic', ['give', 'widen']],
    ['full', ['narrow']],
    // Review 2, finding 1: both in force for agents until the new answer is given.
    ['full', ['give', 'narrow', 'give']],
    // Finding 2: widened after it was given, narrowed again before it was given again.
    ['epic', ['give', 'widen', 'narrow', 'give']],
    ['epic', ['widen', 'narrow']],
    ['full', ['narrow', 'widen']],
    ['full', ['give', 'narrow', 'widen', 'give']],
    ['epic', ['give', 'widen', 'give', 'narrow', 'give']],
    // Finding 3: narrowed after it was given, then withdrawn.
    ['full', ['give', 'narrow', 'withdraw']],
    ['epic', ['give', 'widen', 'withdraw']],
    ['full', ['withdraw']],
  ];

  for (const [first, steps] of ROWS) {
    it(`${first}, then ${steps.join(', ')}: both views at each step, and Undo of each`, () => {
      const named = publishOld();
      const id = ask('Which amount do recipes show?', {
        reach: 'project',
        rule: { text: RULE, replaces: named },
      });
      const reader = d.agent('codex');
      const reach = (r: Reach) => (r === 'epic' ? { reach: 'epic' as const } : {});
      save(id, { option: 'Per serving', ...reach(first) });
      let model: Model = { now: first, given: null, withdrawn: false };
      let released = false;

      const check = (m: Model, at: string) => {
        const ruled = !m.withdrawn && m.now === 'full';
        expect(statusOf(named), `owner, ${at}`).toBe(ruled ? 'superseded' : 'active');
        if (ruled) expect(ownerDecision(named).superseded_by_id, at).toBe(question(id).decision_id);
        const mine = decisionsOf(id);
        expect(
          mine.filter((x) => x.status === 'active').length,
          `owner's answer decisions in force, ${at}`,
        ).toBe(m.withdrawn ? 0 : 1);
        const seen = agentDecisions(reader);
        const agentRuled = !m.withdrawn && m.given === 'full';
        expect(
          seen.some((x) => x.id === named),
          `agents, ${at}`,
        ).toBe(!agentRuled);
        expect(
          seen.filter((x) => mine.some((y) => y.id === x.id)).length,
          `agents' answer decisions in force, ${at}`,
        ).toBe(!m.withdrawn && m.given ? 1 : 0);
        if (agentRuled)
          expect(
            agentDecisions(reader, true).find((x) => x.id === named)?.superseded_by_id,
            at,
          ).toBeTruthy();
      };
      check(model, 'first answer');

      const run = (step: Exclude<Step, 'give'>) => {
        if (step === 'withdraw') {
          // Released once: an answer its lead can receive is closed as moot, not withdrawn.
          if (!released)
            d.write(lead, (w, s) =>
              s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Done here.' }),
            );
          released = true;
          return owner((w, s) =>
            s.messages.withdraw(w, { question_id: id, reason: 'Not needed any more.' }),
          ).mutation_id;
        }
        return save(id, { option: 'Per serving', ...reach(step === 'widen' ? 'full' : 'epic') })
          .mutation_id;
      };
      const after = (m: Model, step: Step): Model =>
        step === 'give'
          ? { ...m, given: m.now }
          : step === 'withdraw'
            ? { ...m, withdrawn: true }
            : { ...m, now: step === 'widen' ? 'full' : 'epic' };

      for (const [i, step] of steps.entries()) {
        const at = `step ${i + 1}, ${step}`;
        if (step === 'give') {
          expect(answerOf(id), at).toBeDefined();
          model = after(model, step);
          check(model, at);
          continue;
        }
        const mutation_id = run(step);
        check(after(model, step), at);
        owner((w, s) => s.undo.undo(w, { mutation_id }));
        check(model, `${at}, undone`);
        run(step);
        model = after(model, step);
        check(model, `${at}, again`);
      }
    });
  }
});

describe('what keeps its own way back', () => {
  beforeEach(() => start({ DOCKET_SEVERAL_QUESTIONS: 'on' }));

  /** What makes Docket's forms what they are, put on an answered question. */
  const FORMS = [
    [
      'outcomes',
      '$.form',
      { kind: 'confirm_outcomes', outcomes: 'A card shows one amount.' },
      /back to Planning/,
    ],
    [
      'approval',
      '$.form',
      {
        kind: 'approve_planning_set',
        documents: [
          { name: 'spec.md', document_version_id: 'dv_01SYNTHETICSPEC' },
          { name: 'plan.md', document_version_id: 'dv_01SYNTHETICPLAN' },
        ],
      },
      /back to Planning/,
    ],
    [
      'scope',
      '$.scope_decision',
      { ticket_id: 'RCP-17', reasons: ['letter'] },
      /into or out of the epic/,
    ],
    ['known_gaps', '$.ready_with_gaps', { gaps: ['No print view yet.'] }, /back to Planning/],
  ] as const;
  it.each(FORMS)(
    '%s: refused, saying what to do instead, and nothing is stored',
    (kind, path, form, way) => {
      const id = ask('Which amount does the card show?');
      save(id, { option: 'Per serving' });
      d.sql
        .prepare('UPDATE questions SET form = json_set(form, ?, json(?)) WHERE id = ?')
        .run(path, JSON.stringify(form), id);
      expect(kindOf(question(id))).toBe(kind);
      expect(entry(id).can.answer).toBe(false);
      expect(entry(id).can.answer_refusal).toMatch(way);
      const before = written();
      const err = refused(() => save(id, { option: 'Per 100 g' }));
      expect(err.message).toMatch(way);
      expect(written()).toBe(before);
    },
  );

  it('a permission: refused, saying how to take it back, and nothing is stored', () => {
    const id = ask('May I merge it?', {
      gap: {
        kind: 'action',
        operation: 'merge',
        target: 'synthetic-pr-17',
        environment: 'github',
        role: 'agent',
        uncovered_field: 'exact_grant',
      },
    });
    save(id, { option: 'Per 100 g' });
    expect(question(id).answered_at).not.toBeNull();
    expect(entry(id).can.answer_refusal).toMatch(/Withdraw/);
    const before = written();
    expect(refused(() => save(id, { option: 'Per serving' })).message).toMatch(/Withdraw/);
    expect(written()).toBe(before);
  });
});

describe('the owner routes work with several questions off', () => {
  beforeEach(() => start({}));

  it('read the set with the answered question, change the answer and take it back', async () => {
    const api = await browser();
    const id = ask('Which amount does the card show?');
    save(id, { option: 'Per serving' });
    const read = await api.get(`/api/items/RCP-17/questions?open=${id}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const version = read.body.set!.questions.find((q) => q.id === id)!.version;
    const changed = await api.post(`/api/questions/${id}/answer`, {
      expected_version: version,
      option: 'Per 100 g',
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(question(id).answer).toBe('Chose: Per 100 g');
    const before = written();
    const stale = await api.post(`/api/questions/${id}/answer`, {
      expected_version: version,
      option: 'Per serving',
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({
      code: 'conflict',
      current: { id, version: question(id).revision, answer: 'Chose: Per 100 g' },
    });
    expect(written()).toBe(before);

    // Undo takes the change back while that is possible, with the version read.
    const now = changed.body.set!.questions.find((q) => q.id === id)!.version;
    const undone = await api.post(`/api/questions/${id}/undo`, { expected_version: now });
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(question(id).answer).toMatch(/^Chose: Per serving/);
    const again = await api.post(`/api/questions/${id}/undo`, {
      expected_version: question(id).revision,
    });
    expect(again.status).toBe(409);
  });
});
