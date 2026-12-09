import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { parseSetCookies } from '../integration/harness.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const db = () => h.server.runtime.db.sqlite;
const version = (id: string) =>
  (db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const status = (id: string) =>
  (db().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const storedStatus = (id: string) =>
  db()
    .prepare('SELECT status, status_pin, status_pin_at, status_pin_by FROM items WHERE id = ?')
    .get(id) as {
    status: string;
    status_pin: string | null;
    status_pin_at: string | null;
    status_pin_by: string | null;
  };
const runState = (id: string) =>
  (db().prepare('SELECT state FROM runs WHERE id = ?').get(id) as { state: string }).state;

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function createBug() {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Bug',
        title: 'Manual reproduction Bug',
        status: 'planning',
        outcome_md: 'The action works.',
        acceptance: ['The action works.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
}

async function ownerHeaders() {
  const unlock = await h.server.request('/api/session/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  return {
    cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
    'x-docket-csrf': cookies.docket_csrf!.value,
    'content-type': 'application/json',
  };
}

async function patch(id: string, headers: Awaited<ReturnType<typeof ownerHeaders>>, body: object) {
  return h.server.request(`/api/items/${id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ expected_version: version(id), ...body }),
  });
}

async function detail(id: string, headers: Awaited<ReturnType<typeof ownerHeaders>>) {
  const response = await h.server.request(`/api/items/${id}`, { headers });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    owner_done: { available: boolean; requires_override: boolean };
  };
}

describe('DKT-331 owner no-packet Bug Done', () => {
  it('exposes server eligibility, requires a reason for a missing regression gate and records the override', async () => {
    const id = await createBug();
    const headers = await ownerHeaders();
    const ready = await patch(id, headers, {
      status: 'ready',
      override_reason: 'Manual reproduction was reviewed.',
    });
    expect(ready.status).toBe(200);
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' })).structured
      .run_id as string;
    db()
      .prepare('UPDATE items SET status_pin = ?, status_pin_at = ?, status_pin_by = ? WHERE id = ?')
      .run('progress', '2026-12-09T19:00:00.000Z', 'owner', id);
    db()
      .prepare(
        `INSERT INTO part_leases
          (id, project_key, part_key, item_id, run_id, taken_at, expires_at,
           ended_at, end_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      )
      .run(
        'lease_dkt331',
        'RCP',
        'file:synthetic',
        id,
        run_id,
        '2026-12-09T19:00:00.000Z',
        '2099-01-01T00:00:00.000Z',
        '2026-12-09T19:00:00.000Z',
        '2026-12-09T19:00:00.000Z',
      );
    const beforeDone = storedStatus(id);
    expect(beforeDone.status).toBe('progress');
    expect(beforeDone.status_pin).not.toBeNull();
    expect((await detail(id, headers)).owner_done).toEqual({
      available: true,
      requires_override: true,
    });
    const refused = await patch(id, headers, { status: 'done' });
    expect(refused.status).toBe(400);
    expect(status(id)).toBe('progress');
    expectToolError(
      await h.call('set_status', { id, status: 'done', run_id, override_reason: 'Agent bypass' }),
      'forbidden',
    );
    const closed = await patch(id, headers, {
      status: 'done',
      override_reason: 'Owner accepts a manual regression check.',
    });
    expect(closed.status).toBe(200);
    expect(status(id)).toBe('done');
    const endedState = runState(run_id);
    expect(['finished', 'interrupted']).toContain(endedState);
    const events = db()
      .prepare("SELECT data FROM events WHERE item_id = ? AND type = 'item.regression_override'")
      .all(id) as { data: string }[];
    expect(events.map((event) => JSON.parse(event.data))).toContainEqual(
      expect.objectContaining({
        transition: 'done',
        reason: 'Owner accepts a manual regression check.',
      }),
    );
    expect((await detail(id, headers)).owner_done.available).toBe(false);
    const mutationId = ((await closed.json()) as { mutation_id: string }).mutation_id;
    const undo = await h.server.request(`/api/mutations/${mutationId}/undo`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(undo.status, await undo.text()).toBe(200);
    expect(storedStatus(id)).toEqual(beforeDone);
    expect(runState(run_id)).toBe(endedState);
    expect(
      db().prepare('SELECT end_reason FROM part_leases WHERE id = ?').get('lease_dkt331'),
    ).toMatchObject({ end_reason: 'done' });
    const overrideCount = db()
      .prepare(
        "SELECT COUNT(*) AS n FROM events WHERE item_id = ? AND type = 'item.regression_override'",
      )
      .get(id) as { n: number };
    expect(overrideCount.n).toBeGreaterThanOrEqual(2);
  });

  it('refuses Undo when another owner edit changed the item after Done', async () => {
    const id = await createBug();
    const headers = await ownerHeaders();
    expect(
      (await patch(id, headers, { status: 'ready', override_reason: 'Manual path.' })).status,
    ).toBe(200);
    expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' }));
    const closed = await patch(id, headers, { status: 'done', override_reason: 'Manual close.' });
    expect(closed.status).toBe(200);
    const mutationId = ((await closed.json()) as { mutation_id: string }).mutation_id;
    expect((await patch(id, headers, { priority: 1 })).status).toBe(200);
    const undo = await h.server.request(`/api/mutations/${mutationId}/undo`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(undo.status).toBe(409);
    expect(await undo.text()).toContain('changed since');
    expect(status(id)).toBe('done');
  });

  it('allows Done without an override reason when the approved no-test gap meets the Bug gate', async () => {
    const id = await createBug();
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [
          {
            gap: 'no automated test: manual device issue; process fix: add a device test plan',
          },
        ],
      }),
    );
    const headers = await ownerHeaders();
    expect((await patch(id, headers, { status: 'ready', approve_gaps: true })).status).toBe(200);
    expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' }));
    expect((await detail(id, headers)).owner_done).toEqual({
      available: true,
      requires_override: false,
    });
    expect((await patch(id, headers, { status: 'done' })).status).toBe(200);
    expect(status(id)).toBe('done');
    expect(
      db()
        .prepare(
          "SELECT COUNT(*) AS n FROM events WHERE item_id = ? AND type = 'item.regression_override'",
        )
        .get(id),
    ).toMatchObject({ n: 0 });
  });

  it('hides the control for a declared human-review item and preserves PATCH refusal', async () => {
    const id = await createBug();
    const headers = await ownerHeaders();
    expect((await detail(id, headers)).owner_done.available).toBe(false);
    expect(
      (await patch(id, headers, { status: 'ready', override_reason: 'Manual path.' })).status,
    ).toBe(200);
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' })).structured
      .run_id as string;
    expectOk(await h.call('declare_human_review', { id, items: ['Owner walkthrough'], run_id }));
    expect((await detail(id, headers)).owner_done.available).toBe(false);
    const refused = await patch(id, headers, {
      status: 'done',
      override_reason: 'Manual path.',
    });
    expect(refused.status).toBe(400);
    expect(status(id)).toBe('progress');
  });

  it('does not extend the owner PATCH Done path to non-Bugs', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Non-Bug',
          status: 'planning',
          outcome_md: 'Done.',
          acceptance: ['Done.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      h.server.runtime.services.items.ownerPatch(w, {
        id,
        expected_version: version(id),
        status: 'ready',
      }),
    );
    expectOk(await h.call('claim_lead', { id, agent_label: 'implementer' }));
    const headers = await ownerHeaders();
    expect((await detail(id, headers)).owner_done.available).toBe(false);
    expect((await patch(id, headers, { status: 'done' })).status).toBe(400);
    expect(status(id)).toBe('progress');
  });
});
