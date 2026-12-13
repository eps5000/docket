import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EPIC_HEADLINE_STATES, PROBLEM_KINDS, epicHeadlineSchema } from '@docket/shared';
import { classifyEpic } from '../../src/domain/epic-headline.js';
import {
  PROBLEM_HEADLINE_TITLES,
  PROBLEM_HANDLER_WORDS,
  LATER_OWNER_STEP_DETAIL,
} from '../../src/domain/headline-words.js';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'GF');
});
afterEach(() => d.cleanup());

function epic(title: string, project = 'GF', number?: number): string {
  if (number) d.sql.prepare('UPDATE projects SET next_seq = ? WHERE key = ?').run(number, project);
  const id = d.write(d.agent('codex', { label: 'fixture-producer' }), (w, s) =>
    s.items.create(w, {
      project,
      type: 'Epic',
      title,
      priority: 2,
      status: 'planning',
      acceptance: ['The fixture is complete'],
    }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

function ticket(parent: string, project = 'GF'): string {
  const id = d.write(d.agent('codex', { label: 'fixture-implementer' }), (w, s) =>
    s.items.create(w, {
      project,
      type: 'Task',
      title: 'Build the epic',
      priority: 2,
      status: 'planning',
      epic: parent,
      acceptance: ['The fixture is complete'],
    }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

function blocks(from: string, to: string): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
       VALUES (?,?,?,'blocks','fixture',?,?)`,
    )
    .run(`lnk_${from}_${to}`, from, to, now, now);
}

function question(id: string, text: string): string {
  const now = d.clock.now().toISOString();
  const qid = `q_${id}`;
  d.sql
    .prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run(qid, id, text, 'fixture-producer', now, now);
  return qid;
}

function releaseStep(id: string): void {
  d.sql.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
    JSON.stringify([
      {
        kind: 'release_review',
        target: 'production_smoke',
        text: 'Release to production.',
        source: 'declared',
      },
    ]),
    id,
  );
}

const headline = (id: string) => d.services.views.itemDetail(d.read(), { id }).headline;

describe('DKT-490 epic headline from live records', () => {
  it('follows a waiter to the one question releasing two finished epics, then changes on the next read', () => {
    const waiting = epic('Waiting feature', 'GF', 800);
    ticket(waiting);
    const first = epic('Visual foundations', 'GF', 820);
    const second = epic('Documents groundwork', 'GF', 840);
    forceStatus(d, first, 'progress');
    forceStatus(d, second, 'progress');
    forceStatus(d, ticket(first), 'done');
    forceStatus(d, ticket(second), 'done');
    blocks(first, waiting);
    blocks(second, waiting);
    releaseStep(first);
    releaseStep(second);
    const qid = question(
      first,
      `Release ${first} (Visual foundations) and ${second} (Documents groundwork) to production?`,
    );
    d.sql.prepare('UPDATE questions SET form = ? WHERE id = ?').run(
      JSON.stringify({
        options: [{ label: 'Release both', recommended: true }, { label: 'Not yet' }],
      }),
      qid,
    );

    const before = headline(waiting);
    expect(headline(first)).toMatchObject({ verdict: 'needs_you', state: 'goahead' });
    expect(headline(second)).toMatchObject({
      verdict: 'needs_you',
      state: 'goahead',
      at_epic: first,
      action: { href: `/items/${first}` },
    });
    expect(before).toMatchObject({
      verdict: 'needs_you',
      verdict_word: 'Needs you',
      state: 'gf215',
      text: "Can't start until you release two finished epics.",
      detail: `${first} and ${second} are built and need your go-ahead for production. One answer covers both.`,
      at_epic: first,
      action: { label: `Answer on ${first}`, href: `/items/${first}`, primary: true },
    });
    const now = d.clock.now().toISOString();
    d.sql
      .prepare('UPDATE questions SET answer = ?, answer_choice = ?, answered_at = ? WHERE id = ?')
      .run(
        'Release both',
        JSON.stringify({ option: 'Release both', recommended: true, note: null }),
        now,
        qid,
      );
    for (const id of [first, second]) {
      d.write(d.agent('codex', { label: `release-${id}` }), (w, s) =>
        s.runs.claim(w, { id, agent_label: `release-${id}` }),
      );
    }
    const after = headline(waiting);
    expect(after).toMatchObject({
      verdict: 'waiting',
      state: 'gf215b',
      text: `Starts after ${first} and ${second} are live.`,
    });
    expect(after?.action).toBeUndefined();
    expect(headline(first)).toMatchObject({ verdict: 'agents_on_it', state: 'golive', detail: '' });
  });

  it('terminates at a canceled epic, across projects, and at a loop', () => {
    const source = epic('The source');
    ticket(source);
    const middle = epic('The middle');
    const canceled = epic('Canceled holder');
    blocks(canceled, middle);
    blocks(middle, source);
    forceStatus(d, canceled, 'canceled');
    expect(headline(source)).toMatchObject({
      verdict: 'stuck',
      state: 'cancelled',
      at_epic: canceled,
    });

    addProject(d, 'OTHER');
    const foreign = epic('Foreign holder', 'OTHER');
    const cross = epic('Cross-project waiter');
    ticket(cross);
    blocks(foreign, cross);
    question(foreign, 'Choose the release?');
    expect(headline(cross)).toMatchObject({ verdict: 'needs_you', at_epic: foreign });
    expect(headline(cross)?.text).toContain(`${foreign} Foreign holder (OTHER) needs you first`);

    const loopA = epic('Loop A');
    const loopB = epic('Loop B');
    ticket(loopA);
    ticket(loopB);
    blocks(loopA, loopB);
    blocks(loopB, loopA);
    expect(headline(loopA)).toMatchObject({ verdict: 'stuck', state: 'loop' });
  });

  it('keeps an answer due on this epic ahead of an answer farther up its chain', () => {
    const blocker = epic('Blocking epic');
    const waiting = epic('Own question first');
    ticket(waiting);
    blocks(blocker, waiting);
    question(blocker, 'Release the blocker?');
    forceStatus(d, waiting, 'planning');
    question(waiting, 'Choose this epic’s plan?');
    expect(headline(waiting)).toMatchObject({ verdict: 'needs_you', state: 'planq' });
    expect(headline(waiting)?.action?.href).toBe(`/items/${waiting}`);
  });

  it('keeps the reason for each blocker and sends one entry for every count', () => {
    const waiting = epic('Waiting on two');
    ticket(waiting);
    const canceled = epic('Canceled holder');
    const moving = epic('Moving holder');
    const later = ticket(moving);
    d.sql.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
      JSON.stringify([
        {
          kind: 'owner_decision',
          target: 'next-choice',
          text: 'Choose the next route.',
          source: 'declared',
        },
      ]),
      later,
    );
    blocks(canceled, waiting);
    blocks(moving, waiting);
    forceStatus(d, canceled, 'canceled');
    forceStatus(d, moving, 'progress');
    const failedRun = d.write(d.agent('codex', { label: 'fixture-worker' }), (w, s) =>
      s.runs.claim(w, { id: later, agent_label: 'fixture-worker' }),
    ).run_id;
    forceStatus(d, later, 'progress');
    d.sql
      .prepare(
        "UPDATE runs SET state = 'failed', error = ?, summary = ?, lease_expires_at = NULL WHERE id = ?",
      )
      .run('Fixture worker stopped', 'Fixture worker stopped', failedRun);
    const detail = d.services.views.itemDetail(d.read(), { id: waiting });
    expect(detail.headline).toMatchObject({ verdict: 'stuck', state: 'cancelled' });
    expect(detail.epic_waits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ epic: canceled, reason: 'Canceled.' }),
        expect.objectContaining({ epic: moving, reason: expect.stringContaining('Being built:') }),
      ]),
    );
    expect((detail.epic_waits ?? []).find((wait) => wait.epic === moving)?.reason).toBe(
      headline(moving)!.text,
    );
    expect(detail.headline?.counts.later).toBe(detail.headline?.entries?.later.length);
    expect(detail.headline?.counts.problems).toBe(detail.headline?.entries?.problems.length);
    expect(detail.headline?.counts.waiting_epics).toBe(
      detail.headline?.entries?.waiting_epics.length,
    );
    const holder = headline(moving);
    expect(holder?.counts.later).toBe(1);
    expect(holder?.entries?.later).toEqual([
      expect.objectContaining({
        target: later,
        text: "Choose the next route. Docket asks you when it's time.",
      }),
    ]);
    expect(holder?.entries?.waiting_epics).toEqual([{ target: waiting, title: 'Waiting on two' }]);
    expect(holder?.counts.problems).toBeGreaterThan(0);
    expect(holder?.entries?.problems).toHaveLength(holder!.counts.problems);
    expect(holder?.entries?.problems[0]).toMatchObject({
      target: later,
      title: 'An agent stopped before finishing.',
      text: 'The agent leading this epic is on it.',
    });
    expect(epicHeadlineSchema.parse(holder)).toEqual(holder);
    const beforeEntries = { ...holder! };
    delete beforeEntries.entries;
    expect(epicHeadlineSchema.parse(beforeEntries)).toEqual(beforeEntries);
  });
});

describe('DKT-490 prototype words and actions', () => {
  it('uses the approved filled or outlined button for every state with an action', () => {
    const outlined = new Set(['nobody', 'quiet', 'stale', 'failed', 'projpause']);
    const withButton = EPIC_HEADLINE_STATES.filter(
      (state) => classifyEpic({ signals: [state], actionHref: '/items/example' }, () => {}).action,
    );
    expect(withButton).toEqual([
      'gf215',
      'idea',
      'planq',
      'approve',
      'gaps',
      'nobody',
      'quiet',
      'review',
      'stale',
      'accepted',
      'goahead',
      'failed',
      'projpause',
      'pick',
    ]);
    for (const state of withButton) {
      expect(
        classifyEpic({ signals: [state], actionHref: '/items/example' }, () => {}).action?.primary,
      ).toBe(!outlined.has(state));
    }
  });

  it('keeps a plain sentence for every problem and each handler', () => {
    expect(Object.keys(PROBLEM_HEADLINE_TITLES).sort()).toEqual([...PROBLEM_KINDS].sort());
    expect(PROBLEM_HEADLINE_TITLES.radar_conflict).toBe('Two branches change the same files.');
    expect(PROBLEM_HEADLINE_TITLES.parked_too_long).toBe('A ticket has waited longer than usual.');
    expect(PROBLEM_HANDLER_WORDS).toEqual({
      coordinator: 'The coordinator is checking it.',
      producer: 'The agent leading this epic is on it.',
      docket: 'Docket is cleaning this up.',
    });
    expect(LATER_OWNER_STEP_DETAIL).toBe("Docket asks you when it's time.");
    for (const sentence of [
      ...Object.values(PROBLEM_HEADLINE_TITLES),
      ...Object.values(PROBLEM_HANDLER_WORDS),
      LATER_OWNER_STEP_DETAIL,
    ]) {
      expect(sentence).not.toMatch(
        /\b(?:sha|commit|merge|queue|run|dispatch|claim|ticket id|file path)\b|[A-Z]{2,}-\d+|[\\/]/i,
      );
      expect(sentence).toMatch(/^[A-Z][^\n]*[.!?]$/);
    }
  });
});
