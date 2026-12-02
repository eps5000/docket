/**
 * DKT-153 (DKT-151 T1; FR-001, FR-002, FR-005; BUILD_SPEC §5.52): the owner's
 * *Start planning* over the UI API, in local trust, with synthetic data.
 *
 * - `POST /api/items/:id/planning-request` from the owner's browser records
 *   the request (by, at, note) on an Inbox or Planning epic with no lead,
 *   moves Inbox to Planning in the same write, writes
 *   `epic.planning_requested`, and is undoable;
 * - `DELETE` withdraws a request nobody picked up;
 * - a script is `forbidden`, and an agent credential or MCP session never
 *   reaches the route; an epic with a lead, a request already waiting, a
 *   Ready epic, a ticket or a stale version is refused;
 * - the epic's `epic_planning` read follows each state.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import { ORIGIN, createTestServer, parseSetCookies, type TestServer } from './harness.js';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let s: TestServer;
beforeEach(() => {
  s = createTestServer();
  loadSampleSeed(s.runtime.db, { now: s.clock.now(), docsDir: s.runtime.config.paths.docs });
});
afterEach(() => s.cleanup());

const AGENT: Actor = { kind: 'agent', client: 'claude', label: 'rcp-producer' };
const sql = () => s.runtime.db.sqlite;

function write<T>(actor: Actor, fn: Parameters<TestServer['runtime']['write']['run']>[1]): T {
  return s.runtime.write.run({ actor, operation: 'test', args: {} }, fn).result as T;
}

function epic(status: 'inbox' | 'planning' | 'ready' = 'inbox'): string {
  const item = write<{ id: string }>(OWNER_ACTOR, (w) =>
    s.runtime.services.items.create(w, {
      project: 'RCP',
      type: 'Epic',
      title: 'Synthetic epic',
      priority: 2,
      status: 'inbox',
    }),
  );
  if (status !== 'inbox')
    sql().prepare('UPDATE items SET status = ? WHERE id = ?').run(status, item.id);
  return item.id;
}

const version = (id: string) =>
  (sql().prepare('SELECT version, status FROM items WHERE id = ?').get(id) as { version: number })
    .version;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const events = (type: string, id: string) =>
  sql()
    .prepare('SELECT * FROM events WHERE type = ? AND item_id = ? ORDER BY seq')
    .all(type, id) as J[];

async function browserHeaders(): Promise<Record<string, string>> {
  const res = await s.request('/api/bootstrap');
  const csrf = parseSetCookies(res).docket_csrf!.value;
  return {
    'content-type': 'application/json',
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    cookie: `docket_csrf=${csrf}`,
    'x-docket-csrf': csrf,
  };
}

async function call(
  method: 'POST' | 'DELETE' | 'GET' | 'PATCH',
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const res = await s.request(path, {
    method,
    headers: headers ?? (await browserHeaders()),
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  return { status: res.status, body: (await res.json()) as J };
}

const request = (id: string, note?: string, headers?: Record<string, string>) =>
  call(
    'POST',
    `/api/items/${id}/planning-request`,
    { expected_version: version(id), ...(note !== undefined ? { note } : {}) },
    headers,
  );
const withdraw = (id: string) =>
  call('DELETE', `/api/items/${id}/planning-request`, { expected_version: version(id) });
const planning = async (id: string) =>
  (await call('GET', `/api/items/${id}`, undefined, {})).body.epic_planning as J;

describe('Start planning (FR-001, FR-002)', () => {
  it('DKT-188 computes four fixed planning steps without using the epic checklist', async () => {
    const id = epic('planning');
    const p = await planning(id);
    expect(p.steps.map((step: J) => step.key)).toEqual([
      'clarified_spec',
      'technical_plan',
      'ticket_breakdown',
      'verification',
    ]);
    expect(p.steps.map((step: J) => step.state)).toEqual(['current', 'todo', 'todo', 'todo']);
  });

  it('DKT-188 refuses owner Ready with the incomplete step named', () => {
    const id = epic('planning');
    expect(() =>
      write(OWNER_ACTOR, (w) => s.runtime.services.items.setStatus(w, { id, status: 'ready' })),
    ).toThrow(/Clarified spec/);
    expect(status(id)).toBe('planning');
  });

  it('DKT-188 refuses the owner PATCH route with the step and unready ticket', async () => {
    const id = epic('planning');
    const ticket = write<{ id: string }>(OWNER_ACTOR, (w) =>
      s.runtime.services.items.create(w, {
        project: 'RCP',
        type: 'Implementation',
        title: 'Unready slice',
        epic: id,
        status: 'planning',
        priority: 2,
      }),
    ).id;
    const response = await call('PATCH', `/api/items/${id}`, {
      expected_version: version(id),
      status: 'ready',
    });
    expect(response.status).toBe(400);
    expect(response.body.error.details).toMatchObject({
      step: 'clarified_spec',
      unready_tickets: [{ id: ticket, status: 'planning' }],
    });
    expect(response.body.error.message).toContain('Clarified spec');
    expect(response.body.error.message).toContain(`${ticket} (planning)`);
    expect(status(id)).toBe('planning');
    const override = await call('PATCH', `/api/items/${id}`, {
      expected_version: version(id),
      status: 'ready',
      override_reason: 'Proceed anyway',
    });
    expect(override.body.error.details.step).toBe('clarified_spec');
    expect(status(id)).toBe('planning');
  });

  it('records the request on an Inbox epic, moves it to Planning and shows it requested', async () => {
    const id = epic();
    expect((await planning(id)).state).toBe('unplanned');
    expect((await planning(id)).can_request).toBe(true);
    const r = await request(id, 'Start with the import flow.');
    expect(r.status).toBe(200);
    expect(r.body.mutation_id).toMatch(/^mut_/);
    expect(r.body.item).toMatchObject({ id, status: 'planning' });
    expect(status(id)).toBe('planning');
    const p = await planning(id);
    expect(p).toMatchObject({
      state: 'requested',
      can_request: false,
      request: {
        by: 'owner',
        at: s.clock.now().toISOString(),
        note: 'Start with the import flow.',
        picked_up_by: null,
        picked_up_at: null,
      },
      readiness: null,
      tickets: { ready: 0, total: 0 },
    });
    const [requested] = events('epic.planning_requested', id);
    expect(requested).toMatchObject({ actor_kind: 'owner' });
    expect(JSON.parse(requested!.data)).toMatchObject({
      note: 'Start with the import flow.',
      via: 'browser',
    });
    expect(events('item.status_changed', id)).toHaveLength(1);
  });

  it('keeps a Planning epic in Planning', async () => {
    const id = epic('planning');
    expect((await request(id)).status).toBe(200);
    expect(status(id)).toBe('planning');
    expect((await planning(id)).request).toMatchObject({ note: null });
    expect(events('item.status_changed', id)).toHaveLength(0);
  });

  it('undo reverses the request and the move to Planning', async () => {
    const id = epic();
    const r = await request(id);
    const undo = await call('POST', `/api/mutations/${r.body.mutation_id}/undo`, {});
    expect(undo.body).toMatchObject({ undone: r.body.mutation_id });
    expect(undo.status).toBe(200);
    expect(status(id)).toBe('inbox');
    expect(await planning(id)).toMatchObject({
      state: 'unplanned',
      request: null,
      can_request: true,
    });
  });

  it('undo of a withdrawal brings the waiting request back', async () => {
    const id = epic();
    await request(id, 'Plan the import first.');
    const w = await withdraw(id);
    expect((await planning(id)).request).toBeNull();
    const undo = await call('POST', `/api/mutations/${w.body.mutation_id}/undo`, {});
    expect(undo.status).toBe(200);
    expect(await planning(id)).toMatchObject({
      state: 'requested',
      can_request: false,
      request: { note: 'Plan the import first.', picked_up_by: null },
    });
    expect(status(id)).toBe('planning');
  });

  it('withdraws a request nobody picked up, once', async () => {
    const id = epic();
    await request(id);
    const w = await withdraw(id);
    expect(w.status).toBe(200);
    expect(status(id)).toBe('planning');
    expect(await planning(id)).toMatchObject({ request: null, can_request: true });
    expect(events('epic.planning_request_withdrawn', id)).toHaveLength(1);
    const again = await withdraw(id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('conflict');
    // A new request after a withdrawal is fine.
    expect((await request(id)).status).toBe(200);
    expect((await planning(id)).state).toBe('requested');
  });

  it('refuses a second request while one waits, and a request once a lead holds the epic', async () => {
    const id = epic('planning');
    await request(id);
    const second = await request(id);
    expect(second.status).toBe(409);
    expect(second.body.error.message).toContain('already requested');
    await withdraw(id);
    write(AGENT, (w) => s.runtime.services.runs.claim(w, { id, agent_label: 'rcp-producer' }));
    const led = await request(id);
    expect(led.status).toBe(409);
    expect(led.body.error.message).toContain('already has a lead');
    expect(await planning(id)).toMatchObject({ state: 'planning', can_request: false });
  });

  it('refuses a Ready epic, a ticket, a stale version and a long note', async () => {
    const ready = epic('ready');
    const r = await request(ready);
    expect(r.status).toBe(400);
    expect(r.body.error.details).toMatchObject({ status: 'ready' });
    expect((await planning(ready)).state).toBe('planned');
    const ticket = await request('RCP-16');
    expect(ticket.status).toBe(400);
    const id = epic();
    const stale = await call('POST', `/api/items/${id}/planning-request`, {
      expected_version: version(id) - 1,
    });
    expect(stale.status).toBe(409);
    const long = await request(id, 'x'.repeat(501));
    expect(long.status).toBe(400);
    expect(events('epic.planning_requested', id)).toHaveLength(0);
  });

  it('refuses a script, an agent credential and an MCP session: only the owner asks', async () => {
    const id = epic();
    const script = await request(id, undefined, {
      'content-type': 'application/json',
      'user-agent': 'curl/8.4.0',
    });
    expect(script.status).toBe(403);
    expect(script.body.error.code).toBe('forbidden');
    const bearer = await request(id, undefined, {
      'content-type': 'application/json',
      authorization: `Bearer ${s.runtime.secrets.agentToken()}`,
    });
    expect(bearer.status).toBe(403);
    expect(bearer.body.error.message).toContain('Agent credentials');
    const session = await request(id, undefined, {
      ...(await browserHeaders()),
      'mcp-session-id': 'mcp_session',
    });
    expect(session.status).toBe(403);
    expect(status(id)).toBe('inbox');
    expect(events('epic.planning_requested', id)).toHaveLength(0);
    const viaScript = await call(
      'DELETE',
      `/api/items/${id}/planning-request`,
      {
        expected_version: version(id),
      },
      { 'content-type': 'application/json', 'user-agent': 'curl/8.4.0' },
    );
    expect(viaScript.status).toBe(403);
  });

  it('refuses a withdrawal by a script, an agent credential or an MCP session: the request still waits', async () => {
    const id = epic();
    await request(id);
    const body = () => ({ expected_version: version(id) });
    const json = { 'content-type': 'application/json' };
    const refused = [
      await call('DELETE', `/api/items/${id}/planning-request`, body(), {
        ...json,
        'user-agent': 'curl/8.4.0',
      }),
      await call('DELETE', `/api/items/${id}/planning-request`, body(), {
        ...json,
        authorization: `Bearer ${s.runtime.secrets.agentToken()}`,
      }),
      await call('DELETE', `/api/items/${id}/planning-request`, body(), {
        ...(await browserHeaders()),
        'mcp-session-id': 'mcp_session',
      }),
    ];
    expect(refused.map((r) => r.status)).toEqual([403, 403, 403]);
    expect(refused.map((r) => r.body.error.code)).toEqual(['forbidden', 'forbidden', 'forbidden']);
    expect((await planning(id)).state).toBe('requested');
    expect(events('epic.planning_request_withdrawn', id)).toHaveLength(0);
  });

  it('refuses an owner write that did not come from the browser (no via)', () => {
    const id = epic();
    expect(() =>
      write(OWNER_ACTOR, (w) =>
        s.runtime.services.epicPlanning.request(w, { id, expected_version: version(id) }),
      ),
    ).toThrow(/Only the owner starts planning/);
    expect(status(id)).toBe('inbox');
    expect(events('epic.planning_requested', id)).toHaveLength(0);
  });
});
