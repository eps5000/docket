import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { EPIC_HEADLINE_WORDS } from '../../src/domain/headline-words.js';
import { readRoadmap } from '../../src/domain/roadmap-read.js';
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

function candidate(project: string, title: string): string {
  return d.write(d.agent('codex', { label: 'fixture-idea' }), (w, s) =>
    s.items.create(w, {
      project,
      type: 'Epic',
      title,
      priority: 2,
      status: 'inbox',
      acceptance: ['The fixture is complete'],
    }),
  ).id;
}

function blocks(from: string, to: string): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      "INSERT INTO links (id, from_id, to_id, type, created_by, created_at, updated_at) VALUES (?, ?, ?, 'blocks', 'fixture', ?, ?)",
    )
    .run(`lnk_${from}_${to}`, from, to, now, now);
}

function question(id: string, text = 'Choose the release?'): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      'INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`q_${id}`, id, text, 'fixture-producer', now, now);
}

function releaseStep(id: string): void {
  d.sql.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
    JSON.stringify([
      {
        kind: 'release_review',
        target: 'production',
        text: 'Release to production.',
        source: 'declared',
      },
    ]),
    id,
  );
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
      const listVerdict =
        own.verdict === 'needs_you' && own.at_epic ? EPIC_HEADLINE_WORDS.waits : own;
      expect(row.headline).toEqual({
        verdict: listVerdict.verdict,
        verdict_word: listVerdict.verdict_word,
        text: own.text,
        at_epic: own.at_epic,
      });
      expect(row.headline).not.toHaveProperty('counts');
      expect(row.headline).not.toHaveProperty('entries');
      expect(row.headline).not.toHaveProperty('owner_rows');
    }
  }
  expect(headline(holder)?.verdict).toBe('needs_you');
  expect(headline(middle)?.verdict).toBe('needs_you');
  expect(headline(waiting)?.verdict).toBe('needs_you');
  expect(headline(waiting)?.at_epic).toBe(holder);
  expect(page('GF').ranked.rows.every((row) => row.headline?.verdict === 'waiting')).toBe(true);
});

it('lists a shared release question as Waiting while the epic page keeps Needs you', () => {
  const first = epic('GF', 'First finished epic');
  const second = epic('GF', 'Second finished epic');
  const waiting = epic('GF', 'Waiting on both');
  releaseStep(first);
  releaseStep(second);
  blocks(first, waiting);
  blocks(second, waiting);
  question(first, `Release ${first} and ${second} to production?`);

  const own = headline(waiting)!;
  const row = page('GF').ranked.rows.find((candidate) => candidate.id === waiting)!;
  expect(own.verdict).toBe('needs_you');
  expect(row.headline).toMatchObject({
    verdict: EPIC_HEADLINE_WORDS.waits.verdict,
    verdict_word: EPIC_HEADLINE_WORDS.waits.verdict_word,
    text: own.text,
    at_epic: own.at_epic,
  });
  expect(
    page('GF').ranked.rows.find((candidate) => candidate.id === first)?.headline?.verdict,
  ).toBe('needs_you');
});

it.each([
  ['Harbor', 'idea'],
  ['Juniper', 'idea'],
  ['Kestrel', 'owner'],
  ['Linden', 'owner'],
  ['Maple', 'waits'],
  ['Nectar', 'waits'],
  ['Oak', 'canceled'],
  ['Pine', 'canceled'],
] as const)('%s candidate carries the %s page headline on both Roadmap pages', (name, kind) => {
  const holder = kind === 'waits' || kind === 'canceled' ? epic('OTHER', `${name} holder`) : null;
  const id = candidate('GF', `${name} idea`);
  if (kind === 'owner') question(id);
  if (holder) {
    blocks(holder, id);
    if (kind === 'waits') question(holder);
    else forceStatus(d, holder, 'canceled');
  }
  const own = headline(id)!;
  const listVerdict = own.verdict === 'needs_you' && own.at_epic ? EPIC_HEADLINE_WORDS.waits : own;
  const expected = {
    verdict: listVerdict.verdict,
    verdict_word: listVerdict.verdict_word,
    text: own.text,
    ...(own.at_epic ? { at_epic: own.at_epic } : {}),
  };
  for (const project of ['all', 'GF']) {
    const read = d.services.views.roadmap(d.read(), {
      project,
      limit: 1,
      candidate_limit: 1,
    });
    expect(read.candidates).toMatchObject({ total: 1, rows: [{ id, headline: expected }] });
    if (holder) expect(read.ranked.rows).toHaveLength(project === 'all' ? 1 : 0);
  }
  for (const layout of ['board', 'list'] as const) {
    const work = d.services.views.work(d.read(), {
      scope: 'GF',
      layout,
      level: 'epics',
      filter_target: 'epics',
      quick: 'active',
    });
    expect(work.epics.find((row) => row.id === id)?.headline).toEqual(expected);
  }
  if (kind === 'waits') expect(expected.verdict).toBe('waiting');
  if (kind === 'canceled') expect(expected.text).toContain('which was canceled');
});

it('uses a fixed number of headline statements for one or 100 candidates beside a ranked row', () => {
  epic('GF', 'Ranked Harbor');
  for (let n = 0; n < 100; n++) candidate('GF', `Idea ${n}`);
  const statements = (candidate_limit: number) => {
    const context = d.read();
    let count = 0;
    const sqlite = new Proxy(context.db.sqlite, {
      get(target, prop) {
        if (prop === 'prepare')
          return (sql: string) => {
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get(prepared, operation) {
                const value = Reflect.get(prepared, operation);
                if (typeof value !== 'function') return value;
                return (...args: unknown[]) => {
                  if (operation === 'get' || operation === 'all' || operation === 'run') count++;
                  return (value as (...args: unknown[]) => unknown).apply(prepared, args);
                };
              },
            });
          };
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const read = d.services.views.roadmap(
      { ...context, db: { ...context.db, sqlite } },
      { project: 'GF', limit: 1, candidate_limit },
    );
    expect(read.ranked.rows).toHaveLength(1);
    expect(read.candidates.rows).toHaveLength(candidate_limit);
    expect(read.candidates.rows.every((row) => !!row.headline)).toBe(true);
    return count;
  };
  const one = statements(1);
  const hundred = statements(100);
  expect(hundred).toBe(one);
});

it('keeps the agent Roadmap read byte for byte unchanged while owner candidates gain headlines', () => {
  epic('OTHER', 'Ranked Harbor');
  candidate('GF', 'Unranked Cedar');
  const agent = readRoadmap(d.read(), { project: 'all', limit: 1, candidate_limit: 1 });
  expect(agent.candidates.rows).toHaveLength(1);
  expect(agent.candidates.rows[0]).not.toHaveProperty('headline');
  expect(agent.ranked.rows[0]).not.toHaveProperty('headline');
  expect(createHash('sha256').update(JSON.stringify(agent)).digest('hex')).toBe(
    '80a964441cad871318be7758861962043a89621a5c5c711c0fd800e35cf7e454',
  );
});
