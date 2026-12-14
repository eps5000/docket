import { afterEach, expect, it, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import { epicHeadlines } from '../../src/domain/epic-headline-read.js';
import { readRoadmap } from '../../src/domain/roadmap-read.js';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain | undefined;
afterEach(() => d?.cleanup());

it('reads a set of epics with a query count independent of the epic count', () => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
  const actor = d.agent('codex', { label: 'fixture-producer' });
  const ids: string[] = [];
  for (let n = 0; n < 12; n++) {
    const id = d.write(actor, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Epic',
        title: `Epic ${n}`,
        priority: 2,
        status: 'planning',
        acceptance: ['The fixture is complete'],
      }),
    ).id;
    declareNone(d, id);
    forceStatus(d, id, 'ready');
    for (let ticket = 0; ticket < 2; ticket++) {
      const child = d.write(actor, (w, s) =>
        s.items.create(w, {
          project: 'TST',
          type: 'Task',
          title: `Ticket ${n}-${ticket}`,
          priority: 2,
          status: 'planning',
          epic: id,
          acceptance: ['The fixture is complete'],
        }),
      ).id;
      declareNone(d, child);
      forceStatus(d, child, 'ready');
    }
    ids.push(id);
  }
  const now = d.clock.now().toISOString();
  for (let n = 0; n < ids.length - 1; n++) {
    d.sql
      .prepare(
        `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
       VALUES (?,?,?,'blocks','fixture',?,?)`,
      )
      .run(`lnk_chain_${n}`, ids[n], ids[n + 1], now, now);
  }
  const options = {
    config: d.server.runtime.config,
    problemsForMissing: () => [],
  };
  const read = (requested: string[]) => {
    const spy = vi.spyOn(d!.sql, 'prepare');
    try {
      const headlines = epicHeadlines(d!.read(), requested, options);
      return { headlines, queries: spy.mock.calls.length };
    } finally {
      spy.mockRestore();
    }
  };
  read(ids.slice(-2)); // Both reads traverse the same upstream chain.
  const small = read(ids.slice(-2));
  const large = read(ids);
  expect(small.headlines.size).toBe(2);
  expect(large.headlines.size).toBe(12);
  expect(large.queries).toBe(small.queries);
  // DKT-538 adds four batched fact reads to the 29-query baseline; none scale with epic count.
  expect(large.queries).toBeLessThanOrEqual(33);

  const roadmap = (limit: number) => {
    const spy = vi.spyOn(d!.sql, 'prepare');
    try {
      const response = d!.services.views.roadmap(d!.read(), {
        project: 'TST',
        limit,
        candidate_limit: 1,
      });
      return { response, queries: spy.mock.calls.length };
    } finally {
      spy.mockRestore();
    }
  };
  const smallRoadmap = roadmap(2);
  const largeRoadmap = roadmap(12);
  expect(smallRoadmap.response.ranked.rows).toHaveLength(2);
  expect(largeRoadmap.response.ranked.rows).toHaveLength(12);
  // A short page can reach an upstream epic whose workflow state is not on
  // that page. The longer page already has its state; its query count must
  // still not grow with the number of epics.
  expect(largeRoadmap.queries).toBeLessThanOrEqual(smallRoadmap.queries);
  expect(largeRoadmap.response.ranked.rows.every((row) => !!row.headline)).toBe(true);

  const selectorSpy = vi.spyOn(d.sql, 'prepare');
  try {
    readRoadmap(
      d.read(),
      { project: 'TST', limit: 1, candidate_limit: 1 },
      d.server.runtime.config,
    );
    expect(
      selectorSpy.mock.calls.filter(([sql]) =>
        String(sql).includes('COALESCE(i.epic_id, i.id) AS epic_id, q.text'),
      ),
    ).toHaveLength(0);
  } finally {
    selectorSpy.mockRestore();
  }
});

it('keeps the Roadmap below one second at 5,000 items and 100,000 events, including a first read after a write', () => {
  d = startDomain({ seed: false });
  const now = d.clock.now().toISOString();
  const keys = Array.from({ length: 20 }, (_, n) => `PX${String.fromCharCode(65 + n)}`);
  keys.forEach((key) => addProject(d!, key));
  const item = d.sql.prepare(
    `INSERT INTO items (id, project_key, type, title, description_md, outcome_md, status,
       priority, imported, version, epic_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', ?, 2, 0, 1, ?, ?, ?)`,
  );
  const rank = d.sql.prepare(
    'INSERT INTO roadmap_entries (epic_id, rank, promoted_inbox, committed_at, updated_at) VALUES (?, ?, 0, ?, ?)',
  );
  const epics: string[] = [];
  d.sql.exec('BEGIN');
  let seq = 0;
  for (const key of keys) {
    for (let n = 0; n < 15; n++) {
      const id = `${key}-${++seq}`;
      const status = n < 12 ? 'ready' : n === 12 ? 'inbox' : 'done';
      item.run(id, key, 'Epic', `Epic ${id}`, status, null, now, now);
      if (n < 12) {
        epics.push(id);
        rank.run(id, epics.length, now, now);
      }
    }
  }
  for (let n = 0; n < 4_700; n++) {
    const epic = epics[n % epics.length]!;
    const key = epic.split('-')[0]!;
    const id = `${key}-${++seq}`;
    item.run(
      id,
      key,
      'Implementation',
      `Ticket ${id}`,
      n % 3 === 0 ? 'done' : 'ready',
      epic,
      now,
      now,
    );
  }
  const events = d.sql.prepare(
    `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, mutation_id)
     VALUES (?, 'agent', ?, ?, 'item.updated', 'padding', ?)`,
  );
  for (let n = 0; n < 100_000; n++) {
    const epic = epics[n % epics.length]!;
    events.run(now, epic.split('-')[0], epic, `mut_${n}`);
  }
  d.sql.exec('COMMIT');

  const query = { project: 'all', limit: 20, candidate_limit: 20 };
  const baselineStart = performance.now();
  readRoadmap(d.read(), query, d.server.runtime.config);
  const baseline = performance.now() - baselineStart;
  const read = () => {
    const start = performance.now();
    const rows = d!.services.views.roadmap(d!.read(), query).ranked.rows;
    return { rows, ms: performance.now() - start };
  };
  const work = (layout: 'board' | 'list') => {
    const start = performance.now();
    const response = d!.services.views.work(d!.read(), {
      scope: 'all',
      level: 'epics',
      filter_target: 'epics',
      quick: 'active',
      layout,
    });
    return { response, ms: performance.now() - start };
  };
  const first = read();
  expect(first.rows.every((row) => !!row.headline)).toBe(true);
  const firstWork = { board: work('board'), list: work('list') };
  d.sql.prepare('UPDATE projects SET next_seq = 100000 WHERE key = ?').run('PXA');
  const actor = d.agent('codex', { label: 'fixture-producer' });
  d.write(actor, (w, s) =>
    s.items.create(w, {
      project: 'PXA',
      type: 'Task',
      title: 'A new ticket',
      priority: 2,
      status: 'planning',
      epic: epics[0],
      acceptance: ['The fixture is complete'],
    }),
  );
  const afterWrite = read();
  const changedWork = { board: work('board'), list: work('list') };
  console.log(
    `Roadmap at 5,000 items / 100,000 events: baseline ${baseline.toFixed(1)} ms; first with headlines ${first.ms.toFixed(1)} ms; first after write ${afterWrite.ms.toFixed(1)} ms`,
  );
  expect(first.ms).toBeLessThan(1_000);
  expect(afterWrite.ms).toBeLessThan(1_000);
  for (const layout of ['board', 'list'] as const) {
    const initial = firstWork[layout];
    const changed = changedWork[layout];
    const bytes = Buffer.byteLength(JSON.stringify(initial.response));
    console.log(
      `Work ${layout} at 5,000 items / 100,000 events: first ${initial.ms.toFixed(1)} ms; first after write ${changed.ms.toFixed(1)} ms; ${bytes} bytes`,
    );
    expect(initial.response.epics.every((row) => !!row.headline)).toBe(true);
    expect(changed.response.epics.every((row) => !!row.headline)).toBe(true);
    expect(bytes).toBeLessThan(3_000_000);
  }
  for (const layout of ['board', 'list'] as const) {
    expect(firstWork[layout].ms, `${layout} first Work read`).toBeLessThan(480);
    expect(changedWork[layout].ms, `${layout} first Work read after write`).toBeLessThan(480);
  }
});
