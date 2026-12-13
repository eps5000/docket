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
    s.items.create(w, { project: 'AC', type: 'Epic', title, priority: 2, status: 'planning', acceptance: ['Built'] }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

function ticket(parent: string): string {
  const id = d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
    s.items.create(w, { project: 'AC', type: 'Task', title: 'A task', priority: 2, status: 'planning', epic: parent, acceptance: ['Built'] }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

const headline = (id: string) => d.services.views.itemDetail(d.read(), { id }).headline!;

describe('DKT-538 record-specific headline values', () => {
  it.each([['Alpha', 2], ['Beta', 5]] as const)('counts %s tickets without prototype values', (name, count) => {
    const id = epic(name);
    for (let i = 0; i < count; i++) ticket(id);
    const result = headline(id);
    expect(result.state).toBe('ready');
    expect(result.detail).toContain(`${count} tickets are planned`);
    expect(`${result.text} ${result.detail}`).not.toMatch(/GF-538|GF-539|Dec 11|Dec 3|18 epics|4 hours|7 tickets/);
  });

  it.each([['North', 2], ['South', 4]] as const)('uses %s own closed date and count', (name, count) => {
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
    d.sql.prepare(`INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
      VALUES ('lnk_values',?,?,'blocks','fixture',?,?)`).run(upstream, waiter, now, now);
    d.sql.prepare('INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('q_values', upstream, 'Which plan works?', 'fixture', now, now);
    const result = headline(waiter);
    expect(result.verdict).toBe('needs_you');
    expect(result.text).toContain(`${upstream} needs you first`);
    expect(result.detail).not.toMatch(/built|production/);
  });
});
