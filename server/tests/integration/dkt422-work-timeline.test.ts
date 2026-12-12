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
  const { id } = domain.write(domain.agent('codex', { label: 'fixture' }), (write, services) =>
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

async function work(level: 'epics' | 'tickets') {
  const response = await domain.server.request(
    `/api/work?scope=TST&layout=timeline&level=${level}`,
  );
  expect(response.status).toBe(200);
  return response.json() as Promise<WorkResponse>;
}

describe('DKT-422 epic Timeline response', () => {
  it('returns each epic and one No epic group, while preserving ticket-level clients', async () => {
    const dated = item('Dated epic', 'Epic');
    const undated = item('Undated epic', 'Epic');
    const child = item('Child', 'Task', dated);
    const loose = item('Loose ticket');
    domain.sql
      .prepare('UPDATE items SET planned_start = ?, planned_end = ? WHERE id = ?')
      .run('2026-12-01', '2026-12-20', dated);

    const epicView = await work('epics');
    expect(epicView.items).toEqual([]);
    expect(epicView.timeline?.rows.map((row) => row.id)).toEqual([undated, dated, 'no-epic:TST']);
    expect(epicView.timeline?.rows.find((row) => row.id === dated)?.planned_end).toBe('2026-12-20');
    expect(epicView.timeline?.rows.find((row) => row.id === undated)?.planned_start).toBeNull();
    expect(epicView.timeline?.rows.some((row) => row.id === child || row.id === loose)).toBe(false);

    const scopedResponse = await domain.server.request(
      `/api/work?scope=TST&layout=timeline&level=epics&epic=${dated}`,
    );
    expect(scopedResponse.status).toBe(200);
    const scoped = (await scopedResponse.json()) as WorkResponse;
    expect(scoped.timeline?.rows.map((row) => row.id)).toEqual([dated]);

    const ticketView = await work('tickets');
    expect(ticketView.timeline?.rows.some((row) => row.id === dated)).toBe(false);
    expect(ticketView.timeline?.undated).toContain(child);
    expect(ticketView.timeline?.undated).toContain(loose);
  });
});
