import { afterEach, beforeEach, expect, it } from 'vitest';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'GF');
  addProject(d, 'OTHER');
});
afterEach(() => d.cleanup());

function epic(project: string, title: string): string {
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

function blocks(from: string, to: string): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      "INSERT INTO links (id, from_id, to_id, type, created_by, created_at, updated_at) VALUES (?, ?, ?, 'blocks', 'fixture', ?, ?)",
    )
    .run(`lnk_${from}_${to}`, from, to, now, now);
}

function question(id: string): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      'INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`q_${id}`, id, 'Choose the release?', 'fixture-producer', now, now);
}

const page = (project: string) =>
  d.services.views.roadmap(d.read(), { project, limit: 20, candidate_limit: 20 });
const headline = (id: string) => d.services.views.itemDetail(d.read(), { id }).headline;

it('gives each ranked Roadmap epic its page headline through a cross-project chain', () => {
  const holder = epic('OTHER', 'Holder');
  const middle = epic('GF', 'Middle');
  const waiting = epic('GF', 'Waiting');
  blocks(holder, middle);
  blocks(middle, waiting);
  question(holder);

  for (const scope of ['all', 'GF']) {
    const rows = page(scope).ranked.rows;
    expect(rows).toHaveLength(scope === 'all' ? 3 : 2);
    for (const row of rows) {
      const own = headline(row.id)!;
      expect(row.headline).toEqual({
        verdict: own.verdict,
        verdict_word: own.verdict_word,
        text: own.text,
        at_epic: own.at_epic,
      });
      expect(row.headline).not.toHaveProperty('counts');
      expect(row.headline).not.toHaveProperty('entries');
      expect(row.headline).not.toHaveProperty('owner_rows');
    }
  }
  expect(headline(holder)?.verdict).toBe('needs_you');
  expect(headline(middle)?.verdict).toBe('waiting');
  expect(headline(waiting)?.verdict).toBe('waiting');
  expect(headline(waiting)?.at_epic).toBe(holder);
});
