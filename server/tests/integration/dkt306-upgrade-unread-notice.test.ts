import { questionEntries } from '../../src/domain/questions/entries.js';
import { questionSetSchema } from '@docket/shared';
import { afterEach, expect, it } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { answersOnce } from '../../src/jobs/sweeper.js';
import { askForm } from '../helpers.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
afterEach(() => d.cleanup());

function upgrade() {
  d = startDomain();
  const id = 'RCP-17';
  const agent = d.agent('codex');
  const { run_id } = d.write(agent, (w, s) => s.runs.claim(w, { id } as In<'claim_lead'>));
  const lead = { ...agent, run_id };
  const ask = (text: string) =>
    (
      d.write(lead, (w, s) =>
        s.messages.askOwner(w, { id, run_id, ...askForm(text), reach: 'ticket' }),
      ) as { question_id: string }
    ).question_id;
  const save = (question_id: string) =>
    d.write(OWNER_ACTOR, (w, s) =>
      s.questions.answer(w, { question_id, expected_version: 1, option: 'Per 100 g' }),
    );
  const old = ask('Which weight should the card use?');
  save(old);
  // Migration 0079 added a nullable column. The original owner event already
  // woke the agent, but the agent had not read the answer when we upgraded.
  d.sql
    .prepare(
      'UPDATE questions SET answer_ready_at = NULL, revision = 1, reach = NULL, decision_id = NULL WHERE id = ?',
    )
    .run(old);
  const notices = () =>
    d.rows(
      `SELECT type FROM events WHERE item_id = ? AND actor_kind = 'owner'
      AND ((type = 'question.answered' AND json_extract(data, '$.question_id') = ?
        AND NOT coalesce(json_extract(data, '$.held'), 0))
        OR (type = 'question.answers_sent' AND ? IN
          (SELECT value FROM json_each(data, '$.question_ids'))))`,
      id,
      old,
      old,
    );
  expect(notices()).toEqual([{ type: 'question.answered' }]);
  const read = () => {
    const { item } = d.services.context.getContext(d.read(lead), { id, budget: 'small' });
    return (item.questions ?? (item.open_question ? [item.open_question] : []))
      .filter((q) => q.id === old)
      .map((q) => q.answer);
  };
  return { old, ask, save, notices, read };
}

it('does not announce the old unread answer again on the first or later sweeps', () => {
  const { old, notices, read } = upgrade();
  const stored = () => d.row('SELECT * FROM questions WHERE id = ?', old);
  const before = stored();
  expect(before).toMatchObject({ read_by_agent_at: null, answer_ready_at: null });
  d.clock.advance(minutes(3));
  answersOnce(d.server.runtime);
  expect(notices()).toEqual([{ type: 'question.answered' }]);
  expect(answersOnce(d.server.runtime)).toBe(0);
  expect(stored()).toEqual(before);
  expect(read()).toEqual([expect.stringContaining('Per 100 g')]);
  expect(read()).toEqual([]);
});

it('keeps an announced answer available immediately and out of a later Send batch', () => {
  const { ask, save, notices, read } = upgrade();
  const next = ask('Which weight should the list use?');
  ask('Which weight should the export use?');
  save(next);
  d.write(OWNER_ACTOR, (w, s) => s.questions.sendNow(w, { item_id: 'RCP-1' }));
  expect(notices()).toEqual([{ type: 'question.answered' }]);
  expect(read()).toEqual([expect.stringContaining('Per 100 g')]);
  expect(read()).toEqual([]);
});

it('shows only genuinely held answers in Needs you and the Send window when more questions join', () => {
  const { old, ask, save } = upgrade();
  const owner = d.read(OWNER_ACTOR);
  const group = () =>
    questionEntries(owner, { config: d.server.runtime.config }, 'RCP').find(
      (g) => g.item_id === 'RCP-1',
    );
  const window = (open?: string) =>
    questionSetSchema.parse(d.services.questions.set(owner, { item_id: 'RCP-1', open }));
  const next = ask('Which weight should the index use?');
  const later = ask('Which weight should the notes use?');
  save(next);
  expect.soft(group()?.unsent).toBe(1);
  expect(window().unsent).toBe(1);
  expect
    .soft(
      window()
        .questions.map((q) => q.id)
        .sort(),
    )
    .toEqual([next, later].sort());
  expect(window(old).questions.find((q) => q.id === old)?.state).toBe('answered');
  d.write(OWNER_ACTOR, (w, s) => s.questions.sendNow(w, { item_id: 'RCP-1' }));
  expect(group()?.unsent).toBe(0);
  expect(window().questions.map((q) => q.id)).toEqual([later]);
});

it('keeps a previously announced unread answer available when edited beside another open question', () => {
  const { old, ask, read } = upgrade();
  ask('Which weight should the sidebar use?');
  d.write(OWNER_ACTOR, (w, s) =>
    s.questions.answer(w, { question_id: old, expected_version: 1, option: 'Per serving' }),
  );
  expect(read()).toEqual([expect.stringContaining('Per serving')]);
  expect(read()).toEqual([]);
});

it('sends one later question immediately without resending the old answer', () => {
  const { old, ask, save, notices, read } = upgrade();
  const next = ask('Which weight should the header use?');
  const owner = d.read(OWNER_ACTOR);
  const window = (open?: string) =>
    questionSetSchema.parse(d.services.questions.set(owner, { item_id: 'RCP-1', open }));
  expect
    .soft(
      questionEntries(owner, { config: d.server.runtime.config }, 'RCP').find(
        (g) => g.item_id === 'RCP-1',
      )?.unsent,
    )
    .toBe(0);
  expect(window().unsent).toBe(0);
  expect.soft(window().questions.map((q) => q.id)).toEqual([next]);
  expect(window(old).questions.find((q) => q.id === old)?.state).toBe('answered');
  save(next);
  expect(d.row('SELECT answer_ready_at FROM questions WHERE id=?', next)).toMatchObject({
    answer_ready_at: expect.any(String),
  });
  expect(notices()).toEqual([{ type: 'question.answered' }]);
  expect(read()).toEqual([expect.stringContaining('Per 100 g')]);
  expect(read()).toEqual([]);
});

it('does not create a coordinator relay when editing an already announced answer without a relay', () => {
  const { old, read } = upgrade();
  d.sql
    .prepare('UPDATE runs SET orchestrator=? WHERE id=(SELECT run_id FROM questions WHERE id=?)')
    .run(
      JSON.stringify({
        name: 'codex',
        dispatch_id: 'ctx_synthetic',
        session_id: 'sess-coordinator',
      }),
      old,
    );
  d.write(OWNER_ACTOR, (w, s) =>
    s.questions.answer(w, { question_id: old, expected_version: 1, option: 'Per serving' }),
  );
  d.clock.advance(minutes(3));
  answersOnce(d.server.runtime);
  expect(
    d.rows(
      "SELECT type FROM events WHERE item_id='RCP-17' AND type IN ('question.relayed','question.answers_sent')",
    ),
  ).toEqual([]);
  expect(read()).toEqual([expect.stringContaining('Per serving')]);
  expect(read()).toEqual([]);
});
