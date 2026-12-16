/**
 * When the owner's answers reach the agent (DKT-650, epic DKT-306): at *Send*,
 * at once for a single question, or 2 minutes after the owner's last answer on
 * the epic, computed from what is stored, so a restart loses nothing and sends
 * nothing twice. The test clock stands in for every wait. All content is
 * synthetic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { In, Services } from '../../src/domain/contracts.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { onItemClosed } from '../../src/domain/shared-changes.js';
import { answersOnce } from '../../src/jobs/sweeper.js';
import { askForm } from '../helpers.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';
import { createTestServer } from './harness.js';

let d: Domain;
let epic: Actor;
let lead: Actor;
const later: { cleanup(): Promise<void> }[] = [];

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
afterEach(async () => {
  for (const s of later.splice(0)) await s.cleanup();
  await d.cleanup();
});

const ask = (by: Actor, id: string, text: string) =>
  (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        reach: id === 'RCP-1' ? 'epic' : 'ticket',
        run_id: by.run_id!,
      }),
    ) as { question_id: string }
  ).question_id;
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  ).result;
const save = (question_id: string) =>
  owner((w, s) => s.questions.answer(w, { question_id, expected_version: 1, option: 'Per 100 g' }));
const sendNow = (item_id = 'RCP-1') => owner((w, s) => s.questions.sendNow(w, { item_id }));
/** The answers an agent reading the item gets; `get_context` marks them given. */
const reads = (by: Actor, id = 'RCP-17') => {
  const { item } = d.services.context.getContext(d.read(by), { id, budget: 'small' });
  const shown = [...(item.questions ?? []), ...(item.open_question ? [item.open_question] : [])];
  return [...new Set(shown.filter((q) => q.answer !== null).map((q) => q.id))].sort();
};
const sent = () =>
  d.rows<{ item_id: string; summary: string; data: string }>(
    "SELECT item_id, summary, data FROM events WHERE type = 'question.answers_sent' ORDER BY seq",
  );
const answered = () =>
  d
    .rows<{ data: string }>("SELECT data FROM events WHERE type = 'question.answered' ORDER BY seq")
    .map((e) => {
      const { question_id, held } = JSON.parse(e.data) as { question_id: string; held?: boolean };
      return held ? { question_id, held } : { question_id };
    });
const runState = (by: Actor) =>
  d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', by.run_id).state;
const later10s = () => d.clock.advance(10_000);

describe('a single question', () => {
  it('goes to the agent at once and wakes it', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    expect(runState(lead)).toBe('needs_input');
    save(q);
    expect(answered()).toEqual([{ question_id: q }]);
    // FR-019: no longer waiting for the owner once the last needed question is answered.
    expect(runState(lead)).toBe('open');
    expect(reads(lead)).toEqual([q]);
    // A single answer is its own message: nothing more is written for it.
    expect(sent()).toEqual([]);
    expect(runState(lead)).toBe('open');
  });

  it('works exactly as today with the switch off, also with another question open', () => {
    start('off');
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    ask(epic, 'RCP-1', 'Who may change a shared plan?');
    save(first);
    expect(answered()).toEqual([{ question_id: first }]);
    expect(d.row('SELECT answer_ready_at FROM questions WHERE id = ?', first)).toEqual({
      answer_ready_at: d.clock.now().toISOString(),
    });
    // As today: the run waits until its agent reads the answer.
    expect(runState(lead)).toBe('needs_input');
    expect(reads(lead)).toEqual([first]);
    expect(runState(lead)).toBe('open');
    expect(sent()).toEqual([]);
    expect(answersOnce(d.server.runtime)).toBe(0);
  });
});

describe('several questions', () => {
  it('hold each answer until 2 minutes after the last one, then send them in one message', () => {
    start();
    const ids = [1, 2, 3, 4, 5, 6].map((n) => ask(lead, 'RCP-17', `Which plan rule ${n} holds?`));
    for (const [n, id] of ids.entries()) {
      save(id);
      // The run waits for the owner until the last needed question is answered (FR-019).
      expect(runState(lead)).toBe(n < ids.length - 1 ? 'needs_input' : 'open');
      later10s();
    }
    // Every answer waits for the others: none is told and the agent sees none.
    expect(answered().every((e) => e.held)).toBe(true);
    expect(d.services.questions.anythingDue(d.read())).toBe(false);
    expect(reads(lead)).toEqual([]);
    expect(runState(lead)).toBe('open');

    // 2 minutes after the last answer, not after the first.
    d.clock.advance(minutes(2) - 60_000);
    expect(answersOnce(d.server.runtime)).toBe(0);
    d.clock.advance(60_000);
    expect(answersOnce(d.server.runtime)).toBe(1);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({
      item_id: 'RCP-17',
      summary: 'Your 6 answers went to the agent together.',
    });
    expect(JSON.parse(sent()[0]!.data)).toMatchObject({ question_ids: ids });
    expect(answersOnce(d.server.runtime)).toBe(0);
    expect(reads(lead)).toEqual([...ids].sort());
    // Given once.
    expect(reads(lead)).toEqual([]);
    expect(runState(lead)).toBe('open');
  });

  it('starts the 2 minutes again when the owner answers more halfway', () => {
    start();
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(lead, 'RCP-17', 'Which day starts the week?');
    ask(lead, 'RCP-17', 'Does a reload keep the filter?');
    save(first);
    d.clock.advance(minutes(1));
    save(second);
    d.clock.advance(minutes(1) + 1_000);
    // 2 minutes after the first answer: still held, because the owner kept answering.
    expect(answersOnce(d.server.runtime)).toBe(0);
    expect(reads(lead)).toEqual([]);
    d.clock.advance(minutes(1));
    // A needed question is left: the sweep doesn't wake the agent, but one that reads gets them.
    expect(answersOnce(d.server.runtime)).toBe(0);
    expect(reads(lead)).toEqual([first, second].sort());
  });

  it('wake nobody while a needed question is left, until Send these now', () => {
    start();
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    ask(lead, 'RCP-17', 'Which day starts the week?');
    save(first);
    save(second);
    d.clock.advance(minutes(5));
    // The epic's own answer goes; the ticket with a needed question left waits.
    expect(answersOnce(d.server.runtime)).toBe(1);
    expect(sent().map((e) => e.item_id)).toEqual(['RCP-1']);

    sendNow();
    expect(sent().map((e) => e.item_id)).toEqual(['RCP-1', 'RCP-17']);
    expect(reads(lead)).toEqual([first]);
    expect(reads(epic, 'RCP-1')).toEqual([second]);
    // Nothing is left to send.
    const refused = (() => {
      try {
        sendNow();
      } catch (err) {
        return (err as Error).message;
      }
      return null;
    })();
    expect(refused).toBe('Nothing to send: the agent already has every saved answer.');
  });

  it('sends at Send these now at once, and the 2 minutes then send nothing twice', () => {
    start();
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(lead, 'RCP-17', 'Which day starts the week?');
    save(first);
    save(second);
    sendNow();
    expect(sent()).toHaveLength(1);
    d.clock.advance(minutes(3));
    expect(answersOnce(d.server.runtime)).toBe(0);
    expect(reads(lead)).toEqual([first, second].sort());
  });

  it('that can wait arrive in one message 2 minutes after the last answer (FR-016)', () => {
    start();
    // RCP-22 waits for RCP-12, which hasn't started: its questions can wait.
    d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-12'").run();
    const first = ask(lead, 'RCP-17', 'Which paper sizes must a printed plan fit?');
    const second = ask(lead, 'RCP-17', 'Which margins does a printed plan keep?');
    d.sql
      .prepare("UPDATE questions SET waits_for = 'RCP-22' WHERE id IN (?, ?)")
      .run(first, second);
    save(first);
    later10s();
    save(second);
    d.clock.advance(minutes(2));
    expect(answersOnce(d.server.runtime)).toBe(1);
    expect(JSON.parse(sent()[0]!.data)).toMatchObject({ question_ids: [first, second] });
  });
});

describe('a restart', () => {
  it('loses nothing and sends nothing twice', async () => {
    start();
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(lead, 'RCP-17', 'Which day starts the week?');
    save(first);
    save(second);
    // Docket restarts on the same data during the 2 minutes.
    const next = createTestServer({
      clock: d.clock,
      dataDir: d.server.dataDir,
      env: { DOCKET_SEVERAL_QUESTIONS: 'on' },
    });
    later.push(next);
    d.clock.advance(minutes(2));
    expect(answersOnce(next.runtime)).toBe(1);
    expect(answersOnce(next.runtime)).toBe(0);
    expect(answersOnce(d.server.runtime)).toBe(0);
    expect(sent()).toHaveLength(1);
    expect(reads(lead)).toEqual([first, second].sort());
  });
});

describe('the run', () => {
  it('waits for the owner only while a needed question is open, not one that can wait (FR-019)', () => {
    start();
    d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-12'").run();
    const needed = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const canWait = ask(lead, 'RCP-17', 'Which paper sizes must a printed plan fit?');
    d.sql.prepare("UPDATE questions SET waits_for = 'RCP-22' WHERE id = ?").run(canWait);
    expect(runState(lead)).toBe('needs_input');
    save(needed);
    // Only the question that can wait is open: the run goes on, before its agent reads.
    expect(runState(lead)).toBe('open');
    d.clock.advance(minutes(2));
    expect(reads(lead)).toEqual([needed]);
    expect(runState(lead)).toBe('open');
    expect(reads(lead)).toEqual([]);
  });

  it('waits again for a new needed question, also with an answer unread, and not after it', () => {
    start();
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    save(first);
    expect(runState(lead)).toBe('open');
    // The agent asks again before it read the first answer.
    const second = ask(lead, 'RCP-17', 'Which day starts the week?');
    expect(runState(lead)).toBe('needs_input');
    // Reading the first answer leaves it waiting for the second.
    expect(reads(lead)).toEqual([first]);
    expect(runState(lead)).toBe('needs_input');
    save(second);
    expect(runState(lead)).toBe('open');
    expect(reads(lead)).toEqual([second]);
    expect(reads(lead)).toEqual([]);
  });

  /** The agent answered once, asked again before reading, and the second question is withdrawn. */
  const askedAgainThenWithdrawn = (withdraw: (second: string) => void) => {
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    save(first);
    const second = ask(lead, 'RCP-17', 'Which day starts the week?');
    expect(runState(lead)).toBe('needs_input');
    withdraw(second);
    return first;
  };
  const byItsAgent = (question_id: string) =>
    d.write(lead, (w, s) =>
      s.messages.withdraw(w, { question_id, reason: 'Found it in the code.' }),
    );

  it('goes on when its last needed question is withdrawn, also with an answer unread', () => {
    start();
    const first = askedAgainThenWithdrawn(byItsAgent);
    expect(runState(lead)).toBe('open');
    expect(reads(lead)).toEqual([first]);
    expect(runState(lead)).toBe('open');
  });

  it('goes on when Docket withdraws its last needed question as the item closes', () => {
    start();
    askedAgainThenWithdrawn(() =>
      d.write(lead, (w) => {
        w.db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-17'").run();
        onItemClosed(w, d.server.runtime.config, 'RCP-17', 'done');
      }),
    );
    // It no longer waits; since DKT-783 the close also ends a closed ticket's lead.
    expect(runState(lead)).toBe('finished');
  });

  it('waits until its agent reads, with the switch off, when the question is withdrawn', () => {
    start('off');
    const first = askedAgainThenWithdrawn(byItsAgent);
    expect(runState(lead)).toBe('needs_input');
    expect(reads(lead)).toEqual([first]);
    expect(runState(lead)).toBe('open');
  });

  it('waits for the owner again when the last answer is undone', () => {
    start();
    const q = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    save(q);
    expect(runState(lead)).toBe('open');
    const { mutation_id } = d.row<{ mutation_id: string }>(
      "SELECT mutation_id FROM events WHERE type = 'question.answered'",
    );
    d.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'undo', args: { mutation_id } },
      (w) => d.services.undo.undo(w, { mutation_id }),
    );
    expect(d.row('SELECT answered_at FROM questions WHERE id = ?', q)).toEqual({
      answered_at: null,
    });
    expect(runState(lead)).toBe('needs_input');
  });
});

describe('an item wait without a question (docket-wait --decision ITEM)', () => {
  const wait = async (item: string, ref?: string) => {
    const res = await d.server.request(
      `/agent/changes/wait?until_decision=${item}${ref ? `&decision_ref=${ref}` : ''}&timeout_s=0&format=text`,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    const [, outcome, got] = /^(changed|timeout) decision_ref=(\S+)\n$/.exec(text) ?? [];
    return { outcome, ref: got };
  };

  it('ends on Send these now while another needed question is open', async () => {
    start();
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    ask(lead, 'RCP-17', 'Which day starts the week?');
    save(first);
    const pinned = await wait('RCP-17');
    expect(pinned).toMatchObject({
      outcome: 'timeout',
      ref: expect.stringMatching(/^RCP-17_\d+$/),
    });
    d.clock.advance(minutes(5));
    expect(await wait('RCP-17', pinned.ref)).toMatchObject({ outcome: 'timeout' });
    sendNow();
    expect(await wait('RCP-17', pinned.ref)).toMatchObject({ outcome: 'changed', ref: pinned.ref });
  });

  it('ends 2 minutes after the other question is answered', async () => {
    start();
    const first = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const second = ask(lead, 'RCP-17', 'Which day starts the week?');
    save(first);
    const pinned = await wait('RCP-17');
    save(second);
    expect(await wait('RCP-17', pinned.ref)).toMatchObject({ outcome: 'timeout' });
    d.clock.advance(minutes(2));
    expect(await wait('RCP-17', pinned.ref)).toMatchObject({ outcome: 'changed' });
    // Another agent's wait on the same item that was pinned to a question still ends on its own.
    expect(await wait('RCP-17', first)).toMatchObject({ outcome: 'changed', ref: first });
  });
});
