import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let domain: Domain;
beforeEach(() => {
  domain = startDomain({ seed: false });
  addProject(domain, 'TST');
});
afterEach(() => domain.cleanup());

function item(title: string, type: 'Epic' | 'Task' = 'Task', epic?: string) {
  const actor = domain.agent('codex', { label: 'fixture-producer' });
  const { id } = domain.write(actor, (write, services) =>
    services.items.create(write, {
      project: 'TST',
      type,
      title,
      priority: 2,
      status: 'planning',
      acceptance: ['Fixture complete'],
      ...(epic ? { epic } : {}),
    }),
  );
  declareNone(domain, id);
  forceStatus(domain, id, 'ready');
  return id;
}

async function work(query: string) {
  const response = await domain.server.request(`/api/work?scope=TST&${query}`);
  expect(response.status).toBe(200);
  return response.json() as Promise<Record<string, any>>;
}

describe('DKT-403 epic-level Work read', () => {
  it('keeps the legacy ticket response when level=tickets is explicit', async () => {
    const epic = item('Release work', 'Epic');
    item('A child task', 'Task', epic);
    const omitted = await work('layout=board');
    expect(await work('layout=board&level=tickets')).toEqual(omitted);
    expect(omitted.items).toHaveLength(1);
  });

  it('returns only epics with roll-ups, No epic groups and direct and derived edges', async () => {
    const first = item('First epic', 'Epic');
    const second = item('Second epic', 'Epic');
    const child = item('First child', 'Task', first);
    const other = item('Second child', 'Task', second);
    item('Loose task');
    const now = domain.clock.now().toISOString();
    domain.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_work_epic', child, 'Which route?', 'codex', now, now);
    const link = domain.sql.prepare(
      `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
       VALUES (?,?,?,'blocks','fixture',?,?)`,
    );
    link.run('lnk_work_direct', first, second, now, now);
    link.run('lnk_work_derived', other, child, now, now);

    for (const layout of ['board', 'list', 'map'] as const) {
      const view = await work(`level=epics&layout=${layout}`);
      expect(view.items, layout).toEqual([]);
      expect(
        view.epics.map((epic: { id: string }) => epic.id),
        layout,
      ).toEqual([first, second]);
      expect(view.epics[0].rollup.counts.question, layout).toBe(1);
      expect(view.no_epic).toEqual(
        expect.arrayContaining([expect.objectContaining({ project: 'TST', group: 'no-epic' })]),
      );
      expect(view.epic_links, layout).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ from: first, to: second, derived: false }),
          expect.objectContaining({ from: second, to: first, derived: true }),
        ]),
      );
      expect(view.filter_counts.quick.active, layout).toBe(3);
    }
  });

  it('has one timeline row per dated epic and no ticket rows', async () => {
    const epic = item('Dated epic', 'Epic');
    const child = item('Dated ticket', 'Task', epic);
    domain.sql
      .prepare('UPDATE items SET planned_start = ?, planned_end = ? WHERE id IN (?, ?)')
      .run('2026-12-12', '2026-12-15', epic, child);
    const view = await work('level=epics&layout=timeline');
    expect(view.items).toEqual([]);
    expect(view.timeline.rows.map((row: { id: string }) => row.id)).toEqual([epic]);
  });
});
