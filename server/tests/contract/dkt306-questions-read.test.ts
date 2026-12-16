/**
 * DKT-649: an agent that reads an item gets every open question and every ready
 * answer, each answer once, whichever of the three reads it uses (FR-001,
 * FR-017, FR-018, FR-034). Every question, answer, claim and read goes through
 * MCP or the owner's route. All content is synthetic.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { askForm, readVersion } from '../helpers.js';
import {
  PRODUCT_RESULT_MODES,
  expectOk,
  startHarness,
  textOf,
  tokens,
  type ContractHarness,
} from './harness.js';
import * as silent from './silent-worker.js';

/** In planning, with the ticket RCP-21. */
const PLANNED = 'RCP-2';
/** A ticket in progress under RCP-1. */
const TICKET = 'RCP-17';
const MIN = 60_000;

type Json = Record<string, unknown>;

interface Question {
  id: string;
  text: string;
  answer: string | null;
  answered_at: string | null;
  choice?: { option: string; recommended: boolean; note: string | null };
  reach?: string;
  state?: string;
}
interface Seen {
  open_question: Question | null;
  questions?: Question[];
  unread_answers?: number;
  has_open_question?: boolean;
}

/**
 * Whether a reply gives an answer again. DKT-570: once given, an answer is the owner's
 * decision for every agent in its scope, so a later reply may carry its words, but only as
 * that decision's `Answer:` line, never in `questions` or `open_question`.
 */
function givenAgain(seen: Seen & { text: string }, words: string): boolean {
  if (JSON.stringify([seen.questions ?? [], seen.open_question]).includes(words)) return true;
  return seen.text.split('\n').some((line) => line.includes(words) && !/^\s+Answer: /.test(line));
}

let h: ContractHarness;
afterEach(() => h.close());
const start = async (several = true, env: Record<string, string> = {}) => {
  h = await startHarness({
    env: {
      ...(several ? { DOCKET_SEVERAL_QUESTIONS: 'on' } : { DOCKET_SEVERAL_QUESTIONS: 'off' }),
      ...env,
    },
  });
};
const sql = () => h.server.runtime.db.sqlite;
const minutes = (n: number) => h.server.clock.advance(n * MIN);

/** Ask, one minute after the last question, so the order asked is certain. */
async function ask(id: string, question: string, fields: Json = {}, client: Client = h.a) {
  minutes(1);
  const asked = await h.call(
    'ask_owner',
    { id, ...askForm(question), reach: id === TICKET ? 'ticket' : 'epic', ...fields },
    client,
  );
  return String(expectOk(asked).structured.question_id);
}

async function answer(id: string, question_id: string, body: Json) {
  minutes(1);
  const response = await h.server.request(`/api/items/${id}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id,
      ...readVersion(h.server.runtime.db.sqlite, question_id),
      ...body,
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  // DKT-650: with other questions open, an answer is ready 2 minutes after the last one.
  minutes(2);
}

async function answerNone(question_id: string, text: string) {
  minutes(1);
  const response = await h.server.request(`/api/questions/${question_id}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected_version: 1, none: true, text }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  minutes(2);
}

const given = (id: string) =>
  (
    sql().prepare('SELECT read_by_agent_at AS at FROM questions WHERE id = ?').get(id) as {
      at: string | null;
    }
  ).at !== null;

const claim = async (id: string, client: Client = h.a, agent_label = 'worker') =>
  String(expectOk(await h.call('claim_lead', { id, agent_label }, client)).structured.run_id);

type Read = (id: string, args?: Json, client?: Client) => Promise<Seen & { text: string }>;
const getItem: Read = async (id, args = {}, client = h.a) => {
  const result = expectOk(await h.call('get_item', { id, ...args }, client));
  return { ...(result.structured.item as Seen), text: result.text };
};
const getContext: Read = async (id, args = {}, client = h.a) => {
  const result = expectOk(await h.call('get_context', { id, ...args }, client));
  return { ...(result.structured.context as { item: Seen }).item, text: result.text };
};
const READS: [string, Read][] = [
  ['get_item', getItem],
  ['get_context', getContext],
];

/** The worker of a ticket asked three questions, one is answered, and the producer took it over. */
async function takenOver() {
  await start();
  const id = silent.TICKET;
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
  await silent.producerAndWorker(h);
  const old = await silent.claimBranch(h, id, 'old-worker', h.b);
  const fields = { run_id: old, reach: 'ticket' };
  const unit = await ask(id, 'Which unit should a recipe show?', fields, h.b);
  const order = await ask(id, 'Which order should a list use?', fields, h.b);
  const colour = await ask(id, 'Which colour should a tag have?', fields, h.b);
  await answer(id, unit, { text: `Grams. ${'x'.repeat(900)}` });
  await silent.goSilent(h, id, old);
  const producer = await silent.claimBranch(h, silent.EPIC, silent.PRODUCER, h.a);
  expectOk(
    await h.call('release_lead', {
      id,
      run_id: producer,
      reason: 'Its worker is gone.',
      take_over: true,
    }),
  );
  return { unit, order, colour, producer };
}

/** Three open questions and two ready answers on one item, asked by client `a` without a claim. */
async function five() {
  const unit = await ask(PLANNED, 'Which unit should a recipe show?');
  const later = await ask(PLANNED, 'Which colour should a tag have?', { can_wait: 'later' });
  const layout = await ask(PLANNED, 'Which layout should a card use?');
  const rule = await ask(PLANNED, 'Should every card name its source?', {
    reach: 'project',
    rule: { text: 'Every recipe card names its source.' },
  });
  const order = await ask(PLANNED, 'Which order should a list use?');
  await answer(PLANNED, layout, { option: 'Per 100 g', note: 'Round to one gram.' });
  await answerNone(unit, 'Show both on a wide screen.');
  return { unit, later, layout, rule, order };
}

describe('one read returns everything', () => {
  it.each(READS)('%s: three open questions and two ready answers', async (_name, read) => {
    await start();
    const q = await five();

    const seen = await read(PLANNED);
    // The answers first, the oldest question first; then the open ones, the most urgent first.
    expect(seen.questions!.map((x) => [x.id, x.state, x.reach])).toEqual([
      [q.unit, 'answered', 'epic'],
      [q.layout, 'answered', 'epic'],
      [q.rule, 'needed', 'project'],
      [q.order, 'needed', 'epic'],
      [q.later, 'waiting', 'epic'],
    ]);
    expect(seen.open_question).toMatchObject({ id: q.rule, answer: null, answered_at: null });
    expect([q.unit, q.layout].map(given)).toEqual([true, true]);
    expect([q.rule, q.order, q.later].map(given)).toEqual([false, false, false]);

    // Each answer says what was chosen, whether it was recommended, and the note.
    const [none, picked] = seen.questions!;
    expect(picked).toMatchObject({
      text: 'Which layout should a card use?',
      answer: 'Chose: Per 100 g. Note: Round to one gram.',
      choice: { option: 'Per 100 g', recommended: false, note: 'Round to one gram.' },
    });
    expect(none!.answer).toBe(
      'None of the offered options was chosen. Note: Show both on a wide screen.',
    );
    expect(none).not.toHaveProperty('choice');

    // An agent that only gets the text reads the same.
    for (const x of seen.questions!) expect(seen.text).toContain(`${x.id} ${x.text}`);
    for (const x of [none!, picked!]) expect(seen.text).toContain(x.answer!);
    expect(seen.text).toContain('reach project');
    expect(seen.text).toContain('can wait');

    // Nothing is left to give: the next read has the open ones only.
    const next = await read(PLANNED);
    expect(next.questions!.map((x) => x.id)).toEqual([q.rule, q.order, q.later]);
    expect(givenAgain(next, 'Round to one gram')).toBe(false);
  });

  it('an agent that gets no structured results reads every answer in the text', async () => {
    await start(true, PRODUCT_RESULT_MODES);
    const layout = /\bq_\w+/.exec(
      textOf(
        await h.call('ask_owner', {
          id: PLANNED,
          ...askForm('Which layout should a card use?'),
          reach: 'epic',
        }),
      ),
    )![0];
    minutes(1);
    const order = /\bq_\w+/.exec(
      textOf(
        await h.call('ask_owner', {
          id: PLANNED,
          ...askForm('Which order should a list use?'),
          reach: 'epic',
        }),
      ),
    )![0];
    await answer(PLANNED, layout, { option: 'Per serving' });
    await answer(PLANNED, order, { text: 'Newest first.' });
    const text = textOf(await h.call('get_context', { id: PLANNED, budget: 'small' }));
    expect(text).toContain('Chose: Per serving (the recommended option)');
    expect(text).toContain('Newest first.');
    expect([layout, order].map(given)).toEqual([true, true]);
  });

  it('a later answer is given by the next read, also while others are open', async () => {
    await start();
    const unit = await ask(PLANNED, 'Which unit should a recipe show?');
    const order = await ask(PLANNED, 'Which order should a list use?');
    expect((await getItem(PLANNED)).questions!.map((x) => x.id)).toEqual([unit, order]);
    await answer(PLANNED, order, { text: 'Newest first.' });
    const seen = await getItem(PLANNED);
    expect(seen.questions).toEqual([
      expect.objectContaining({ id: order, answer: 'Newest first.' }),
      expect.objectContaining({ id: unit, answer: null }),
    ]);
    expect(seen.open_question!.id).toBe(unit);
  });
});

describe('an agent that knows only `open_question`', () => {
  it('one question: the reply is the same as with several questions off, and at most 5% longer', async () => {
    const replies: Record<string, { text: string; structured: Json }[]> = {};
    for (const several of [false, true]) {
      await start(several);
      const id = await ask(PLANNED, 'Which unit should a recipe show?');
      // DKT-571: the reply that gives the answer lists the decision it wrote, and its
      // token's print hashes decision ids: they differ from one start to the next.
      const mask = (s: string) =>
        s
          .replaceAll(id, 'q_1')
          .replace(/dec_[0-9A-Z]{26}/g, 'dec_1')
          .replace(/(ws1\.\d+\.[\w-]+\.\d+)\.d[0-9a-f]{8}/g, '$1.d');
      const read = async (tool: string, args: Json = {}) => {
        const { text, structured } = expectOk(await h.call(tool, { id: PLANNED, ...args }));
        return { text: mask(text), structured: JSON.parse(mask(JSON.stringify(structured))) };
      };
      const out = [await read('get_item'), await read('get_context', { budget: 'small' })];
      await answer(PLANNED, id, { option: 'Per serving' });
      out.push(await read('get_item'));
      replies[String(several)] = out;
      if (!several) await h.close();
    }
    const [off, on] = [replies.false!, replies.true!];
    for (const [i, before] of off.entries()) {
      const after = on[i]!;
      const growth = (a: string, b: string) => tokens(b) / tokens(a) - 1;
      const [a, b] = [JSON.stringify(before.structured), JSON.stringify(after.structured)];
      console.log(
        `DKT-649 ${['get_item open', 'get_context small, open', 'get_item answered'][i]}: text ${tokens(before.text)} -> ${tokens(after.text)}, structured ${tokens(a)} -> ${tokens(b)}`,
      );
      expect(growth(before.text, after.text)).toBeLessThanOrEqual(0.05);
      expect(growth(a, b)).toBeLessThanOrEqual(0.05);
      expect(b).not.toContain('"questions"');
      // Only the reach is new.
      expect(b.replaceAll(',"reach":"epic"', '')).toBe(a);
      expect(after.text.replaceAll(' · reach epic', '')).toBe(before.text);
    }
  });

  it('asks for it by name: it gets every answer, and nothing it did not get is marked', async () => {
    await start();
    const q = await five();
    const seen = await getItem(PLANNED, { fields: ['open_question'] });
    expect(seen.open_question!.id).toBe(q.rule);
    expect(seen.questions).toHaveLength(5);
    expect([q.unit, q.layout].map(given)).toEqual([true, true]);
  });

  it('with several questions off, gets one ready answer after the other, as today', async () => {
    await start(false);
    const run_id = await claim(TICKET);
    const first = await ask(TICKET, 'Which unit should a recipe show?', { run_id });
    await answer(TICKET, first, { text: 'Grams.' });
    const second = await ask(TICKET, 'Which order should a list use?', { run_id });
    const seen = await getContext(TICKET, { run_id });
    expect(seen.open_question).toMatchObject({ id: first, answer: 'Grams.' });
    expect(seen).not.toHaveProperty('questions');
    expect((await getContext(TICKET, { run_id })).open_question).toMatchObject({
      id: second,
      answer: null,
    });
    const third = await ask(TICKET, 'Which layout should a card use?', { run_id }).catch(
      () => null,
    );
    expect(third).toBeNull();
  });

  it('with several questions off, says that another answer is ready', async () => {
    await start(false);
    const run_id = await claim(TICKET);
    const first = await ask(TICKET, 'Which unit should a recipe show?', { run_id });
    await answer(TICKET, first, { text: 'Grams.' });
    const second = await ask(TICKET, 'Which order should a list use?', { run_id });
    await answer(TICKET, second, { text: 'Newest first.' });
    const seen = await getItem(TICKET, { run_id });
    expect(seen.open_question).toMatchObject({ id: first, answer: 'Grams.' });
    expect(seen.unread_answers).toBe(1);
    expect([first, second].map(given)).toEqual([true, false]);
    const next = await getContext(TICKET, { run_id });
    expect(next.open_question).toMatchObject({ id: second, answer: 'Newest first.' });
    expect([first, second].map(given)).toEqual([true, true]);
  });
});

describe('each answer is given once', () => {
  const PAIRS = READS.flatMap(([a, first]) =>
    READS.map(([b, second]) => [a, b, first, second] as const),
  );

  it.each(PAIRS)('%s, then %s: the second has no answer', async (_a, _b, first, second) => {
    await start(false);
    const id = await ask(PLANNED, 'Which unit should a recipe show?');
    await answer(PLANNED, id, { text: 'Grams.' });
    expect((await first(PLANNED)).open_question).toMatchObject({ id, answer: 'Grams.' });
    expect(given(id)).toBe(true);
    expect((await second(PLANNED)).open_question).toBeNull();
  });

  it.each(READS)(
    '%s, then a takeover: the new lead gets only what nobody was given',
    async (_name, read) => {
      await start();
      const old = await claim(TICKET, h.b, 'old-worker');
      const first = await ask(TICKET, 'Which unit should a recipe show?', { run_id: old }, h.b);
      const second = await ask(TICKET, 'Which order should a list use?', { run_id: old }, h.b);
      await answer(TICKET, first, { text: 'Grams.' });
      expect((await read(TICKET, { run_id: old }, h.b)).text).toContain('Grams.');
      await answer(TICKET, second, { text: 'Newest first.' });
      expectOk(
        await h.call('release_lead', { id: TICKET, run_id: old, reason: 'Handing over.' }, h.b),
      );

      const lead = await claim(TICKET, h.a, 'new-worker');
      const seen = await read(TICKET, { run_id: lead });
      expect(seen.open_question).toMatchObject({ id: second, answer: 'Newest first.' });
      expect(givenAgain(seen, 'Grams.')).toBe(false);
      expect((await read(TICKET, { run_id: lead })).open_question).toBeNull();
      expect((await read(TICKET, { run_id: old }, h.b)).open_question).toBeNull();
    },
  );

  it.each(READS)(
    '%s by a producer that took over: a later lead gets none of it',
    async (_n, read) => {
      const { unit, producer } = await takenOver();
      expect((await read(silent.TICKET, { run_id: producer })).text).toContain('Grams.');
      expect(given(unit)).toBe(true);
      expectOk(
        await h.call('release_lead', {
          id: silent.EPIC,
          run_id: producer,
          reason: 'Handing over.',
        }),
      );
      const next = await h.connect({ name: 'claude-code', version: '1.0.0' });
      const lead = await silent.claimBranch(h, silent.TICKET, 'new-worker', next);
      for (const [, again] of READS) {
        const seen = await again(silent.TICKET, { run_id: lead }, next);
        expect(givenAgain(seen, 'Grams.')).toBe(false);
        expect(seen.questions!.every((x) => x.answer === null)).toBe(true);
      }
    },
  );

  it('two reads at the same moment: one has it', async () => {
    await start();
    const id = await ask(PLANNED, 'Which unit should a recipe show?');
    await answer(PLANNED, id, { text: 'Grams.' });
    const both = await Promise.all([getContext(PLANNED), getItem(PLANNED), getContext(PLANNED)]);
    expect(both.filter((x) => givenAgain(x, 'Grams.'))).toHaveLength(1);
  });

  // DKT-650 (FR-019): the run waits for the owner, not for its own reads.
  it('the run goes on once the last needed question is answered, and reads each answer once', async () => {
    await start();
    const run_id = await claim(TICKET);
    const state = () =>
      (sql().prepare('SELECT state FROM runs WHERE id = ?').get(run_id) as { state: string }).state;
    const first = await ask(TICKET, 'Which unit should a recipe show?', { run_id });
    const second = await ask(TICKET, 'Which order should a list use?', { run_id });
    await answer(TICKET, first, { text: 'Grams.' });
    expect(state()).toBe('needs_input');
    await answer(TICKET, second, { text: 'Newest first.' });
    expect(state()).toBe('open');
    await getItem(TICKET, { run_id, fields: ['status'] });
    expect(given(first) || given(second)).toBe(false);
    const read = await getContext(TICKET, { run_id });
    expect(read.text).toContain('Grams.');
    expect(read.text).toContain('Newest first.');
    expect(given(first) && given(second)).toBe(true);
    // The answer's decision (DKT-570) stays in the context; the answer itself isn't given again.
    expect(givenAgain(await getContext(TICKET, { run_id }), 'Grams.')).toBe(false);
    expect(state()).toBe('open');
  });
});

describe('a shorter reply marks only what it shows, and says what it leaves out', () => {
  const NOTE = 'A long reason that the owner wrote down. '.repeat(23).trim();
  const left = (text: string, n: number) =>
    expect(text).toMatch(new RegExp(`\\b${n} ready answer`));

  it('get_item with other fields, and the summary view', async () => {
    await start();
    const { unit, layout } = await five();
    const fields = await getItem(PLANNED, { fields: ['status'] });
    const summary = await getItem(PLANNED, { view: 'summary' });
    for (const seen of [fields, summary]) {
      expect(seen.unread_answers).toBe(2);
      expect(seen).not.toHaveProperty('questions');
      left(seen.text, 2);
      expect(seen.text).not.toContain('Round to one gram');
    }
    expect([unit, layout].map(given)).toEqual([false, false]);
    const full = await getItem(PLANNED);
    expect(full.questions).toHaveLength(5);
    expect(full).not.toHaveProperty('unread_answers');
    expect(await getItem(PLANNED, { fields: ['status'] })).not.toHaveProperty('unread_answers');
  });

  it('get_context with a small budget drops questions before answers, and the newest answer first', async () => {
    await start();
    const asked: string[] = [];
    for (const n of ['one', 'two', 'three', 'four', 'five'])
      asked.push(await ask(PLANNED, `Which layout should card ${n} use?`));
    const open = await ask(PLANNED, 'Which order should a list use?');
    const also = await ask(PLANNED, 'Which colour should a tag have?');
    for (const id of asked) await answer(PLANNED, id, { option: 'Per serving', note: NOTE });

    const seen = await getContext(PLANNED, { budget: 'small' });
    const shown = seen.questions!.filter((x) => x.answer !== null).map((x) => x.id);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(5);
    expect(shown).toEqual(asked.slice(0, shown.length));
    expect(asked.map(given)).toEqual(asked.map((id) => shown.includes(id)));
    // Whole answers, never a cut one.
    expect(seen.text.split(NOTE)).toHaveLength(shown.length + 1);
    expect(tokens(seen.text)).toBeLessThanOrEqual(1_000);
    expect(seen.open_question!.id).toBe(open);
    expect(seen.questions!.map((x) => x.id)).not.toContain(also);
    left(seen.text, 5 - shown.length);
    expect(seen.text).toContain(`get_item ${PLANNED}`);

    // The rest comes with the next read, and then nothing is left.
    const rest = await getItem(PLANNED);
    expect(rest.questions!.filter((x) => x.answer !== null).map((x) => x.id)).toEqual(
      asked.slice(shown.length),
    );
    expect(asked.every(given)).toBe(true);
  });

  it.each(['get_item', 'get_context'])(
    '%s with `known` never hides a ready answer',
    async (tool) => {
      await start();
      const id = await ask(PLANNED, 'Which unit should a recipe show?');
      await answer(PLANNED, id, { text: 'Grams.' });
      // This reply leaves the answer out, so its token is newer than the answer.
      const before = expectOk(
        await h.call('get_item', { id: PLANNED, fields: ['status'] }),
      ).structured;
      const known = String(before.token);
      for (const args of [{ fields: ['status'] }, { view: 'summary' }]) {
        const again = await getItem(PLANNED, { ...args, known });
        left(again.text, 1);
      }
      expect(given(id)).toBe(false);
      const full = expectOk(await h.call(tool, { id: PLANNED, known }));
      expect(full.text).toContain('Grams.');
      expect(given(id)).toBe(true);
      // DKT-571: its token covers the decision the answer wrote, now that it was given.
      const next = String(full.structured.token);
      expect(expectOk(await h.call(tool, { id: PLANNED, known: next })).structured.unchanged).toBe(
        true,
      );
    },
  );

  it('get_item that fails gives nothing', async () => {
    await start();
    const id = await ask(PLANNED, 'Which unit should a recipe show?');
    await answer(PLANNED, id, { text: 'Grams.' });
    const failed = await h.call('get_item', { id: PLANNED, document_name: 'missing.md' });
    expect(failed.isError).toBe(true);
    expect(given(id)).toBe(false);
  });
});

describe('who may read an answer', () => {
  it.each(READS)('%s: another agent sees that it exists, not what it says', async (_n, read) => {
    await start();
    const { unit, layout, rule } = await five();
    const seen = await read(PLANNED, {}, h.b);
    const other = seen.questions!.filter((x) => [unit, layout].includes(x.id));
    expect(other).toHaveLength(2);
    for (const x of other) {
      expect(x).toMatchObject({ state: 'answered', answer: null });
      expect(x.answered_at).toEqual(expect.any(String));
      expect(x).not.toHaveProperty('choice');
    }
    expect(seen.open_question!.id).toBe(rule);
    expect(JSON.stringify(seen)).not.toMatch(/Round to one gram|wide screen|Per 100 g|None of the/);
    expect(seen.text).toContain('answered');
    expect([unit, layout].map(given)).toEqual([false, false]);
    expect(await getItem(PLANNED, { fields: ['status'] }, h.b)).not.toHaveProperty(
      'unread_answers',
    );
    expect((await read(PLANNED)).text).toContain('Round to one gram');
  });

  it('with one answered question, the text says so to an agent that may not read it', async () => {
    await start(false);
    const id = await ask(PLANNED, 'Which unit should a recipe show?');
    await answer(PLANNED, id, { text: 'Grams.' });
    const seen = await getItem(PLANNED, {}, h.b);
    expect(seen.open_question).toMatchObject({ id, answer: null });
    expect(seen.text).toMatch(/answered .*only its own agent/);
    expect(seen.text).not.toContain('Grams.');
  });
});

describe('recovery_report', () => {
  interface Entry {
    item: { id: string };
    open_question: Question | null;
    questions?: Question[];
  }
  const report = async (args: Json, client: Client) => {
    const { structured, text } = expectOk(await h.call('recovery_report', args, client));
    const entry = (structured.interrupted as Entry[]).find((e) => e.item.id === silent.TICKET)!;
    return { ...entry, text };
  };

  it('lists every question, and gives an answer once to the run that took over', async () => {
    const { unit, order, colour, producer } = await takenOver();
    const stranger = await h.connect({ name: 'other-client', version: '1.0.0' });
    const other = await report({}, stranger);
    expect(other.questions!.map((x) => [x.id, x.state, x.answer])).toEqual([
      [order, 'needed', null],
      [colour, 'needed', null],
      [unit, 'answered', null],
    ]);
    expect(other.open_question!.id).toBe(order);
    expect(given(unit)).toBe(false);

    const own = await report({ run_id: producer }, h.a);
    expect(own.questions![0]).toMatchObject({ id: unit, reach: 'ticket', state: 'answered' });
    expect(own.text).toContain(`Grams. ${'x'.repeat(900)}`);
    expect(given(unit)).toBe(true);
    const again = await report({ run_id: producer }, h.a);
    expect(again.questions!.map((x) => x.id)).toEqual([order, colour]);
    expect((await getItem(silent.TICKET, { run_id: producer })).text).not.toContain('Grams.');
  });
});

describe('closing an item', () => {
  const CLOSE = {
    // Canceling ends the run as well.
    canceled: { route: 'cancel', body: { reason: 'Not needed.' }, run: 'interrupted' },
    // Done while the run waits, then archived: the run is open again.
    done: { route: 'archive', body: undefined, run: 'open' },
  } as const;
  it.each(Object.entries(CLOSE))('%s: all its open questions close at once', async (to, how) => {
    await start();
    const run_id = await claim(TICKET);
    const asked = [
      await ask(TICKET, 'Which unit should a recipe show?', { run_id }),
      await ask(TICKET, 'Which order should a list use?', { run_id }),
      await ask(TICKET, 'Which colour should a tag have?', { run_id }),
    ];
    // More than one clean-up step takes at a time.
    const copy = sql().prepare(
      `INSERT INTO questions (id, item_id, run_id, text, asked_by, reach, created_at, updated_at)
       SELECT ?, item_id, run_id, text, asked_by, reach, created_at, updated_at FROM questions WHERE id = ?`,
    );
    for (let i = 0; i < 110; i++) copy.run(`q_copy${i}`, asked[0]);
    const runState = () =>
      (sql().prepare('SELECT state FROM runs WHERE id = ?').get(run_id) as { state: string }).state;
    expect(runState()).toBe('needs_input');
    if (to === 'done') sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(TICKET);
    const { version } = sql().prepare('SELECT version FROM items WHERE id = ?').get(TICKET) as {
      version: number;
    };
    const closed = await h.server.request(`/api/items/${TICKET}/${how.route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(how.body ? { body: JSON.stringify({ expected_version: version, ...how.body }) } : {}),
    });
    expect(closed.status, await closed.clone().text()).toBe(200);
    const open = sql()
      .prepare('SELECT count(*) AS n FROM questions WHERE item_id = ? AND withdrawn_at IS NULL')
      .get(TICKET) as { n: number };
    expect(open.n).toBe(0);
    for (const id of asked)
      expect(
        sql().prepare('SELECT withdrawn_by, withdrawn_reason FROM questions WHERE id = ?').get(id),
      ).toEqual({
        withdrawn_by: 'Docket',
        withdrawn_reason: `${TICKET} is ${to}; no owner answer is needed.`,
      });
    expect(runState()).toBe(how.run);
  });
});
