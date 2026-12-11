import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { createTestServer, parseSetCookies, type TestServer } from './harness.js';

let s: TestServer;
let cookie: string;
beforeEach(async () => {
  s = createTestServer();
  loadSampleSeed(s.runtime.db, { now: s.clock.now(), docsDir: s.runtime.config.paths.docs });
  const unlock = await s.request('/api/session/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: s.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
});
afterEach(() => s.cleanup());

it('returns the same roll-up shape on an epic and a project No epic page', async () => {
  const epic = await s.request('/api/items/RCP-1', { headers: { cookie } });
  expect(epic.status).toBe(200);
  const epicBody = (await epic.json()) as Record<string, unknown>;
  expect(epicBody.rollup).toEqual(expect.objectContaining({ rows: expect.any(Array) }));

  const loose = await s.request('/api/projects/RCP/no-epic', { headers: { cookie } });
  expect(loose.status).toBe(200);
  const looseBody = (await loose.json()) as Record<string, unknown>;
  expect(looseBody.rollup).toEqual(expect.objectContaining({ rows: expect.any(Array) }));
  expect(looseBody.rollup).toHaveProperty('counts');

  const ticket = await s.request('/api/items/RCP-14', { headers: { cookie } });
  expect(ticket.status).toBe(200);
  const ticketBody = (await ticket.json()) as { item: { epic: string | null }; rollup?: unknown };
  expect(ticketBody.item.epic).toBe('RCP-1');
  expect(ticketBody.rollup).toBeUndefined();
});
