import { afterEach, expect, it, vi } from 'vitest';
import { listHeadline } from '../../src/domain/epic-headline-read.js';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain | undefined;
afterEach(async () => d?.cleanup());

function epic(project: string, title: string): string {
  const id = d!.write(d!.agent('codex', { label: 'fixture-producer' }), (w, s) =>
    s.items.create(w, {
      project,
      type: 'Epic',
      title,
      priority: 2,
      status: 'planning',
      acceptance: ['The fixture is complete'],
    }),
  ).id;
  declareNone(d!, id);
  forceStatus(d!, id, 'ready');
  return id;
}

function canceledChild(parent: string, project: string, title: string): void {
  const id = d!.write(d!.agent('codex', { label: 'fixture-builder' }), (w, s) =>
    s.items.create(w, {
      project,
      type: 'Task',
      title,
      priority: 2,
      status: 'planning',
      epic: parent,
      acceptance: ['The fixture is complete'],
    }),
  ).id;
  forceStatus(d!, id, 'canceled');
}

function blocks(from: string, to: string): void {
  const now = d!.clock.now().toISOString();
  d!.sql
    .prepare(
      "INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at) VALUES (?, ?, ?, 'blocks', 'fixture', ?, ?)",
    )
    .run(`lnk_${from}_${to}`, from, to, now, now);
}

function work(project: string) {
  return d!.services.views.work(d!.read(), {
    scope: project,
    layout: 'board',
    level: 'epics',
    filter_target: 'epics',
    quick: 'active',
  });
}

it.each([
  ['first', 'Decide the archive plan'],
  ['second', 'Choose the launch order'],
])(
  'carries the page sentence through a cross-project owner question, %s records',
  (_, question) => {
    d = startDomain({ seed: false });
    addProject(d, 'AL');
    addProject(d, 'BR');
    const holder = epic('BR', `Holder for ${question}`);
    const middle = epic('AL', `Middle for ${question}`);
    const waiting = epic('AL', `Waiting for ${question}`);
    canceledChild(middle, 'AL', `Canceled task for ${question}`);
    blocks(holder, middle);
    blocks(middle, waiting);
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run(`q_${holder}`, holder, question, 'fixture-producer', now, now);

    const page = d.services.views.itemDetail(d.read(), { id: waiting }).headline!;
    expect(page).toMatchObject({ verdict: 'needs_you', at_epic: holder });
    const row = work('AL').epics.find((candidate) => candidate.id === waiting);
    expect(row?.headline).toEqual(listHeadline(page));
    expect(row?.headline).toMatchObject({ verdict: 'waiting', verdict_word: 'Waiting' });
    expect(row?.headline).not.toHaveProperty('counts');
    expect(row?.headline).not.toHaveProperty('owner_rows');
    expect(row?.headline).not.toHaveProperty('entries');
    expect(work('all').epics.find((candidate) => candidate.id === holder)?.headline?.verdict).toBe(
      'needs_you',
    );
  },
);

it.each([
  ['first', 'Retired dependency'],
  ['second', 'Canceled foundation'],
])('keeps a problem farther up the chain and a canceled child truthful, %s records', (_, title) => {
  d = startDomain({ seed: false });
  addProject(d, 'AL');
  addProject(d, 'BR');
  const holder = epic('BR', title);
  const middle = epic('AL', `Middle for ${title}`);
  const waiting = epic('AL', `Waiting for ${title}`);
  canceledChild(waiting, 'AL', `Canceled task for ${title}`);
  blocks(holder, middle);
  blocks(middle, waiting);
  forceStatus(d, holder, 'canceled');

  const page = d.services.views.itemDetail(d.read(), { id: waiting }).headline!;
  expect(page).toMatchObject({ verdict: 'stuck', state: 'cancelled', at_epic: holder });
  const row = work('AL').epics.find((candidate) => candidate.id === waiting);
  expect(row?.headline).toEqual(listHeadline(page));
});

it('keeps Work query count independent of the number of epics', async () => {
  const counts: number[] = [];
  for (const size of [2, 12]) {
    d = startDomain({ seed: false });
    addProject(d, 'AL');
    for (let n = 0; n < size; n++) epic('AL', `Measured epic ${size}-${n}`);
    const spy = vi.spyOn(d.sql, 'prepare');
    const response = work('all');
    counts.push(spy.mock.calls.length);
    spy.mockRestore();
    expect(response.epics).toHaveLength(size);
    expect(response.epics.every((row) => !!row.headline)).toBe(true);
    await d.cleanup();
    d = undefined;
  }
  console.log(`Work prepared queries for 2/12 epics: ${counts.join('/')}`);
  expect(counts[1]).toBe(counts[0]);
  expect(counts[1]).toBeLessThanOrEqual(119);
});
