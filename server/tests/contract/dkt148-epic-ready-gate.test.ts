import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { assertReadyAllowed } from '../../src/domain/readiness.js';
import { requireItem } from '../../src/domain/model.js';
import type { WriteContext } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
const create = async (type: string, extra: Record<string, unknown> = {}) => {
  const result = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type,
      title: `DKT-265 ${type}`,
      status: 'planning',
      ...extra,
    }),
  ).structured;
  return (result.item as { id: string }).id;
};
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const ownerMove = (id: string, target: 'ready' | 'progress') =>
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    h.server.runtime.services.items.setStatus(w, { id, status: target }),
  );

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

describe('DKT-265 Ready authority and engine epic transitions', () => {
  it('applies Ready authority to standalone tickets only', async () => {
    const epic = await create('Epic');
    const member = await create('Implementation', { epic });
    const standalone = await create('Implementation');
    const actor = { kind: 'agent', client: 'codex', label: 'worker' } as const;
    const w = { db: h.server.runtime.db, actor } as WriteContext;
    expect(() => assertReadyAllowed(w, requireItem(w.db, epic))).not.toThrow();
    expect(() => assertReadyAllowed(w, requireItem(w.db, member))).not.toThrow();
    expect(() => assertReadyAllowed(w, requireItem(w.db, standalone))).toThrow();
  });

  it('allows the owner to start a Ready epic even when a new child is unshaped', async () => {
    const epic = await create('Epic');
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    await create('Implementation', { epic });
    ownerMove(epic, 'progress');
    expect(status(epic)).toBe('progress');
  });

  it('keeps an unshaped child in Planning without advancing its epic', async () => {
    const epic = await create('Epic');
    const ticket = await create('Implementation', { epic });
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    const refused = expectToolError(
      await h.call('claim_lead', { id: ticket, agent_label: 'worker' }),
      'epic_not_ready',
    );
    expect(refused.details).toMatchObject({ phase: 'planning', ticket_type: 'Implementation' });
    expect(status(ticket)).toBe('ready');
    expect(status(epic)).toBe('planning');
    const item = expectOk(await h.call('get_item', { id: epic })).structured.item as {
      workflow_state: { phase: string; substatus: string };
    };
    expect(item.workflow_state).toMatchObject({ phase: 'inbox', flags: { disagrees: true } });
  });

  it('keeps the epic Planning-to-Ready evidence gate', async () => {
    const epic = await create('Epic');
    expect(() => ownerMove(epic, 'ready')).toThrow(/Clarified spec/);
    expect(status(epic)).toBe('planning');
    expectToolError(await h.call('set_status', { id: epic, status: 'ready' }), 'engine_owned');
  });
});
