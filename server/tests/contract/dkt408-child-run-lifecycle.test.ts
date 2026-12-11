import { afterEach, describe, expect, it } from 'vitest';
import { startupHousekeeping } from '../../src/jobs/startup.js';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const ok = (result: Awaited<ReturnType<ContractHarness['call']>>) =>
  expectOk(result).structured as Record<string, unknown>;

async function leadWithChild(parked = true) {
  h = await startHarness();
  ok(await h!.call('claim_lead', { id: 'RCP-1', agent_label: 'epic-lead' }));
  const parent = ok(await h!.call('claim_lead', { id: 'RCP-17' })).run_id as string;
  const child = ok(
    await h!.call('start_run', {
      id: 'RCP-17',
      parent_run_id: parent,
      agent_label: 'read-only-verifier',
    }),
  ).run_id as string;
  if (parked)
    ok(await h!.call('park_run', { run_id: child, reason: 'Waiting for review', waiting_on: {} }));
  return { parent, child };
}

function childState(id: string) {
  return h!.server.runtime.db.sqlite
    .prepare('SELECT state, end_reason FROM runs WHERE id = ?')
    .get(id) as { state: string; end_reason: string | null };
}

function childEvents(id: string) {
  return h!.server.runtime.db.sqlite
    .prepare(
      "SELECT data FROM events WHERE type = 'run.ended' AND json_extract(data, '$.run_id') = ? ORDER BY seq",
    )
    .all(id) as { data: string }[];
}

async function owner(method: string, path: string, body?: unknown) {
  const app = h!.server.app;
  const unlock = await app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h!.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const response = await app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function itemStatus() {
  return h!.server.runtime.db.sqlite
    .prepare("SELECT status FROM items WHERE id = 'RCP-17'")
    .get() as {
    status: string;
  };
}

function itemVersion() {
  return h!.server.runtime.db.sqlite
    .prepare("SELECT version FROM items WHERE id = 'RCP-17'")
    .get() as {
    version: number;
  };
}

describe('DKT-408 child run lifecycle', () => {
  it('ending a parent ends its parked child', async () => {
    const { parent, child } = await leadWithChild();

    ok(await h!.call('finish_run', { run_id: parent, result: 'finished', summary: 'Done.' }));

    expect(childState(child)).toEqual({ state: 'interrupted', end_reason: 'released' });
    expect(JSON.parse(childEvents(child)[0]?.data ?? '{}')).toMatchObject({
      run_id: child,
      parent_run_id: parent,
      parent_end_reason: 'finished',
      end_reason: 'released',
    });
    expect(childEvents(child)).toHaveLength(1);
  });

  it('ends an open child on agent release and preserves the parent reason', async () => {
    const { parent, child } = await leadWithChild(false);
    ok(await h!.call('release_lead', { id: 'RCP-17', run_id: parent, reason: 'Handing over.' }));
    expect(childState(child)).toEqual({ state: 'interrupted', end_reason: 'released' });
    expect(JSON.parse(childEvents(child)[0]!.data)).toMatchObject({
      parent_run_id: parent,
      parent_end_reason: 'released',
    });
  });

  it.each(['release', 'planning'] as const)(
    'owner %s stays undoable with a parked child and keeps the child ended',
    async (action) => {
      const { parent, child } = await leadWithChild();
      const before = itemStatus().status;
      const result =
        action === 'release'
          ? await owner('POST', '/api/items/RCP-17/release', {
              expected_version: itemVersion().version,
            })
          : await owner('PATCH', '/api/items/RCP-17', {
              expected_version: itemVersion().version,
              status: 'planning',
            });
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(childState(child)).toEqual({ state: 'interrupted', end_reason: 'owner_released' });
      expect(JSON.parse(childEvents(child)[0]!.data)).toMatchObject({
        parent_run_id: parent,
        parent_end_reason: 'owner_released',
      });
      const undone = await owner('POST', `/api/mutations/${String(result.body.mutation_id)}/undo`);
      expect(undone.status, JSON.stringify(undone.body)).toBe(200);
      expect(itemStatus().status).toBe(before);
      expect(childState(child)).toEqual({ state: 'interrupted', end_reason: 'owner_released' });
      expect(childEvents(child)).toHaveLength(1);
    },
  );

  it('ends a parked child when an item is canceled', async () => {
    const { parent, child } = await leadWithChild();
    ok(
      await h!.call('set_status', {
        id: 'RCP-17',
        status: 'canceled',
        reason: 'No longer needed.',
      }),
    );
    expect(childState(child)).toEqual({ state: 'interrupted', end_reason: 'canceled' });
    expect(JSON.parse(childEvents(child)[0]!.data)).toMatchObject({
      parent_run_id: parent,
      parent_end_reason: 'canceled',
    });
  });

  it('ends a child when its parent lease expires', async () => {
    const { parent, child } = await leadWithChild(false);
    h!.server.runtime.db.sqlite
      .prepare("UPDATE runs SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
      .run(parent);
    sweepOnce(h!.server.runtime);
    expect(childState(child)).toEqual({ state: 'interrupted', end_reason: 'released' });
    expect(JSON.parse(childEvents(child)[0]!.data)).toMatchObject({
      parent_run_id: parent,
      parent_end_reason: 'lease_expired',
    });
  });

  it('repairs an old orphan once at app startup', async () => {
    const { parent, child } = await leadWithChild();
    h!.server.runtime.db.sqlite
      .prepare("UPDATE runs SET state = 'finished', end_reason = 'finished' WHERE id = ?")
      .run(parent);
    expect((await startupHousekeeping(h!.server.runtime)).orphanChildren).toEqual([child]);
    expect(childState(child)).toEqual({ state: 'interrupted', end_reason: 'released' });
    expect(JSON.parse(childEvents(child)[0]!.data)).toMatchObject({
      parent_run_id: parent,
      parent_end_reason: 'finished',
      repair: true,
    });
    expect((await startupHousekeeping(h!.server.runtime)).orphanChildren).toEqual([]);
    expect(childEvents(child)).toHaveLength(1);
  });
});
