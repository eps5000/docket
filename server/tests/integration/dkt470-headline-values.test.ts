import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

  it('uses the last-check state when only finished tickets have lingering runs', () => {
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
    expect(result.state).toBe('lastcheck');
    expect(result.text).toBe('Built, but nobody is doing the last production check.');
    expect(result.detail).toBe('');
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
