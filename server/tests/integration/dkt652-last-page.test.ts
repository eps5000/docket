/**
 * DKT-652: the last page of the owner's questions window (epic DKT-306). The
 * set lists saved answers that still wait to be sent, so the last page shows
 * every answer; *Send these now* sends only what is answered; and *Take the
 * recommendation* answers exactly the plain questions the owner was shown,
 * stored as if the owner had picked each one, with one Undo. The server is
 * the gate: a forged request naming a rule, a permission, an approval or an
 * answered question is refused and writes nothing (FR-011, FR-012, FR-013,
 * FR-015, SC-001). All content is synthetic.
 */
import { RECOMMEND_MAX, questionSetSchema, type QuestionSet } from '@docket/shared';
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
  d.clock.advance(minutes(1) / 6);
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
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  );
const set = (item = 'RCP-1', open?: string): QuestionSet =>
  questionSetSchema.parse(d.services.questions.set(d.read(OWNER_ACTOR), { item_id: item, open }));
const entry = (id: string) => set('RCP-1', id).questions.find((q) => q.id === id)!;
const version = (id: string) =>
  d.row<{ revision: number }>('SELECT revision FROM questions WHERE id = ?', id).revision;
const save = (question_id: string, more: Record<string, unknown> = { option: 'Per 100 g' }) =>
  owner((w, s) =>
    s.questions.answer(w, {
      question_id,
      expected_version: version(question_id),
      ...more,
    } as Parameters<Services['questions']['answer']>[1]),
  );
const ids = (s: QuestionSet) => s.questions.map((q) => q.id);

/** Everything a save could write. */
const written = () =>
  JSON.stringify([
    d.rows('SELECT * FROM questions ORDER BY id'),
    d.rows('SELECT * FROM decision_records ORDER BY id'),
    d.rows('SELECT * FROM question_relays ORDER BY id'),
    d.rows('SELECT * FROM owner_grants ORDER BY id'),
    d.row<{ n: number }>('SELECT COUNT(*) AS n FROM events').n,
  ]);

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
  return async (path: string, body: unknown) => {
    const res = await request(path, { method: 'POST', headers, body: JSON.stringify(body) });
    return {
      status: res.status,
      body: (await res.json()) as {
        mutation_id?: string;
        set?: QuestionSet;
        error?: { code: string; message: string };
      },
    };
  };
}
const named = (...questions: string[]) => ({
  questions: questions.map((id) => ({ id, expected_version: version(id) })),
});
const recommend = async (body: unknown, item = 'RCP-1') =>
  (await browser())(`/api/items/${item}/questions/recommend`, body);

/** The question the owner can't take a recommendation for, in each of its kinds. */
const RULE = { reach: 'project', rule: { text: 'Recipes show amounts per serving.' } } as const;
const permission = () => ({
  gap: {
    kind: 'action',
    operation: 'merge',
    target: 'synthetic-pr-17',
    environment: 'github',
    role: 'agent',
    uncovered_field: 'exact_grant',
  },
  proposed_grant: {
    approve_option: 'Per serving',
    grant: {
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
    },
  },
});
/** An approval of planning documents: Docket's own form, put on an asked question. */
const makeApproval = (id: string) =>
  d.sql.prepare('UPDATE questions SET form = json_set(form, ?, json(?)) WHERE id = ?').run(
    '$.form',
    JSON.stringify({
      kind: 'approve_planning_set',
      documents: [
        { name: 'spec.md', document_version_id: 'dv_01SYNTHETICSPEC' },
        { name: 'plan.md', document_version_id: 'dv_01SYNTHETICPLAN' },
      ],
    }),
    id,
  );

describe('the set behind the last page', () => {
  it('lists every saved answer that still waits to be sent, where it was asked', () => {
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    const third = ask(epic, 'RCP-1', 'What happens to a shared plan without an owner?');
    save(first);
    save(third, { option: 'Per serving', note: 'Keep it simple.' });

    const now = set();
    expect(ids(now)).toEqual([first, second, third]);
    expect(now.questions.map((q) => q.state)).toEqual(['answered', 'needed', 'answered']);
    expect(now.questions[2]!.answer).toMatchObject({
      text: 'Chose: Per serving (the recommended option). Note: Keep it simple.',
      given: false,
    });
    // Two answers wait for *Send*: the window shows them, not the one-question dialog.
    expect(now.unsent).toBe(2);
  });

  it('counts only answers that wait to be sent: after Send none, and the rest stays open', async () => {
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    const third = ask(epic, 'RCP-1', 'What happens to a shared plan without an owner?');
    save(first);
    expect(set().unsent).toBe(1);

    // *Send these now*, closing halfway: only what is answered goes.
    const sent = await (await browser())('/api/items/RCP-1/questions/send', {});
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.set!.unsent).toBe(0);
    const row = (id: string) =>
      d.row<{ answered_at: string | null; answer_ready_at: string | null }>(
        'SELECT answered_at, answer_ready_at FROM questions WHERE id = ?',
        id,
      );
    expect(row(first).answer_ready_at).not.toBeNull();
    for (const id of [second, third]) {
      expect(row(id)).toEqual({ answered_at: null, answer_ready_at: null });
      expect(entry(id)).toMatchObject({ state: 'needed', answer: null });
    }
    // Sent, the answer is no longer one that waits: the set has only what is open.
    expect(ids(set())).toEqual([second, third]);
  });
});

describe('which questions Take the recommendation includes', () => {
  it('only plain questions needed now that have a recommendation', () => {
    const plain = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const rule = ask(epic, 'RCP-1', 'How are amounts shown?', RULE);
    const perm = ask(lead, 'RCP-17', 'May I merge it?', permission() as Partial<In<'ask_owner'>>);
    const approval = ask(epic, 'RCP-1', 'Do you approve the plan?');
    makeApproval(approval);
    const waiting = ask(epic, 'RCP-1', 'Which paper sizes must a printed plan fit?');
    d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-12'").run();
    d.sql.prepare("UPDATE questions SET waits_for = 'RCP-22' WHERE id = ?").run(waiting);
    const answered = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    save(answered);

    const can = Object.fromEntries(set().questions.map((q) => [q.id, q.can.recommendation]));
    expect(can).toEqual({
      [plain]: true,
      [rule]: false,
      [perm]: false,
      [approval]: false,
      [waiting]: false,
      [answered]: false,
    });
  });

  describe(`at most ${RECOMMEND_MAX} at once: the set and the route count the same questions`, () => {
    /** `n` plain questions needed now, each with a recommendation, on the epic and its ticket. */
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        i % 2
          ? ask(lead, 'RCP-17', `Synthetic question ${i + 1}?`)
          : ask(epic, 'RCP-1', `Synthetic question ${i + 1}?`),
      );
    const answered = () =>
      d.row<{ n: number }>('SELECT COUNT(*) AS n FROM questions WHERE answered_at IS NOT NULL').n;

    it(`${RECOMMEND_MAX}: every one is offered, and the route takes them all`, async () => {
      const asked = many(RECOMMEND_MAX);
      expect(
        set()
          .questions.filter((q) => q.can.recommendation)
          .map((q) => q.id)
          .sort(),
      ).toEqual([...asked].sort());
      const res = await recommend(named(...asked));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(answered()).toBe(RECOMMEND_MAX);
    });

    it(`${RECOMMEND_MAX + 1}: none is offered, and the route refuses any of them, writing nothing`, async () => {
      const asked = many(RECOMMEND_MAX + 1);
      expect(set().questions.filter((q) => q.can.recommendation)).toEqual([]);
      for (const body of [
        named(...asked),
        named(...asked.slice(0, RECOMMEND_MAX)),
        named(...asked.slice(0, 2)),
      ]) {
        const before = written();
        const res = await recommend(body);
        expect(res.body.error?.code, JSON.stringify(res.body)).toBe('validation');
        expect(written()).toBe(before);
      }
    });
  });

  it('is never offered while several questions are off', async () => {
    await d.cleanup();
    start('off');
    ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    expect(set().questions[0]!.can.recommendation).toBe(false);
  });
});

describe('Take the recommendation', () => {
  it('answers exactly the named questions, as if the owner had picked each one', async () => {
    const a = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const b = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    const c = ask(epic, 'RCP-1', 'What happens to a shared plan without an owner?');
    // One the owner picks by hand in the window, for comparison.
    const own = ask(epic, 'RCP-1', 'Which week does a new plan start on?');
    const picked = await (
      await browser()
    )(`/api/questions/${own}/answer`, {
      expected_version: version(own),
      option: 'Per serving',
    });
    expect(picked.status, JSON.stringify(picked.body)).toBe(200);

    const res = await recommend(named(a, b));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.mutation_id).toBeTruthy();

    for (const id of [a, b]) {
      const q = d.row<Record<string, unknown>>('SELECT * FROM questions WHERE id = ?', id);
      const mine = d.row<Record<string, unknown>>('SELECT * FROM questions WHERE id = ?', own);
      expect(q).toMatchObject({
        answer: mine.answer,
        answer_choice: mine.answer_choice,
        answer_reach: null,
        read_by_agent_at: null,
        answer_ready_at: null,
      });
      expect(q.decision_id).toBeTruthy();
      // The same event the owner's own answer writes: held, until *Send* or the 2 minutes.
      const event = d.row<{ actor_kind: string; summary: string; data: string }>(
        `SELECT actor_kind, summary, data FROM events
          WHERE type = 'question.answered' AND json_extract(data, '$.question_id') = ?`,
        id,
      );
      const ownEvent = d.row<{ actor_kind: string; summary: string; data: string }>(
        `SELECT actor_kind, summary, data FROM events
          WHERE type = 'question.answered' AND json_extract(data, '$.question_id') = ?`,
        own,
      );
      expect(event.actor_kind).toBe('owner');
      expect(Object.keys(JSON.parse(event.data)).sort()).toEqual(
        Object.keys(JSON.parse(ownEvent.data)).sort(),
      );
      expect(JSON.parse(event.data)).toMatchObject({ question_id: id, held: true });
      // Its decision is the owner's, where the question applies.
      const decision = d.row<{ authority: string; status: string; question_id: string }>(
        'SELECT authority, status, question_id FROM decision_records WHERE id = ?',
        q.decision_id as string,
      );
      expect(decision).toMatchObject({ authority: 'owner', status: 'active', question_id: id });
    }
    // The one not named is still open.
    expect(entry(c)).toMatchObject({ state: 'needed', answer: null });
    // The reply is the set, with the answers in it.
    const reply = res.body.set!;
    expect(reply.questions.find((q) => q.id === a)!.answer).toMatchObject({
      choice: { option: 'Per serving', recommended: true, note: null },
    });
    expect(reply.unsent).toBe(3);
  });

  it('one Undo takes every answer back, with its decision', async () => {
    const a = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const b = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    const c = ask(epic, 'RCP-1', 'What happens to a shared plan without an owner?');
    const res = await recommend(named(a, b, c));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(
      d.rows("SELECT id FROM decision_records WHERE question_id IS NOT NULL AND status = 'active'"),
    ).toHaveLength(3);

    owner((w, s) => s.undo.undo(w, { mutation_id: res.body.mutation_id! }));
    for (const id of [a, b, c]) expect(entry(id)).toMatchObject({ state: 'needed', answer: null });
    expect(
      d.rows("SELECT id FROM decision_records WHERE question_id IS NOT NULL AND status = 'active'"),
    ).toEqual([]);
  });

  describe('a forged request is refused and writes nothing', () => {
    let plain: string;
    beforeEach(() => {
      plain = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    });
    const refusedWith = async (body: unknown, code: string, item = 'RCP-1') => {
      const before = written();
      const res = await recommend(body, item);
      expect(res.body.error?.code, JSON.stringify(res.body)).toBe(code);
      expect(written()).toBe(before);
      return res.body.error!.message;
    };

    it('naming a rule', async () => {
      const rule = ask(epic, 'RCP-1', 'How are amounts shown?', RULE);
      expect(await refusedWith(named(plain, rule), 'forbidden')).toMatch(/own answer/);
    });

    it('naming a permission', async () => {
      const perm = ask(lead, 'RCP-17', 'May I merge it?', permission() as Partial<In<'ask_owner'>>);
      expect(await refusedWith(named(plain, perm), 'forbidden')).toMatch(/own answer/);
      expect(d.rows('SELECT * FROM owner_grants')).toEqual([]);
    });

    it('naming an approval', async () => {
      const approval = ask(epic, 'RCP-1', 'Do you approve the plan?');
      makeApproval(approval);
      expect(await refusedWith(named(plain, approval), 'forbidden')).toMatch(/own answer/);
    });

    it('naming an answered question', async () => {
      const answered = ask(epic, 'RCP-1', 'Who may change a shared plan?');
      save(answered);
      await refusedWith(named(plain, answered), 'conflict');
    });

    it('naming a question that can wait or is being discussed', async () => {
      const waiting = ask(epic, 'RCP-1', 'Which paper sizes must a printed plan fit?');
      d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-12'").run();
      d.sql.prepare("UPDATE questions SET waits_for = 'RCP-22' WHERE id = ?").run(waiting);
      await refusedWith(named(plain, waiting), 'conflict');
      const talked = ask(epic, 'RCP-1', 'Who may change a shared plan?');
      d.sql
        .prepare('UPDATE questions SET discussion_at = ? WHERE id = ?')
        .run(d.clock.now().toISOString(), talked);
      await refusedWith(named(plain, talked), 'conflict');
    });

    it('naming an older version', async () => {
      const other = ask(epic, 'RCP-1', 'Who may change a shared plan?');
      await refusedWith(
        {
          questions: [
            { id: plain, expected_version: version(plain) },
            { id: other, expected_version: version(other) + 1 },
          ],
        },
        'conflict',
      );
    });

    it('naming fewer than two, or one twice', async () => {
      await refusedWith(named(plain), 'validation');
      await refusedWith(named(plain, plain), 'validation');
    });

    it('naming a question of another epic', async () => {
      const other = d.agent('gemini');
      const { run_id } = d.write(other, (w, s) =>
        s.runs.claim(w, { id: 'DOC-5' } as In<'claim_lead'>),
      );
      const elsewhere = ask({ ...other, run_id }, 'DOC-5', 'Which pages are searched?');
      await refusedWith(named(plain, elsewhere), 'validation');
    });

    it('while several questions are off', async () => {
      await d.cleanup();
      start('off');
      const a = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
      const b = ask(epic, 'RCP-1', 'Who may change a shared plan?');
      await refusedWith(named(a, b), 'unavailable');
    });
  });
});
