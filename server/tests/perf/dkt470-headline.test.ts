import { afterEach, expect, it, vi } from 'vitest';
import { epicHeadlines } from '../../src/domain/epic-headline-read.js';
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
});
