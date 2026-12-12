import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkResponse } from '@docket/shared';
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
  return response.json() as Promise<WorkResponse>;
}

describe('DKT-403 epic-level Work read', () => {
  it('keeps the legacy ticket response when level=tickets is explicit', async () => {
    const epic = item('Release work', 'Epic');
    item('A child task', 'Task', epic);
    item('A loose task');
    for (const layout of ['board', 'list', 'map'] as const) {
      const omitted = await work(`layout=${layout}`);
      expect(await work(`layout=${layout}&level=tickets`)).toEqual(omitted);
      expect(omitted.items).toHaveLength(2);
      const legacyEpics = await work(`layout=${layout}&filter_target=epics`);
      expect(await work(`layout=${layout}&filter_target=epics&level=tickets`)).toEqual(
        legacyEpics,
      );
      expect(legacyEpics.filter_counts.quick.active).toBe(1);
    }
    for (const layout of ['board', 'list'] as const) {
      const first = await work(`layout=${layout}&quick=active&first=1`);
      expect(await work(`layout=${layout}&quick=active&first=1&level=tickets`)).toEqual(first);
      expect(first.preview).toBe(true);
    }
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
        view.epics.map((epic) => epic.id),
        layout,
      ).toEqual([first, second]);
      expect(view.epics[0]?.rollup?.counts.question, layout).toBe(1);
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

  it('returns 304 on an unchanged epic-level refetch', async () => {
    item('A quiet epic', 'Epic');
    const path = '/api/work?scope=TST&level=epics&layout=board';
    const first = await domain.server.request(path);
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    const again = await domain.server.request(path, { headers: { 'if-none-match': etag! } });
    expect(again.status).toBe(304);
    expect(again.headers.get('etag')).toBe(etag);
  });
});
