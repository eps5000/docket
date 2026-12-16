/**
 * Questions asked together are one card in the chat (DKT-660, epic DKT-306;
 * FR-032, FR-034). The questions an agent asks in one chat turn, for one epic,
 * are one card that lists each with its state now, read from the stored
 * questions on every read, so a reload shows it the same. One question keeps
 * today's card, and so does every question asked before the update (no reach
 * recorded), also when one turn asked several. With several questions off,
 * every card is as before. All content is synthetic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { chatReadResponse } from '@docket/shared';
import type { In } from '../../src/domain/contracts.js';
import { withdrawQuestion } from '../../src/domain/questions/withdraw.js';
import type { StoredQuestion } from '../../src/domain/questions/state.js';
import { OWNER_ACTOR, registerChatSession, type Actor } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
/** The chat's agent, with a run on the epic and one on RCP-17, both in the chat's session. */
let runs: Map<string, Actor>;
afterEach(() => d.cleanup());

const start = (several: 'on' | 'off' = 'on') => {
  d = startDomain({ env: { DOCKET_SEVERAL_QUESTIONS: several } });
  runs = new Map(
    ['RCP-1', 'RCP-17'].map((id) => {
      const agent = d.agent('codex');
      const { run_id } = d.write(agent, (w, s) => s.runs.claim(w, { id } as In<'claim_lead'>));
      return [id, { ...agent, run_id }];
    }),
  );
};

/** The owner writes in the project's chat; the turn runs in `sess-codex`, so what codex does is tagged to it. */
function turn(body = 'What do you need from me?') {
  const version = (
    d.sql.prepare("SELECT version FROM chats WHERE id = 'ch_a_RCP'").get() as
      { version: number } | undefined
  )?.version;
  const sent = d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_RCP', body, version ?? 0));
  d.sql
    .prepare("UPDATE chat_turns SET state = 'done' WHERE chat_id = 'ch_a_RCP' AND id <> ?")
    .run(sent.turn.id);
  d.sql
    .prepare(
      "UPDATE chat_turns SET state = 'running', mcp_session_id = ?, lease_until = ? WHERE id = ?",
    )
    .run('sess-codex', '2099-01-01T00:00:00.000Z', sent.turn.id);
  registerChatSession(d.server.runtime.db, 'sess-codex');
  return sent.turn.id;
}

const ask = (text: string, id = 'RCP-1', reach: 'epic' | null = 'epic') => {
  d.clock.advance(minutes(1));
  const agent = runs.get(id)!;
  return (
    d.write(agent, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        ...(reach ? { reach } : {}),
        run_id: agent.run_id!,
      } as never),
    ) as { question_id: string }
  ).question_id;
};

/** The chat as the page reads it: a reload reads the same. */
const read = () =>
  chatReadResponse
    .parse(d.services.chats.advisor(d.read(OWNER_ACTOR), 'RCP'))
    .cards.filter((card) => card.kind === 'question');

const stored = (id: string) =>
  d.sql.prepare('SELECT * FROM questions WHERE id = ?').get(id) as StoredQuestion;

describe('questions asked in one turn', () => {
  it('are one card that lists each question with its state', () => {
    start();
    const t = turn();
    const a = ask('Who may change a shared plan?');
    const b = ask('Where does the week go after a reload?', 'RCP-17');
    const c = ask('Which paper sizes must a printed plan fit?');
    const cards = read();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      turn_id: t,
      record_id: a,
      state: 'open',
      href: '/items/RCP-1',
      questions: [
        { id: a, text: 'Who may change a shared plan?', state: 'needed', answer: null },
        { id: b, text: 'Where does the week go after a reload?', state: 'needed', answer: null },
        {
          id: c,
          text: 'Which paper sizes must a printed plan fit?',
          state: 'needed',
          answer: null,
        },
      ],
    });
  });

  it('shows what is answered, withdrawn by Docket or in discussion, from the stored questions', () => {
    start();
    turn();
    const a = ask('Who may change a shared plan?');
    const b = ask('Where does the week go after a reload?');
    const c = ask('Which paper sizes must a printed plan fit?');
    d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      d.services.questions.answer(w, {
        question_id: a,
        expected_version: 1,
        option: 'Per 100 g',
      } as never),
    );
    d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      withdrawQuestion(w, { config: d.server.runtime.config }, stored(b), {
        by: 'Docket',
        reason: 'The list of gaps changed.',
        summary: 'Docket withdrew a question',
      }),
    );
    d.sql
      .prepare('UPDATE questions SET discussion_at = ?, discussion_text = ? WHERE id = ?')
      .run(d.clock.now().toISOString(), 'Let us talk first.', c);
    const [card] = read();
    expect(card!.questions).toEqual([
      { id: a, text: 'Who may change a shared plan?', state: 'answered', answer: 'Per 100 g' },
      { id: b, text: 'Where does the week go after a reload?', state: 'closed', answer: null },
      {
        id: c,
        text: 'Which paper sizes must a printed plan fit?',
        state: 'discussion',
        answer: null,
      },
    ]);
    expect(card!.state).toBe('open');
    // Nothing was kept from the first read: the same read again shows the same.
    expect(read()).toEqual([card]);
  });

  it('are one card per turn: a later turn has its own', () => {
    start();
    turn();
    ask('Who may change a shared plan?');
    ask('Where does the week go after a reload?');
    turn('And now?');
    const c = ask('Which paper sizes must a printed plan fit?');
    const cards = read();
    expect(cards).toHaveLength(2);
    expect(cards[0]!.questions).toHaveLength(2);
    // One question in a turn keeps today's card.
    expect(cards[1]).toMatchObject({ record_id: c, state: 'open' });
    expect(cards[1]!.questions).toBeUndefined();
  });

  it('with several questions off, each question keeps its own card', () => {
    start('off');
    turn();
    const a = ask('Who may change a shared plan?');
    const b = ask('Where does the week go after a reload?', 'RCP-17');
    const cards = read();
    expect(cards.map((card) => card.record_id)).toEqual([a, b]);
    expect(cards.every((card) => card.questions === undefined)).toBe(true);
  });

  it('an old chat, asked before the update, shows its cards unchanged (FR-034)', () => {
    start('off');
    turn();
    const a = ask('Who may change a shared plan?', 'RCP-1', null);
    const b = ask('Where does the week go after a reload?', 'RCP-17', null);
    const before = read();
    expect(before.map((card) => card.record_id)).toEqual([a, b]);
    // The update turns several questions on; the stored chat reads the same.
    d.server.runtime.config.severalQuestions = true;
    expect(read()).toEqual(before);
    // The switch is on: a turn after the update groups its questions.
    turn('And now?');
    const c = ask('Which paper sizes must a printed plan fit?');
    ask('Should the week stay after a sign-out?', 'RCP-17');
    const after = read();
    expect(after.slice(0, 2)).toEqual(before);
    expect(after).toHaveLength(3);
    expect(after[2]).toMatchObject({ record_id: c, questions: [{ id: c }, {}] });
  });
});
