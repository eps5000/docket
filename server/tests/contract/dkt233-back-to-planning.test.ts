import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;

async function owner(method: string, path: string, body?: unknown) {
  const app = h.server.app;
  const unlock = await app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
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

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

describe('DKT-233 owner Back to Planning', () => {
  it.each([
    ['ready', 'RCP-17'],
    ['progress', 'RCP-14'],
    ['review', 'RCP-12'],
  ])('moves a %s ticket directly and retires its claim and open packet', async (from, id) => {
    sql().prepare('UPDATE items SET status = ? WHERE id = ?').run(from, id);
    if (from === 'review') {
      expect(
        sql()
          .prepare("SELECT count(*) AS n FROM packets WHERE item_id = ? AND state = 'open'")
          .get(id),
      ).toMatchObject({ n: 1 });
      // A review may still have a live worker; the reset must end that claim too.
      sql()
        .prepare(
          "UPDATE runs SET state = 'open', lease_expires_at = '2026-11-07T00:00:00.000Z' WHERE item_id = ? AND is_lead = 1",
        )
        .run(id);
    }
    const prior = sql()
      .prepare(
        'SELECT id, state, workspace FROM runs WHERE item_id = ? AND is_lead = 1 ORDER BY created_at DESC LIMIT 1',
      )
      .get(id) as { id: string; state: string; workspace: string | null } | undefined;
    if (from !== 'ready') expect(prior?.state).toBe('open');
    const moved = await owner('PATCH', `/api/items/${id}`, {
      expected_version: version(id),
      status: 'planning',
    });
    expect(moved.status).toBe(200);
    expect(status(id)).toBe('planning');
    if (prior?.state === 'open' || prior?.state === 'needs_input') {
      const run = sql()
        .prepare('SELECT state, end_reason, workspace FROM runs WHERE id = ?')
        .get(prior.id) as {
        state: string;
        end_reason: string | null;
        workspace: string | null;
      };
      expect(run).toMatchObject({ state: 'interrupted', end_reason: 'owner_released' });
      expect(run.workspace).toBe(prior.workspace);
    }
    expect(
      sql()
        .prepare("SELECT count(*) AS n FROM packets WHERE item_id = ? AND state = 'open'")
        .get(id),
    ).toMatchObject({ n: 0 });
    expect(
      sql()
        .prepare("SELECT count(*) AS n FROM hr_items WHERE item_id = ? AND state = 'ready'")
        .get(id),
    ).toMatchObject({ n: 0 });
    if (from === 'review') {
      const undone = await owner('POST', `/api/mutations/${String(moved.body.mutation_id)}/undo`);
      expect(undone.status).toBe(200);
      expect(status(id)).toBe('review');
      expect(
        sql()
          .prepare("SELECT count(*) AS n FROM packets WHERE item_id = ? AND state = 'open'")
          .get(id),
      ).toMatchObject({ n: 1 });
      expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(prior!.id)).toMatchObject({
        state: 'interrupted',
      });
    }
  });

  it('moves an active epic while preserving children and blocking their next start', async () => {
    const epic = 'RCP-1';
    const children = sql()
      .prepare('SELECT id, status FROM items WHERE epic_id = ? ORDER BY id')
      .all(epic);
    const moved = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: version(epic),
      status: 'planning',
    });
    expect(moved.status).toBe(200);
    expect(status(epic)).toBe('planning');
    expect(
      sql().prepare('SELECT id, status FROM items WHERE epic_id = ? ORDER BY id').all(epic),
    ).toEqual(children);
    const refused = expectToolError(
      await h.call('claim_lead', { id: 'RCP-17', agent_label: 'next-worker' }),
      'epic_not_ready',
    );
    expect(refused.details).toMatchObject({ epic, epic_status: 'planning' });
    const request = await owner('POST', `/api/items/${epic}/planning-request`, {
      expected_version: version(epic),
    });
    expect(request.status).toBe(200);
  });

  it('refuses an agent status shortcut and a stale owner move', async () => {
    expectToolError(await h.call('set_status', { id: 'RCP-14', status: 'planning' }), 'validation');
    const stale = await owner('PATCH', '/api/items/RCP-14', {
      expected_version: version('RCP-14') - 1,
      status: 'planning',
    });
    expect(stale.status).toBe(409);
    expect(status('RCP-14')).toBe('progress');
  });

  it.each(['open', 'parked'] as const)(
    'ends a %s lead and its live child run in the same owner reset',
    async (leadState) => {
      const item = expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Bug',
          title: `DKT-233 ${leadState} child`,
          status: 'planning',
          outcome_md: 'Replan this work.',
          acceptance: ['A new plan is recorded.'],
          shared: 'none',
        }),
      ).structured.item as { id: string };
      sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(item.id);
      const lead = expectOk(await h.call('claim_lead', { id: item.id, agent_label: 'lead-worker' }))
        .structured.run_id as string;
      const child = expectOk(
        await h.call(
          'start_run',
          { id: item.id, parent_run_id: lead, agent_label: 'read-only-verifier' },
          h.b,
        ),
      ).structured.run_id as string;
      expectOk(await h.call('heartbeat', { run_id: child, note: 'Checking' }, h.b));
      if (leadState === 'parked') {
        expectOk(await h.call('park_run', { run_id: lead, reason: 'Waiting for plan' }));
      }
      const priorStatus = status(item.id);
      const moved = await owner('PATCH', `/api/items/${item.id}`, {
        expected_version: version(item.id),
        status: 'planning',
      });
      expect(moved.status).toBe(200);
      expect(status(item.id)).toBe('planning');
      for (const runId of [lead, child]) {
        expect(
          sql().prepare('SELECT state, end_reason FROM runs WHERE id = ?').get(runId),
        ).toMatchObject({
          state: 'interrupted',
          end_reason: 'owner_released',
        });
      }
      expect(
        sql()
          .prepare(
            "SELECT count(*) AS n FROM runs WHERE item_id = ? AND state IN ('open', 'needs_input', 'parked')",
          )
          .get(item.id),
      ).toMatchObject({ n: 0 });
      expectToolError(
        await h.call('heartbeat', { run_id: child, note: 'Still here' }, h.b),
        'conflict',
      );
      expect(
        sql()
          .prepare(
            "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'run.ended' AND data LIKE ?",
          )
          .get(item.id, `%${child}%`),
      ).toMatchObject({ n: 1 });
      const undone = await owner('POST', `/api/mutations/${String(moved.body.mutation_id)}/undo`);
      expect(undone.status).toBe(200);
      expect(status(item.id)).toBe(priorStatus);
      for (const runId of [lead, child]) {
        expect(
          sql().prepare('SELECT state, end_reason FROM runs WHERE id = ?').get(runId),
        ).toMatchObject({
          state: 'interrupted',
          end_reason: 'owner_released',
        });
      }
      expectToolError(
        await h.call('heartbeat', { run_id: child, note: 'After undo' }, h.b),
        'conflict',
      );
    },
  );
});
