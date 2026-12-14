/**
 * The state of a question (DKT-646): one function says whether it is needed
 * now, waits, is being discussed, is answered or is closed, from stored facts
 * and the time. The first table has every state; the second every change from
 * one to another; the last part reads the facts from a real database.
 */
import type { QuestionNeededReason, QuestionState, Status } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import {
  ANSWER_WAIT_MS,
  DISCUSSION_QUIET_MS,
  factsOf,
  kindOf,
  mostUrgent,
  neededNow,
  openOfForm,
  stateOf,
  type QuestionFacts,
  type StoredQuestion,
} from '../../src/domain/questions/state.js';
import { createTestDb, insertItem, insertProject, type TestDb } from '../helpers.js';

const NOW = '2026-12-14T12:00:00.000Z';
const before = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();
const MINUTE = 60_000;

type Asked = Parameters<typeof stateOf>[0];
const asked = (more: Partial<Asked> = {}): Asked => ({
  withdrawn_at: null,
  answered_at: null,
  answer_ready_at: null,
  discussion_at: null,
  waits_for: null,
  ...more,
});
const NO_TICKET: QuestionFacts = { planning: false, ticket: null, last_answered_at: null };
const ticket = (
  status: Status,
  blockers: Status[] = [],
  more: { planning?: boolean; in_epic?: boolean } = {},
): QuestionFacts => ({
  planning: more.planning ?? false,
  ticket: { status, blockers, in_epic: more.in_epic ?? true },
  last_answered_at: null,
});
const waits = asked({ waits_for: 'RCP-3' });
const later = asked({ waits_for: 'later' });

describe('every state', () => {
  it.each<[string, Asked, QuestionFacts, QuestionState, QuestionNeededReason | null]>([
    ['asked, with nothing to wait for', asked(), NO_TICKET, 'needed', null],
    ['asked while the epic is planned', asked(), { ...NO_TICKET, planning: true }, 'needed', null],
    // It waits for a ticket.
    ['the ticket before it is only Ready', waits, ticket('ready', ['ready']), 'waiting', null],
    [
      'one of two before it is built',
      waits,
      ticket('ready', ['progress', 'ready']),
      'waiting',
      null,
    ],
    [
      'nothing before it, the epic is planned',
      waits,
      ticket('planning', [], { planning: true }),
      'waiting',
      null,
    ],
    [
      'the last one before it is being built',
      waits,
      ticket('ready', ['progress']),
      'needed',
      'ticket_next',
    ],
    [
      'the last one before it is in Review',
      waits,
      ticket('ready', ['review']),
      'needed',
      'ticket_next',
    ],
    [
      'the last one is Done but not merged',
      waits,
      ticket('ready', ['done']),
      'needed',
      'ticket_next',
    ],
    [
      'two before it, both being built',
      waits,
      ticket('inbox', ['progress', 'review']),
      'needed',
      'ticket_next',
    ],
    ['nothing before it, the epic is Ready', waits, ticket('ready'), 'needed', 'ticket_unblocked'],
    ['the ticket started anyway', waits, ticket('progress', ['ready']), 'needed', 'ticket_started'],
    ['the ticket is in Review', waits, ticket('review'), 'needed', 'ticket_started'],
    ['the ticket is Done', waits, ticket('done'), 'needed', 'ticket_done'],
    ['the ticket was canceled', waits, ticket('canceled', ['ready']), 'needed', 'ticket_canceled'],
    [
      'it was canceled while the epic is planned',
      waits,
      ticket('canceled', [], { planning: true }),
      'needed',
      'ticket_canceled',
    ],
    [
      'the ticket left the epic',
      waits,
      ticket('ready', ['ready'], { in_epic: false }),
      'needed',
      'ticket_left_epic',
    ],
    ['the ticket is gone', waits, NO_TICKET, 'needed', 'ticket_left_epic'],
    // It waits for "later".
    ['later, while the epic is planned', later, { ...NO_TICKET, planning: true }, 'waiting', null],
    ['later, but planning is over', later, NO_TICKET, 'needed', 'no_ticket'],
    // Discussed, answered, closed: the later fact wins.
    ['discussed', asked({ discussion_at: NOW }), NO_TICKET, 'discussion', null],
    [
      'discussed while it could wait',
      { ...waits, discussion_at: NOW },
      ticket('ready'),
      'discussion',
      null,
    ],
    ['answered', asked({ answered_at: NOW }), NO_TICKET, 'answered', null],
    [
      'answered after a discussion',
      asked({ answered_at: NOW, discussion_at: NOW }),
      NO_TICKET,
      'answered',
      null,
    ],
    [
      'answered while it could wait',
      { ...waits, answered_at: NOW },
      ticket('ready', ['ready']),
      'answered',
      null,
    ],
    ['withdrawn', asked({ withdrawn_at: NOW }), NO_TICKET, 'closed', null],
    [
      'withdrawn while discussed',
      asked({ withdrawn_at: NOW, discussion_at: NOW }),
      NO_TICKET,
      'closed',
      null,
    ],
    [
      'withdrawn while it waited',
      { ...waits, withdrawn_at: NOW },
      ticket('canceled'),
      'closed',
      null,
    ],
    [
      'withdrawn after its answer',
      asked({ withdrawn_at: NOW, answered_at: NOW }),
      NO_TICKET,
      'closed',
      null,
    ],
  ])('%s', (_name, question, facts, state, reason) => {
    expect(stateOf(question, facts, NOW)).toMatchObject({ state, reason });
  });
});

describe('every change', () => {
  const planned = ticket('planning', ['planning'], { planning: true });
  const far = ticket('ready', ['ready']);
  const next = ticket('ready', ['progress']);
  type Moment = [Asked, QuestionFacts];
  it.each<[string, Moment, QuestionState, Moment, QuestionState]>([
    ['needed, then put off', [asked(), NO_TICKET], 'needed', [waits, far], 'waiting'],
    [
      'needed, then discussed',
      [asked(), NO_TICKET],
      'needed',
      [asked({ discussion_at: NOW }), NO_TICKET],
      'discussion',
    ],
    [
      'needed, then answered',
      [asked(), NO_TICKET],
      'needed',
      [asked({ answered_at: NOW }), NO_TICKET],
      'answered',
    ],
    [
      'needed, then withdrawn',
      [asked(), NO_TICKET],
      'needed',
      [asked({ withdrawn_at: NOW }), NO_TICKET],
      'closed',
    ],
    ['waiting, then its ticket is next', [waits, far], 'waiting', [waits, next], 'needed'],
    [
      'its ticket was next, then something new came before it',
      [waits, next],
      'needed',
      [waits, ticket('ready', ['progress', 'inbox'])],
      'waiting',
    ],
    [
      'later, then tied to a ticket',
      [later, { ...NO_TICKET, planning: true }],
      'waiting',
      [waits, planned],
      'waiting',
    ],
    [
      'waiting, then discussed',
      [waits, far],
      'waiting',
      [{ ...waits, discussion_at: NOW }, far],
      'discussion',
    ],
    [
      'waiting, then answered',
      [waits, far],
      'waiting',
      [{ ...waits, answered_at: NOW }, far],
      'answered',
    ],
    [
      'waiting, then withdrawn',
      [waits, far],
      'waiting',
      [{ ...waits, withdrawn_at: NOW }, far],
      'closed',
    ],
    [
      'discussed, then answered',
      [asked({ discussion_at: NOW }), NO_TICKET],
      'discussion',
      [asked({ discussion_at: NOW, answered_at: NOW }), NO_TICKET],
      'answered',
    ],
    [
      'discussed, then withdrawn or replaced',
      [asked({ discussion_at: NOW }), NO_TICKET],
      'discussion',
      [asked({ discussion_at: NOW, withdrawn_at: NOW }), NO_TICKET],
      'closed',
    ],
    [
      'the start of a discussion undone',
      [asked({ discussion_at: NOW }), NO_TICKET],
      'discussion',
      [asked(), NO_TICKET],
      'needed',
    ],
    [
      'discussed while it could wait, then undone',
      [{ ...waits, discussion_at: NOW }, far],
      'discussion',
      [waits, far],
      'waiting',
    ],
    [
      'answered, then undone',
      [asked({ answered_at: NOW }), NO_TICKET],
      'answered',
      [asked(), NO_TICKET],
      'needed',
    ],
    [
      'answered while it could wait, then undone',
      [{ ...waits, answered_at: NOW }, far],
      'answered',
      [waits, far],
      'waiting',
    ],
    [
      'answered after a discussion, then undone',
      [asked({ discussion_at: NOW, answered_at: NOW }), NO_TICKET],
      'answered',
      [asked({ discussion_at: NOW }), NO_TICKET],
      'discussion',
    ],
    [
      'answered, then no longer needed',
      [asked({ answered_at: NOW }), NO_TICKET],
      'answered',
      [asked({ answered_at: NOW, withdrawn_at: NOW }), NO_TICKET],
      'closed',
    ],
    [
      'withdrawn, then undone',
      [asked({ withdrawn_at: NOW }), NO_TICKET],
      'closed',
      [asked(), NO_TICKET],
      'needed',
    ],
  ])('%s', (_name, [was, wasFacts], from, [is, isFacts], to) => {
    expect(stateOf(was, wasFacts, NOW).state).toBe(from);
    expect(stateOf(is, isFacts, NOW).state).toBe(to);
  });
});

describe('what the time decides', () => {
  const answer = (age: number, readyAt: string | null = null) =>
    asked({ answered_at: before(age), answer_ready_at: readyAt });
  it.each<[string, Asked, string | null, boolean, string]>([
    ['just answered', answer(0), null, false, before(-ANSWER_WAIT_MS)],
    ['one second short', answer(ANSWER_WAIT_MS - 1_000), null, false, before(-1_000)],
    ['two minutes later', answer(ANSWER_WAIT_MS), null, true, NOW],
    [
      'another answer a minute ago holds it',
      answer(3 * MINUTE),
      before(MINUTE),
      false,
      before(-MINUTE),
    ],
    ['an older answer holds nothing', answer(3 * MINUTE), before(9 * MINUTE), true, before(MINUTE)],
    ['sent at once', answer(0, NOW), null, true, NOW],
    [
      'sent, then another answer came',
      answer(3 * MINUTE, before(2 * MINUTE)),
      NOW,
      true,
      before(2 * MINUTE),
    ],
  ])('an answer is ready: %s', (_name, question, last, ready, readyAt) => {
    expect(stateOf(question, { ...NO_TICKET, last_answered_at: last }, NOW)).toEqual({
      state: 'answered',
      reason: null,
      ready_at: readyAt,
      ready,
      quiet: false,
    });
  });

  it.each([
    [0, false],
    [DISCUSSION_QUIET_MS - 1_000, false],
    [DISCUSSION_QUIET_MS, true],
  ])('a discussion of %d ms is quiet: %s', (age, quiet) => {
    expect(stateOf(asked({ discussion_at: before(age) }), NO_TICKET, NOW)).toMatchObject({
      state: 'discussion',
      quiet,
    });
  });
});

describe('from the database', () => {
  let t: TestDb;
  const r = () => ({ db: t.db, actor: OWNER_ACTOR, now: NOW });
  const exec = (sql: string, ...params: unknown[]) => t.db.sqlite.prepare(sql).run(...params);
  const setStatus = (id: string, status: Status) =>
    exec('UPDATE items SET status = ? WHERE id = ?', status, id);
  const put = (id: string, item: string, more: Record<string, unknown> = {}) => {
    const row = {
      id,
      item_id: item,
      text: `${id}?`,
      asked_by: 'codex',
      created_at: NOW,
      updated_at: NOW,
      ...more,
    };
    const keys = Object.keys(row);
    exec(
      `INSERT INTO questions (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      ...Object.values(row),
    );
  };
  const stored = (id: string) =>
    t.db.sqlite.prepare('SELECT * FROM questions WHERE id = ?').get(id) as StoredQuestion;
  const now = (id: string) => {
    const { state, reason } = stateOf(stored(id), factsOf(r(), stored(id)), NOW);
    return reason ? `${state}: ${reason}` : state;
  };

  beforeEach(() => {
    t = createTestDb();
    insertProject(t.db);
    // RCP-1 is an epic with a chain of three tickets; RCP-9 is another epic.
    for (const id of ['RCP-1', 'RCP-2', 'RCP-3', 'RCP-4', 'RCP-9']) insertItem(t.db, { id });
    exec("UPDATE items SET type = 'Epic' WHERE id IN ('RCP-1', 'RCP-9')");
    exec("UPDATE items SET epic_id = 'RCP-1' WHERE id IN ('RCP-2', 'RCP-3', 'RCP-4')");
    for (const [from, to] of [
      ['RCP-2', 'RCP-3'],
      ['RCP-3', 'RCP-4'],
    ])
      exec(
        `INSERT INTO links (id, from_id, to_id, type, created_by, version, created_at, updated_at)
         VALUES (?, ?, ?, 'blocks', 'owner', 1, ?, ?)`,
        `lnk_${from}`,
        from,
        to,
        NOW,
        NOW,
      );
  });
  afterEach(() => t.cleanup());

  it('a question for the third ticket becomes needed when the second is being built', () => {
    put('q_1', 'RCP-1', { waits_for: 'RCP-4' });
    expect(now('q_1')).toBe('waiting');
    setStatus('RCP-2', 'progress');
    expect(now('q_1')).toBe('waiting');
    setStatus('RCP-2', 'done');
    setStatus('RCP-3', 'progress');
    expect(now('q_1')).toBe('needed: ticket_next');
    setStatus('RCP-3', 'done');
    expect(now('q_1')).toBe('needed: ticket_unblocked');
    setStatus('RCP-4', 'progress');
    expect(now('q_1')).toBe('needed: ticket_started');
  });

  it('nothing before its ticket: needed once the epic leaves Planning, also when a ticket asked', () => {
    put('q_1', 'RCP-3', { waits_for: 'RCP-2' });
    setStatus('RCP-1', 'planning');
    expect(now('q_1')).toBe('waiting');
    setStatus('RCP-1', 'ready');
    expect(now('q_1')).toBe('needed: ticket_unblocked');
  });

  it('its ticket is canceled, moves to another epic or is deleted', () => {
    put('q_1', 'RCP-1', { waits_for: 'RCP-4' });
    setStatus('RCP-4', 'canceled');
    expect(now('q_1')).toBe('needed: ticket_canceled');
    setStatus('RCP-4', 'ready');
    exec("UPDATE items SET epic_id = 'RCP-9' WHERE id = 'RCP-4'");
    expect(now('q_1')).toBe('needed: ticket_left_epic');
    exec("DELETE FROM items WHERE id = 'RCP-4'");
    expect(now('q_1')).toBe('needed: ticket_left_epic');
  });

  it('counts the last answer of the whole epic, and no other', () => {
    put('q_1', 'RCP-1', { answer: 'Yes', answered_at: before(3 * MINUTE) });
    put('q_2', 'RCP-3', { answer: 'No', answered_at: before(MINUTE) });
    put('q_3', 'RCP-9', { answer: 'No', answered_at: NOW });
    expect(factsOf(r(), stored('q_1')).last_answered_at).toBe(before(MINUTE));
    expect(stateOf(stored('q_1'), factsOf(r(), stored('q_1')), NOW).ready).toBe(false);
    expect(factsOf(r(), stored('q_3')).last_answered_at).toBe(NOW);
  });

  it('gives callers the needed ones, the most urgent one and the one of a kind', () => {
    const form = (more: object) =>
      JSON.stringify({
        context: 'c',
        why_it_matters: 'w',
        options: [],
        recommendation_reason: 'r',
        details: null,
        ...more,
      });
    const at = (minutes: number) => before((10 - minutes) * MINUTE);
    put('q_wait', 'RCP-1', { waits_for: 'RCP-4', created_at: at(0) });
    expect(mostUrgent(r(), 'RCP-1')?.id).toBe('q_wait');
    expect(neededNow(r(), 'RCP-1')).toEqual([]);
    put('q_talk', 'RCP-1', { discussion_at: NOW, created_at: at(1) });
    expect(mostUrgent(r(), 'RCP-1')?.id).toBe('q_talk');
    put('q_rule', 'RCP-1', { reach: 'all', created_at: at(2) });
    put('q_plan', 'RCP-1', {
      created_at: at(3),
      form: form({ form: { kind: 'confirm_outcomes', outcomes: 'A list.' } }),
    });
    put('q_done', 'RCP-1', { answer: 'x', answered_at: NOW, created_at: at(4) });
    put('q_other', 'RCP-3', { created_at: at(5) });
    expect(neededNow(r(), 'RCP-1').map((q) => q.id)).toEqual(['q_rule', 'q_plan']);
    expect(mostUrgent(r(), 'RCP-1')?.id).toBe('q_rule');
    expect(openOfForm(r(), 'RCP-1', 'outcomes')?.id).toBe('q_plan');
    expect(openOfForm(r(), 'RCP-1', 'approval')).toBeNull();
    expect(mostUrgent(r(), 'RCP-2')).toBeNull();
  });

  it('says what a question is from its form and reach', () => {
    const base = {
      context: 'c',
      why_it_matters: 'w',
      options: [],
      recommendation_reason: 'r',
      details: null,
    };
    const kind = (more: object, reach: StoredQuestion['reach'] = null) =>
      kindOf({ form: JSON.stringify({ ...base, ...more }), reach });
    expect(kindOf({ form: null, reach: null })).toBe('plain');
    expect(kind({}, 'ticket')).toBe('plain');
    expect(kind({}, 'epic')).toBe('plain');
    expect(kind({}, 'project')).toBe('rule');
    expect(kind({}, 'all')).toBe('rule');
    expect(kind({ ready_with_gaps: { gaps: ['g'] } })).toBe('known_gaps');
    expect(kind({ scope_decision: { ticket_id: 'RCP-2', reasons: ['letter'] } })).toBe('scope');
    expect(
      kind({
        gap: {
          kind: 'action',
          operation: 'deploy',
          target: 'docket',
          environment: 'production',
          role: 'implementer',
          uncovered_field: 'operation',
        },
      }),
    ).toBe('permission');
    expect(
      kind({
        form: {
          kind: 'approve_planning_set',
          documents: [
            { name: 'spec.md', document_version_id: 'dv_1' },
            { name: 'plan.md', document_version_id: 'dv_2' },
          ],
        },
      }),
    ).toBe('approval');
  });
});
