import { afterEach, expect, it, vi } from 'vitest';
import { listHeadline } from '../../src/domain/epic-headline-read.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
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

function readyChild(parent: string, project: string, title: string): void {
  const id = d!.write(d!.agent('codex', { label: 'fixture-producer' }), (w, s) =>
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
  declareNone(d!, id);
  forceStatus(d!, id, 'ready');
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

function stalledFixture(name: string) {
  d = startDomain();
  const upstream = epic('DOC', `${name} upstream`);
  const waiting = epic('RCP', `${name} waiting`);
  const local = epic('RCP', `${name} local holder`);
  const localWaiting = epic('RCP', `${name} local waiting`);
  for (const id of [upstream, local]) {
    forceStatus(d, id, 'planning');
    const version = d.row<{ version: number }>(
      'SELECT version FROM items WHERE id = ?',
      id,
    ).version;
    d.write(
      {
        kind: 'owner',
        client: null,
        label: null,
        session_id: null,
        run_id: null,
        via: { via: 'browser' },
      },
      (w, s) => s.epicPlanning.request(w, { id, expected_version: version }),
    );
  }
  forceStatus(d, upstream, 'progress');
  forceStatus(d, local, 'progress');
  d.sql
    .prepare('UPDATE items SET producer = ? WHERE id IN (?, ?)')
    .run('fixture-producer', upstream, local);
  readyChild(upstream, 'DOC', `${name} upstream task`);
  readyChild(local, 'RCP', `${name} local task`);
  blocks(upstream, waiting);
  blocks(local, localWaiting);
  return { upstream, waiting, local };
}

it.each([
  ['all projects before Needs you', false, 'Harbor sequence'],
  ['Needs you before all projects', true, 'Garden sequence'],
] as const)(
  'keeps every stalled epic after a scoped and all-project Work read, %s',
  (_, needsFirst, name) => {
    const { upstream, waiting, local } = stalledFixture(name);
    const scoped = work('RCP');
    const before = needsFirst ? d!.services.views.needsYou(d!.read(), { scope: 'all' }) : null;
    const global = work('all');
    const needs = before ?? d!.services.views.needsYou(d!.read(), { scope: 'all' });
    const stalledIds = new Set(
      needs.handled_by_others
        ?.filter((problem) => problem.kind === 'stalled_chain')
        .map((problem) => problem.item_id),
    );
    expect(stalledIds).toContain(upstream);
    expect(stalledIds).toContain(local);
    expect(scoped.epics.find((row) => row.id === waiting)?.headline).toEqual(
      listHeadline(d!.services.views.itemDetail(d!.read(), { id: waiting }).headline!),
    );
    expect(global.epics.find((row) => row.id === upstream)?.headline).toEqual(
      listHeadline(d!.services.views.itemDetail(d!.read(), { id: upstream }).headline!),
    );
  },
);

it.each(['River sequence', 'Forest sequence'])(
  'refreshes a cross-project sentence after an upstream note and claim, %s',
  (name) => {
    const { upstream, waiting } = stalledFixture(name);
    const questionId = `q_${upstream}`;
    const sentence = () => work('RCP').epics.find((row) => row.id === waiting)?.headline?.text;
    const initial = sentence();
    expect(initial).toBeTruthy();
    const now = d!.clock.now().toISOString();
    d!.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run(questionId, upstream, 'Choose the route', 'fixture-producer', now, now);
    d!.write(SYSTEM_ACTOR, (w) =>
      w.event({
        type: 'note.added',
        item_id: upstream,
        project_key: 'DOC',
        summary: 'Upstream note',
      }),
    );
    const afterNote = sentence();
    expect(afterNote).toBeTruthy();
    expect(afterNote).not.toBe(initial);
    d!.sql.prepare('UPDATE questions SET withdrawn_at = ? WHERE id = ?').run(now, questionId);
    d!.write(d!.agent('codex', { label: 'fixture-producer' }), (w, s) =>
      s.runs.claim(w, { id: upstream, agent_label: '' }),
    );
    const afterClaim = sentence();
    expect(afterClaim).toBeTruthy();
    expect(afterClaim).not.toBe(afterNote);
    expect(work('RCP').epics.find((row) => row.id === waiting)?.headline).toEqual(
      listHeadline(d!.services.views.itemDetail(d!.read(), { id: waiting }).headline!),
    );
  },
);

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

/**
 * DKT-662: with several questions on, a Work read makes four more statements, each once:
 * the open discussions for problems (DKT-608), and the question entries of the epic
 * headlines with their review talks and item tops (DKT-659, DKT-657). Off stays at 65.
 */
it.each([
  ['off', 65],
  ['on', 69],
] as const)(
  'keeps Work query count independent of the number of epics (switch %s)',
  async (several, ceiling) => {
    const counts: number[] = [];
    for (const size of [2, 12]) {
      d = startDomain({ seed: false, env: { DOCKET_SEVERAL_QUESTIONS: several } });
      addProject(d, 'AL');
      for (let n = 0; n < size; n++) epic('AL', `Measured epic ${size}-${n}`);
      const read = () => {
        let executed = 0;
        const probe = d!.sql.prepare('SELECT 1');
        const prototype = Object.getPrototypeOf(probe) as typeof probe;
        const spies = (['all', 'get', 'iterate', 'run'] as const).map((method) => {
          const original = prototype[method];
          return vi.spyOn(prototype, method).mockImplementation(function (
            this: typeof probe,
            ...args: unknown[]
          ) {
            executed++;
            return Reflect.apply(original, this, args);
          } as never);
        });
        try {
          return { response: work('all'), executed };
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
      };
      work('all'); // Compare steady reads after each fixture set.
      const { response, executed } = read();
      counts.push(executed);
      expect(response.epics).toHaveLength(size);
      expect(response.epics.every((row) => !!row.headline)).toBe(true);
      const now = d.clock.now().toISOString();
      const insert = d.sql.prepare(
        `INSERT INTO items (id, project_key, type, title, description_md, outcome_md,
        status, priority, imported, version, created_at, updated_at)
       VALUES (?, 'AL', 'Epic', ?, '', '', ?, 2, 0, 1, ?, ?)`,
      );
      d.sql.transaction(() => {
        for (const status of ['done', 'inbox', 'planning'])
          for (let n = 0; n < 50; n++)
            insert.run(
              `AL-${size * 10000 + ['done', 'inbox', 'planning'].indexOf(status) * 100 + n}`,
              `Additional ${status} epic ${n}`,
              status,
              now,
              now,
            );
      })();
      work('all');
      const expanded = read();
      expect(expanded.executed).toBe(executed);
      const activeCosts: number[] = [];
      let prior = expanded.executed;
      for (const [index, status] of ['progress', 'review', 'ready'].entries()) {
        const id = `AL-${size * 10000 + 500 + index}`;
        insert.run(id, `Live ${status} epic ${size}`, status, now, now);
        if (status === 'ready')
          d.sql
            .prepare(
              `INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at,
              last_signal_kind, lease_expires_at, created_at, updated_at)
             VALUES (?, ?, 'test', 1, 'open', ?, 'report', ?, ?, ?)`,
            )
            .run(
              `run_${id}`,
              id,
              now,
              new Date(Date.parse(now) + 60 * 60_000).toISOString(),
              now,
              now,
            );
        work('all');
        const next = read().executed;
        activeCosts.push(next - prior);
        prior = next;
      }
      // Only these live states ask the workflow engine for more facts. The
      // three increments are fixed for either size of the epic page.
      expect(activeCosts).toEqual([50, 40, 47]);
      await d.cleanup();
      d = undefined;
    }
    console.log(`Work executed statements for 2/12 epics (switch ${several}): ${counts.join('/')}`);
    expect(counts[1]).toBe(counts[0]);
    expect(counts[1]).toBeLessThanOrEqual(ceiling);
  },
);
