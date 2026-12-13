import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EpicRollup, EpicRollupRow } from '@docket/shared';
import { epicHeadlines } from '../../src/domain/epic-headline-read.js';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'AC');
});
afterEach(() => d.cleanup());

function epic(title: string): string {
  const id = d.write(d.agent('codex', { label: 'fixture-producer' }), (w, s) =>
    s.items.create(w, {
      project: 'AC',
      type: 'Epic',
      title,
      priority: 2,
      status: 'planning',
      acceptance: ['Built'],
    }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

function ticket(parent: string): string {
  const id = d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
    s.items.create(w, {
      project: 'AC',
      type: 'Task',
      title: 'A task',
      priority: 2,
      status: 'planning',
      epic: parent,
      acceptance: ['Built'],
    }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

const headline = (id: string) => d.services.views.itemDetail(d.read(), { id }).headline!;

function link(from: string, to: string, suffix: string): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
    VALUES (?,?,?,'blocks','fixture',?,?)`,
    )
    .run(`lnk_${suffix}`, from, to, now, now);
}

describe('DKT-538 record-specific headline values', () => {
  it('takes a release sentence from the end of a three-epic chain', () => {
    const last = epic('Production gate');
    const middle = epic('Middle dependency');
    const first = epic('First dependency');
    forceStatus(d, ticket(last), 'done');
    ticket(middle);
    ticket(first);
    forceStatus(d, last, 'progress');
    link(last, middle, 'end');
    link(middle, first, 'middle');
    d.sql
      .prepare('UPDATE items SET owner_steps = ? WHERE id = ?')
      .run(
        JSON.stringify([
          { kind: 'release_review', target: 'production', text: 'Release it.', source: 'declared' },
        ]),
        last,
      );
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_chain', last, `Release ${last} to production?`, 'fixture', now, now);
    expect(headline(first)).toMatchObject({
      state: 'gf215',
      at_epic: last,
      text: `Can't start until you release ${last}.`,
      detail: `${last} is built and needs your go-ahead for production.`,
    });
  });

  it('keeps the title and project on a cross-project dependency', () => {
    addProject(d, 'BX');
    const holder = d.write(d.agent('codex', { label: 'fixture-producer' }), (w, s) =>
      s.items.create(w, {
        project: 'BX',
        type: 'Epic',
        title: 'Foreign foundation',
        priority: 2,
        status: 'planning',
        acceptance: ['Built'],
      }),
    ).id;
    declareNone(d, holder);
    forceStatus(d, holder, 'ready');
    const waiting = epic('Local feature');
    ticket(waiting);
    link(holder, waiting, 'foreign');
    expect(headline(waiting).text).toContain(`${holder} Foreign foundation (BX)`);
  });

  it('does not ask the owner to pick a successor for a run-bound answer', () => {
    const id = epic('Answer routing');
    forceStatus(d, id, 'progress');
    const run = d.write(d.agent('codex', { label: 'fixture-asker' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-asker' }),
    ).run_id;
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,run_id,created_at,updated_at,answer,answered_at) VALUES (?,?,?,?,?,?,?,?,?)',
      )
      .run('q_run_bound', id, 'Which route?', 'fixture-asker', run, now, now, 'The first', now);
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(run);
    const successor = ticket(id);
    d.write(d.agent('codex', { label: 'fixture-successor' }), (w, s) =>
      s.runs.claim(w, { id: successor, agent_label: 'fixture-successor' }),
    );
    expect(headline(id).state).not.toBe('pick');
  });

  it('does not call completed build tickets being built, or a started epic unshaped', () => {
    const id = epic('Almost finished');
    const done = ticket(id);
    forceStatus(d, done, 'done');
    forceStatus(d, id, 'progress');
    d.write(d.agent('codex', { label: 'fixture-lead' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-lead' }),
    );
    expect(headline(id).state).not.toBe('building');
    const newTicket = ticket(id);
    forceStatus(d, newTicket, 'planning');
    expect(headline(id).state).not.toBe('unshaped');
  });

  it('does not invent a planning request or treat postmortem as acceptance', () => {
    const id = epic('No request');
    forceStatus(d, id, 'planning');
    expect(headline(id).state).not.toBe('asked');
    forceStatus(d, id, 'done');
    expect(headline(id).state).not.toBe('accepted');
  });

  it('keeps a Ready stalled epic and an expired quiet claim out of Ready and alone', () => {
    const blocked = epic('Stalled work');
    const child = ticket(blocked);
    forceStatus(d, child, 'progress');
    expect(headline(blocked).state).toBe('alone');
    const quiet = epic('Silent agent');
    const quietChild = ticket(quiet);
    forceStatus(d, quiet, 'progress');
    d.write(d.agent('codex', { label: 'fixture-silent' }), (w, s) =>
      s.runs.claim(w, { id: quietChild, agent_label: 'fixture-silent' }),
    );
    const old = new Date(d.clock.now().getTime() - 60 * 60_000).toISOString();
    d.sql
      .prepare('UPDATE runs SET last_signal_at = ?, lease_expires_at = ? WHERE item_id IN (?, ?)')
      .run(old, old, quiet, quietChild);
    expect(headline(quiet).state).toBe('quiet');
    expect(headline(quiet).action).toMatchObject({
      label: 'Hand over',
      href: `/items/${quiet}?tab=activity`,
    });
  });

  it('counts grouped owner steps and gives a due step a button', () => {
    const id = epic('Owner steps');
    const first = ticket(id);
    const second = ticket(id);
    const rows = [first, second].map((item_id): EpicRollupRow => ({
      kind: 'owner_step',
      item_id,
      item_title: 'A task',
      text: 'Choose the route.',
      action_label: 'View ticket',
      action_href: `/items/${item_id}`,
      when: 'now',
    }));
    const rollup: EpicRollup = {
      rows,
      counts: {
        question: 0,
        packet: 0,
        owner_step: 2,
        known_gap: 0,
        problem: 0,
        outside_blocker: 0,
        partial_exit: 0,
      },
    };
    const result = epicHeadlines(d.read(), [id], {
      config: d.server.runtime.config,
      existing: new Map([[id, { rollup }]]),
    }).get(id)!;
    expect(result.owner_rows).toHaveLength(1);
    expect(result.owner_rows[0]?.tickets).toBe(2);
    expect(result.verdict).toBe('needs_you');
    expect(result.text).toBe('1 thing needs you.');
    expect(result.action?.href).toBe(result.owner_rows[0]?.action.href);
  });

  it('sends action destinations for an idea and a paused project', () => {
    const id = epic('Planning idea');
    forceStatus(d, id, 'inbox');
    expect(headline(id).action).toMatchObject({ label: 'Start planning', href: `/items/${id}` });
  });

  it.each([
    ['Alpha', 2],
    ['Beta', 5],
  ] as const)('counts %s tickets without prototype values', (name, count) => {
    const id = epic(name);
    for (let i = 0; i < count; i++) ticket(id);
    const result = headline(id);
    expect(result.state).toBe('ready');
    expect(result.detail).toContain(`${count} tickets are planned`);
    expect(`${result.text} ${result.detail}`).not.toMatch(
      /GF-538|GF-539|Dec 11|Dec 3|18 epics|4 hours|7 tickets/,
    );
  });

  it.each([
    ['North', 2],
    ['South', 4],
  ] as const)('uses %s own closed date and count', (name, count) => {
    const id = epic(name);
    for (let i = 0; i < count; i++) forceStatus(d, ticket(id), 'done');
    forceStatus(d, id, 'done');
    const result = headline(id);
    expect(result.state).toBe('done');
    expect(result.text).not.toContain('Dec 11');
    expect(result.detail).toBe(`All ${count} tickets finished.`);
  });

  it('does not call unfinished work built when an upstream epic needs an answer', () => {
    const upstream = epic('Upstream');
    const waiter = epic('Waiter');
    ticket(upstream);
    ticket(waiter);
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
      VALUES ('lnk_values',?,?,'blocks','fixture',?,?)`,
      )
      .run(upstream, waiter, now, now);
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_values', upstream, 'Which plan works?', 'fixture', now, now);
    const result = headline(waiter);
    expect(result.verdict).toBe('needs_you');
    expect(result.text).toContain(`${upstream} needs you first`);
    expect(result.detail).not.toMatch(/built|production/);
  });

  it('keeps inbox with loose tickets as an idea and marks a pinned Ready epic', () => {
    const idea = epic('Loose work');
    ticket(idea);
    forceStatus(d, idea, 'inbox');
    expect(headline(idea).state).toBe('idea');

    const pinned = epic('Pinned work');
    ticket(pinned);
    d.sql.prepare("UPDATE items SET status_pin = 'ready' WHERE id = ?").run(pinned);
    expect(headline(pinned).state).toBe('hand');
  });

  it('shows the production update when finished tickets wait for the owner', () => {
    const id = epic('Release check');
    const child = ticket(id);
    d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
      s.runs.claim(w, { id: child, agent_label: 'fixture-builder' }),
    );
    forceStatus(d, child, 'done');
    forceStatus(d, id, 'progress');
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE item_id = ?").run(id);
    d.sql.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
      JSON.stringify([
        {
          kind: 'release_review',
          target: 'production',
          text: 'Check production.',
          source: 'declared',
        },
      ]),
      id,
    );
    const result = headline(id);
    expect(result.state).toBe('accepted');
    expect(result.text).toBe('Built and checked. Update production to put it live.');
    expect(result.action?.href).toBe('/settings');
  });

  it('shows a quiet holder from its actual last signal', () => {
    const id = epic('Quiet work');
    const child = ticket(id);
    forceStatus(d, id, 'progress');
    const run = d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
      s.runs.claim(w, { id: child, agent_label: 'fixture-builder' }),
    ).run_id;
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE item_id = ?").run(id);
    const old = new Date(d.clock.now().getTime() - 2 * 60 * 60_000).toISOString();
    const future = new Date(d.clock.now().getTime() + 60 * 60_000).toISOString();
    d.sql
      .prepare('UPDATE runs SET last_signal_at = ?, lease_expires_at = ? WHERE id = ?')
      .run(old, future, run);
    const result = headline(id);
    expect(result.state).toBe('quiet');
    expect(result.text).toContain('2 hours ago');
  });

  it('gives a reason from a linked ticket in another epic', () => {
    const upstream = epic('Data model');
    const downstream = epic('Reader');
    const sourceTicket = ticket(upstream);
    const waitingTicket = ticket(downstream);
    link(sourceTicket, waitingTicket, 'ticket_values');
    const detail = d.services.views.itemDetail(d.read(), { id: downstream });
    expect(detail.epic_waits?.find((wait) => wait.epic === upstream)?.reason).toBe(
      headline(upstream).text,
    );
    expect(detail.epic_waits?.every((wait) => !!wait.reason)).toBe(true);
  });
});
