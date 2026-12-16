/**
 * The moments of a question (DKT-665): `messages.ts` calls the module that
 * decides, each once, and the modules hold today's rules. Later tickets of
 * DKT-306 change a module without touching `messages.ts`, so a call that goes
 * missing here would leave their rule without effect. All content is synthetic.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { In, Services } from '../../src/domain/contracts.js';
import { confirmGrant } from '../../src/domain/owner-grants.js';
import * as answers from '../../src/domain/questions/answers.js';
import * as delivery from '../../src/domain/questions/delivery.js';
import * as discuss from '../../src/domain/questions/discuss.js';
import * as records from '../../src/domain/questions/records.js';
import * as rights from '../../src/domain/questions/rights.js';
import * as rules from '../../src/domain/questions/rules.js';
import { factsOf, stateOf, type StoredQuestion } from '../../src/domain/questions/state.js';
import { openScopeQuestion } from '../../src/domain/workflow/scope.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm, readVersion } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { ORIGIN, SEVERAL_QUESTIONS_OFF, parseSetCookies } from './harness.js';

/** The real modules, with every function counted. */
const counted = vi.hoisted(
  () => async (original: () => Promise<Record<string, unknown>>) =>
    Object.fromEntries(
      Object.entries(await original()).map(([name, value]) => [
        name,
        typeof value === 'function' ? vi.fn(value as (...args: unknown[]) => unknown) : value,
      ]),
    ),
);
vi.mock('../../src/domain/questions/answers.js', counted);
vi.mock('../../src/domain/questions/delivery.js', counted);
vi.mock('../../src/domain/questions/discuss.js', counted);
vi.mock('../../src/domain/questions/records.js', counted);
vi.mock('../../src/domain/questions/rights.js', counted);
vi.mock('../../src/domain/questions/rules.js', counted);

/** How often each module was called at a moment; a function that isn't listed wasn't called. */
const MOMENTS = {
  'rules.holdsPermission': rules.holdsPermission,
  'rules.acceptQuestion': rules.acceptQuestion,
  'rules.replaced': rules.replaced,
  'delivery.asked': delivery.asked,
  'answers.save': answers.save,
  'records.answered': records.answered,
  'records.undone': records.undone,
  'delivery.answerIn': delivery.answerIn,
  'rights.mayWithdraw': rights.mayWithdraw,
  'delivery.withdrawn': delivery.withdrawn,
  'discuss.end': discuss.end,
  'rights.mayRead': rights.mayRead,
  'delivery.give': delivery.give,
  'delivery.recordRelayAttempt': delivery.recordRelayAttempt,
  'delivery.acknowledgeRelay': delivery.acknowledgeRelay,
};
async function calls(moment: () => unknown): Promise<Record<string, number>> {
  for (const fn of Object.values(MOMENTS)) vi.mocked(fn).mockClear();
  await moment();
  return Object.fromEntries(
    Object.entries(MOMENTS)
      .map(([name, fn]) => [name, vi.mocked(fn).mock.calls.length] as const)
      .filter(([, n]) => n > 0),
  );
}

let d: Domain;
let lead: Actor;
// Written when tests ran with several questions off: today's rules stay off (DKT-662).
const start = (env: Record<string, string> = SEVERAL_QUESTIONS_OFF) => {
  d = startDomain({ env });
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'orca-w5' } as In<'claim_lead'>),
  );
  lead = { ...actor, run_id };
  // The run reported its coordinator, so an answer also makes a relay.
  d.sql
    .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
    .run(
      JSON.stringify({ name: 'codex', dispatch_id: 'ctx_synthetic', session_id: 'sess-codex' }),
      run_id,
    );
};
afterEach(() => {
  vi.mocked(discuss.end).mockReset(); // Back to the real one, also after a failed test.
  return d.cleanup();
});

const ask = (text: string, more: Partial<In<'ask_owner'>> = {}) =>
  d.write(lead, (w, s) =>
    s.messages.askOwner(w, {
      id: 'RCP-17',
      ...askForm(text),
      reach: 'ticket',
      run_id: lead.run_id!,
      ...more,
    }),
  );
const asked = (text: string) => (ask(text) as { question_id: string }).question_id;
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  );
const answer = (id: string, text = 'Grams.') =>
  owner((w, s) =>
    s.messages.answer(w, {
      id: 'RCP-17',
      question_id: id,
      ...readVersion(d.server.runtime.db.sqlite, id),
      text,
    }),
  ).mutation_id;
const runState = () =>
  d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', lead.run_id).state;
const open = () =>
  d
    .rows<{ text: string }>(
      `SELECT text FROM questions WHERE item_id = 'RCP-17' AND answered_at IS NULL
       AND withdrawn_at IS NULL ORDER BY created_at, id`,
    )
    .map((q) => q.text);

/** A permission that exists on RCP-17, and the gap that asks for it again. */
function permission() {
  const gap = {
    kind: 'action' as const,
    operation: 'merge',
    target: 'synthetic-pr-17',
    environment: 'github',
    role: 'agent',
    uncovered_field: 'operation',
  } as Extract<In<'ask_owner'>['gap'], { kind: 'action' }>;
  const { result: note } = owner((w, s) =>
    s.messages.addOwnerNote(w, { id: 'RCP-17', text: 'You may merge it once.' }),
  );
  owner((w) =>
    confirmGrant(w, {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      descendants: [],
      source_event_seq: d.row<{ seq: number }>('SELECT max(seq) AS seq FROM events').seq,
      source_version: 1,
      source_ref: note.id,
      source_kind: 'instruction',
      operation: gap.operation,
      target: gap.target,
      environment: gap.environment,
      role: gap.role,
      required_outcome: 'One synthetic merge',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 1,
      expires_at: new Date(d.clock.now().getTime() + 3_600_000).toISOString(),
    }),
  );
  return gap;
}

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
  return async (mutation: string) => {
    const res = await request(`/api/mutations/${mutation}/undo`, { headers, body: '{}' });
    expect(res.status, await res.clone().text()).toBe(200);
  };
}

describe('each moment calls its module once', () => {
  beforeEach(() => start());

  it('asked: the rules accept it, and its run waits for the owner', async () => {
    expect(runState()).toBe('open');
    expect(await calls(() => ask('Which unit?'))).toEqual({
      'rules.acceptQuestion': 1,
      'delivery.asked': 1,
    });
    expect(runState()).toBe('needs_input');
  });

  it('asked again: the rules return the open one, and nothing else happens', async () => {
    const first = ask('Which unit?');
    expect(await calls(() => expect(ask('Which unit?')).toEqual(first))).toEqual({
      'rules.acceptQuestion': 1,
    });
  });

  it('asked instead of another one: the rules close that one, and its discussion ends', async () => {
    const first = asked('Which unit?');
    const replace = d.row<Parameters<typeof rules.replaced>[2]>(
      'SELECT * FROM questions WHERE id = ?',
      first,
    );
    const agreed = ['Metric units'];
    const fields = {
      reach: null,
      rule: null,
      rule_replaces: null,
      waits_for: null,
      replaces_id: first,
      agreed: JSON.stringify(agreed),
    };
    vi.mocked(rules.acceptQuestion).mockReturnValueOnce({ kind: 'new', fields, replace });
    vi.mocked(rules.replaced).mockReturnValueOnce([]);
    let second = '';
    expect(await calls(() => (second = asked('Which metric unit?')))).toEqual({
      'rules.acceptQuestion': 1,
      'rules.replaced': 1,
      'discuss.end': 1,
      'delivery.asked': 1,
    });
    expect(vi.mocked(rules.replaced).mock.lastCall!.slice(2)).toEqual([replace, second]);
    expect(vi.mocked(discuss.end).mock.lastCall!.slice(1)).toEqual([
      { kind: 'question', id: first },
      { kind: 'replaced', by: second, agreed },
    ]);
    expect(d.row('SELECT * FROM questions WHERE id = ?', second)).toMatchObject(fields);
  });

  it('asked for a permission that exists: the rules say whether a question holds it', async () => {
    const gap = permission();
    const result = () => ask('May I merge it?', { gap });
    const held = () =>
      expect(d.fails(lead, () => result(), 'conflict').message).toContain(
        'An earlier owner question or answer is unresolved.',
      );
    expect(await calls(() => expect(result()).toHaveProperty('covered'))).toEqual({
      'rules.holdsPermission': 1,
    });

    // An open question holds it, then its answer, until the agent has read that.
    const id = asked('Which unit?');
    expect(await calls(held)).toEqual({ 'rules.holdsPermission': 1 });
    answer(id);
    held();
    d.services.messages.markDelivered(d.read(lead), {
      item_id: 'RCP-17',
      owner_note_ids: [],
      question_ids: [id],
    });
    expect(result()).toHaveProperty('covered');
  });

  it('answered: saved once, recorded once, and the relay is made once', async () => {
    const id = asked('Which unit?');
    expect(await calls(() => answer(id))).toEqual({
      'answers.save': 1,
      'records.answered': 1,
      'discuss.end': 1,
      'delivery.answerIn': 1,
    });
    expect(vi.mocked(discuss.end).mock.lastCall!.slice(1)).toEqual([
      { kind: 'question', id },
      { kind: 'answered' },
    ]);
    const stored = vi.mocked(records.answered).mock.lastCall![2];
    expect(stored).toMatchObject({ id, answer: 'Grams.' });
    expect(d.rows('SELECT id FROM question_relays WHERE question_id = ?', id)).toHaveLength(1);
    // Today the run waits until the agent reads the answer.
    expect(runState()).toBe('needs_input');
  });

  it('undone with the Undo button: the decision and the relay are told once, for an answer only', async () => {
    const undo = await undoButton();
    const id = asked('Which unit?');
    const mutation = answer(id);
    expect(await calls(() => undo(mutation))).toEqual({
      'records.undone': 1,
      'delivery.answerIn': 1,
    });
    expect(vi.mocked(records.undone).mock.lastCall![2]).toMatchObject({ id, answer: null });
    expect(vi.mocked(delivery.answerIn).mock.lastCall![2]).toMatchObject({ id, answer: null });
    expect(d.rows('SELECT id FROM question_relays WHERE question_id = ?', id)).toEqual([]);
    expect(open()).toEqual(['Which unit?']);

    const note = owner((w, s) => s.messages.addOwnerNote(w, { id: 'RCP-17', text: 'Hello.' }));
    expect(await calls(() => undo(note.mutation_id))).toEqual({});
  });

  it('given: whoever may read it gets it once, and its run goes on', async () => {
    const id = asked('Which unit?');
    answer(id);
    const receipt = {
      item_id: 'RCP-17',
      owner_note_ids: [],
      question_ids: [id],
    };
    const given = () =>
      d.row<{ at: string | null }>('SELECT read_by_agent_at AS at FROM questions WHERE id = ?', id)
        .at;
    const stranger = d.read(d.agent('gemini'));
    expect(await calls(() => d.services.messages.markDelivered(stranger, receipt))).toEqual({
      'rights.mayRead': 1,
    });
    expect(given()).toBeNull();
    expect(runState()).toBe('needs_input');

    expect(await calls(() => d.services.messages.markDelivered(d.read(lead), receipt))).toEqual({
      'rights.mayRead': 1,
      'delivery.give': 1,
    });
    expect(given()).not.toBeNull();
    expect(runState()).toBe('open');
    expect(await calls(() => d.services.messages.markDelivered(d.read(lead), receipt))).toEqual({});
  });

  it('withdrawn: whoever may do it ends it, and its run goes on', async () => {
    const id = asked('Which unit?');
    const reason = 'The recipe already says it.';
    const stranger = d.agent('gemini');
    expect(
      await calls(() =>
        d.fails(
          stranger,
          (w, s) => s.messages.withdraw(w, { question_id: id, reason }),
          'forbidden',
        ),
      ),
    ).toEqual({ 'rights.mayWithdraw': 1 });

    expect(
      await calls(() =>
        d.write(lead, (w, s) => s.messages.withdraw(w, { question_id: id, reason })),
      ),
    ).toEqual({ 'rights.mayWithdraw': 1, 'discuss.end': 1, 'delivery.withdrawn': 1 });
    expect(vi.mocked(discuss.end).mock.lastCall!.slice(1)).toEqual([
      { kind: 'question', id },
      { kind: 'withdrawn', reason },
    ]);
    expect(runState()).toBe('open');
  });

  it('dismissed by the owner: the same calls', async () => {
    const id = asked('Which unit?');
    d.write(lead, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Stopping.' } as never),
    );
    expect(
      await calls(() => owner((w, s) => s.messages.withdraw(w, { question_id: id, reason: '' }))),
    ).toEqual({ 'rights.mayWithdraw': 1, 'discuss.end': 1, 'delivery.withdrawn': 1 });
  });

  // Docket withdraws a question itself in two places. Each makes the calls of an
  // ordinary withdrawal, without asking who may do it.
  const withdrawals = { 'discuss.end': 1, 'delivery.withdrawn': 1 };
  const stored = (id: string) =>
    d.row<{ withdrawn_at: string | null; withdrawn_by: string | null; discussion_at: unknown }>(
      'SELECT withdrawn_at, withdrawn_by, discussion_at FROM questions WHERE id = ?',
      id,
    );
  /** `discuss.end` ends a discussion, which DKT-608 will do: what it returns goes with the undo. */
  const discussed = (id: string) => {
    d.sql
      .prepare('UPDATE questions SET discussion_at = ? WHERE id = ?')
      .run(d.clock.now().toISOString(), id);
    vi.mocked(discuss.end).mockImplementationOnce((w) => [
      w.update('questions', id, { discussion_at: null }),
    ]);
  };

  it('withdrawn because its item closed: the same calls, and Undo takes it all back', async () => {
    const undo = await undoButton();
    const id = asked('Which unit?');
    discussed(id);
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-17'").run();
    let mutation = '';
    expect(
      await calls(
        () => (mutation = owner((w, s) => s.archive.archive(w, { id: 'RCP-17' })).mutation_id),
      ),
    ).toEqual(withdrawals);
    const reason = 'RCP-17 is done; no owner answer is needed.';
    expect(vi.mocked(discuss.end).mock.lastCall!.slice(1)).toEqual([
      { kind: 'question', id },
      { kind: 'withdrawn', reason },
    ]);
    expect(stored(id)).toMatchObject({ withdrawn_by: 'Docket', discussion_at: null });
    expect(runState()).toBe('open');

    expect(await calls(() => undo(mutation))).toEqual({});
    expect(stored(id)).toMatchObject({ withdrawn_at: null, discussion_at: expect.any(String) });
    expect(runState()).toBe('needs_input');
  });

  describe('a scope question that is out of date', () => {
    let epicRun = '';
    const epicState = () =>
      d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', epicRun).state;
    const epicRunIs = (state: string) =>
      d.sql.prepare('UPDATE runs SET state = ? WHERE id = ?').run(state, epicRun);
    const cancelTicket = () =>
      owner((w, s) =>
        s.archive.cancel(w, {
          id: 'RCP-16',
          expected_version: w.require('items', 'RCP-16').version as number,
        }),
      ).mutation_id;
    const scopeQuestion = () => {
      owner((w) => openScopeQuestion(w, 'RCP-16', ['letter']));
      return d.row<{ id: string }>(
        "SELECT id FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
      ).id;
    };
    beforeEach(() => {
      epicRun = d.row<{ id: string }>(
        "SELECT id FROM runs WHERE item_id = 'RCP-1' AND is_lead = 1 AND state = 'open'",
      ).id;
    });

    it('withdrawn: the same calls, and Undo takes it all back', async () => {
      const undo = await undoButton();
      const id = scopeQuestion();
      epicRunIs('needs_input'); // As after a park that ended with this question open.
      discussed(id);
      let mutation = '';
      expect(await calls(() => (mutation = cancelTicket()))).toEqual(withdrawals);
      expect(vi.mocked(discuss.end).mock.lastCall!.slice(1)).toEqual([
        { kind: 'question', id },
        { kind: 'withdrawn', reason: 'The ticket was closed.' },
      ]);
      expect(stored(id)).toMatchObject({ withdrawn_by: 'Docket', discussion_at: null });
      expect(epicState()).toBe('open');

      expect(await calls(() => undo(mutation))).toEqual({});
      expect(stored(id)).toMatchObject({ withdrawn_at: null, discussion_at: expect.any(String) });
      expect(epicState()).toBe('needs_input');
    });

    it.each(['parked', 'finished', 'failed', 'interrupted'])('a %s run stays as it is', (state) => {
      scopeQuestion();
      epicRunIs(state);
      cancelTicket();
      expect(epicState()).toBe(state);
    });

    it('a run that still waits for an unread answer stays as it is', () => {
      const id = scopeQuestion();
      const row = d.row<Record<string, unknown>>('SELECT * FROM questions WHERE id = ?', id);
      const other = {
        ...row,
        id: 'q_synthetic',
        form: null,
        answer: 'Grams.',
        answered_at: d.clock.now().toISOString(),
      };
      const columns = Object.keys(other);
      d.sql
        .prepare(
          `INSERT INTO questions (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        )
        .run(...Object.values(other));
      epicRunIs('needs_input');
      cancelTicket();
      expect(stored(id).withdrawn_at).not.toBeNull();
      expect(epicState()).toBe('needs_input');
    });
  });

  it('relayed: an attempt and its receipt', async () => {
    const id = asked('Which unit?');
    answer(id);
    const relay = d.row<{ relay_id: string }>('SELECT relay_id FROM questions WHERE id = ?', id);
    expect(
      await calls(() =>
        d.write(d.agent('docket-relay'), (w, s) =>
          s.messages.recordRelayAttempt(w, {
            relay_id: relay.relay_id,
            attempt_key: 'attempt-one',
            dispatch_id: 'ctx_synthetic',
          }),
        ),
      ),
    ).toEqual({ 'delivery.recordRelayAttempt': 1 });
    expect(
      await calls(() =>
        d.write(d.agent('codex', { label: 'codex' }), (w, s) =>
          s.messages.acknowledgeRelay(w, {
            question_id: id,
            coordinator: 'codex',
            dispatch_id: 'ctx_synthetic',
          }),
        ),
      ),
    ).toEqual({ 'delivery.acknowledgeRelay': 1 });
  });

  it('nobody can write between the check for an open question and storing the new one', () => {
    const { acceptQuestion } = vi.mocked(rules);
    const rule = acceptQuestion.getMockImplementation()!;
    const other = new Database(d.sql.name, { timeout: 0 });
    let refused: unknown;
    acceptQuestion.mockImplementationOnce((...args) => {
      const accepted = rule(...args);
      try {
        other.exec('BEGIN IMMEDIATE; ROLLBACK');
      } catch (error) {
        refused = error;
      }
      return accepted;
    });
    try {
      ask('Which unit?');
      expect(refused).toMatchObject({ code: 'SQLITE_BUSY' });
      expect(() => other.exec('BEGIN IMMEDIATE; ROLLBACK')).not.toThrow();
    } finally {
      other.close();
    }
  });
});

describe('a permission, while a question that can wait is open', () => {
  /** Asked with the switch on, and then read with the switch as it is now. */
  const waiting = () => {
    const gap = permission();
    const id = asked('Which unit?');
    d.sql.prepare("UPDATE questions SET waits_for = 'later' WHERE id = ?").run(id);
    d.sql.prepare("UPDATE items SET status = 'planning' WHERE id = 'RCP-1'").run();
    const r = d.read(lead);
    const row = d.row<StoredQuestion>('SELECT * FROM questions WHERE id = ?', id);
    expect(stateOf(row, factsOf(r, row), r.now).state).toBe('waiting');
    return () => ask('May I merge it?', { gap });
  };

  it('is held with the switch off, as by every open question', () => {
    start();
    const result = waiting();
    expect(d.fails(lead, () => result(), 'conflict').message).toContain(
      'An earlier owner question or answer is unresolved.',
    );
  });

  it('can be used with the switch on', () => {
    start({ DOCKET_SEVERAL_QUESTIONS: 'on' });
    expect(waiting()()).toHaveProperty('covered');
  });
});

it('one function withdraws a question', () => {
  const src = join(import.meta.dirname, '../../src');
  const writers = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.ts') && !f.startsWith('db/'))
    .filter((f) =>
      /update\('questions',[^;]*withdrawn_at|type: 'question\.withdrawn'/.test(
        readFileSync(join(src, f), 'utf8'),
      ),
    );
  expect(writers).toEqual(['domain/questions/withdraw.ts']);
});

// DKT-653: *Only this epic* is the one reach the owner can change, and only on a rule.
it('a smaller reach on a question that sets no rule is refused, not stored without it', () => {
  start();
  const id = asked('Which unit?');
  const row = () => d.row('SELECT * FROM questions WHERE id = ?', id);
  const before = row();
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
  expect(refusal.message).toMatch(/only for a question that sets a rule\..*Nothing was saved\./);
  expect(row()).toEqual(before);
});

describe('with several questions on', () => {
  beforeEach(() => start({ DOCKET_SEVERAL_QUESTIONS: 'on' }));

  it('a second open question is accepted and stored beside the first', () => {
    const first = asked('Which unit?');
    const second = asked('And for drinks?');
    expect(second).not.toBe(first);
    expect(open()).toEqual(['Which unit?', 'And for drinks?']);
    expect(runState()).toBe('needs_input');
    // Asked again, each returns itself, also the older one.
    expect(asked('Which unit?')).toBe(first);
    expect(asked('And for drinks?')).toBe(second);
    expect(open()).toHaveLength(2);
  });

  describe('of two open questions', () => {
    let first = '';
    let second = '';
    beforeEach(() => {
      first = asked('Which unit?');
      second = asked('And for drinks?');
    });
    const withdraw = (id: string) =>
      d.write(lead, (w, s) =>
        s.messages.withdraw(w, { question_id: id, reason: 'The recipe already says it.' }),
      );

    it('withdrawing one keeps its run waiting, and the last one lets it go on', () => {
      withdraw(first);
      expect(open()).toEqual(['And for drinks?']);
      expect(runState()).toBe('needs_input');
      withdraw(second);
      expect(runState()).toBe('open');
    });

    it('withdrawing the other one first is the same', () => {
      withdraw(second);
      expect(runState()).toBe('needs_input');
      withdraw(first);
      expect(runState()).toBe('open');
    });

    // DKT-650 (FR-019): an unread answer is the agent's to read, not the owner's to give.
    it('withdrawing one while the answer to the other is unread lets its run go on', () => {
      answer(first);
      expect(runState()).toBe('needs_input');
      withdraw(second);
      expect(runState()).toBe('open');
    });

    it('the owner can dismiss each after the run ended, which stays ended, also after Undo', async () => {
      const undo = await undoButton();
      d.write(lead, (w, s) =>
        s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Stopping.' } as never),
      );
      const ended = runState();
      expect(['open', 'needs_input', 'parked']).not.toContain(ended);
      const dismiss = (id: string) =>
        owner((w, s) => s.messages.withdraw(w, { question_id: id, reason: '' })).mutation_id;
      dismiss(first);
      expect(open()).toEqual(['And for drinks?']);
      const mutation = dismiss(second);
      expect(open()).toEqual([]);
      expect(runState()).toBe(ended);
      await undo(mutation);
      expect(open()).toEqual(['And for drinks?']);
      expect(runState()).toBe(ended);
    });

    it('both withdrawn with their item let the run go on, and Undo takes both back', async () => {
      const undo = await undoButton();
      d.sql.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-17'").run();
      const { mutation_id } = owner((w, s) => s.archive.archive(w, { id: 'RCP-17' }));
      expect(open()).toEqual([]);
      expect(runState()).toBe('open');
      await undo(mutation_id);
      expect(open()).toEqual(['Which unit?', 'And for drinks?']);
      expect(runState()).toBe('needs_input');
    });
  });

  it('an epic still has at most one open planning request', () => {
    d.sql.prepare("UPDATE items SET status = 'planning' WHERE id = 'RCP-1'").run();
    const producer = d.agent('claude'); // Leads the epic, through its own session.
    const outcomes = (text: string) => (w: WriteContext, s: Services) =>
      s.messages.askOwner(w, {
        id: 'RCP-1',
        ...askForm('Are these the outcomes?'),
        reach: 'epic',
        options: [
          { label: 'Confirm outcomes', description: 'a', consequences: 'b', recommended: true },
          { label: 'Request changes', description: 'a', consequences: 'b' },
        ],
        form: { kind: 'confirm_outcomes', outcomes: text },
      });
    d.write(producer, outcomes('Ship the board.'));
    const refusal = d.fails(producer, outcomes('Ship the list.'), 'validation');
    expect(refusal.message).toContain('already has an open question');
    // An ordinary question can be open beside it.
    expect(
      d.write(producer, (w, s) =>
        s.messages.askOwner(w, { id: 'RCP-1', ...askForm('Which colour?'), reach: 'epic' }),
      ),
    ).toHaveProperty('question_id');
  });
});
