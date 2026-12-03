/**
 * DKT-151 T2 (DKT-154) over MCP (FR-008, FR-009): creating an epic creates no
 * Release ticket, the owner makes it Ready and its first ticket starts it
 * without one, and creating or retyping a ticket to Release is refused with a
 * message naming the epic's Release tab and `rollout: true` Implementation.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
const owner = <T>(fn: Parameters<ContractHarness['server']['runtime']['write']['run']>[1]) =>
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, fn) as T;
const create = async (type: string, extra: Record<string, unknown> = {}) =>
  (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type,
        title: `DKT-154 ${type}`,
        status: 'planning',
        outcome_md: 'A synthetic outcome.',
        acceptance: ['It works.'],
        ...(type === 'Epic' ? {} : { shared: 'none' }),
        ...extra,
      }),
    ).structured.item as { id: string }
  ).id;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const REFUSAL = [
  'an epic releases on itself now (DKT-151)',
  "the epic's Release tab",
  'Implementation ticket with rollout: true',
];

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

describe('epics release on themselves (DKT-151 FR-008, FR-009)', () => {
  it('a new epic has no Release and starts with its first ticket once Ready', async () => {
    const epic = await create('Epic');
    expect(
      sql().prepare("SELECT id FROM items WHERE epic_id = ? AND type = 'Release'").all(epic),
    ).toEqual([]);
    const ticket = await create('Implementation', { epic });
    owner((w) => h.server.runtime.services.items.setStatus(w, { id: ticket, status: 'ready' }));
    // This test begins after planning; DKT-188 checks the owner's Ready gate separately.
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    expect(status(epic)).toBe('ready');
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'dkt154-implementer' }));
    expect(status(ticket)).toBe('progress');
    expect(status(epic)).toBe('progress');
  });

  it('creating a Release ticket is refused, naming the Release tab and a rollout ticket', async () => {
    const epic = await create('Epic');
    const before = (sql().prepare('SELECT count(*) AS n FROM items').get() as { n: number }).n;
    for (const extra of [{ epic }, {}]) {
      const err = expectToolError(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Release',
          title: 'Release the synthetic epic',
          ...extra,
        }),
        'validation',
      );
      expect(err.message).toContain("A Release ticket can't be created");
      for (const words of REFUSAL) expect(err.message).toContain(words);
      expect(err.details).toMatchObject({
        ways_forward: ['epic_release_tab', 'rollout_implementation'],
      });
    }
    expect((sql().prepare('SELECT count(*) AS n FROM items').get() as { n: number }).n).toBe(
      before,
    );
  });

  it('splitting a ticket into a Release is refused the same way', async () => {
    const epic = await create('Epic');
    const ticket = await create('Implementation', {
      epic,
      acceptance: ['It works.', 'It ships.'],
    });
    const err = expectToolError(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Release',
        title: 'Release half of it',
        split_from: { id: ticket, expected_version: version(ticket), move: [2], relation: 'none' },
      }),
      'validation',
    );
    expect(err.message).toContain("A Release ticket can't be created");
    for (const words of REFUSAL) expect(err.message).toContain(words);
    expect(
      sql().prepare('SELECT count(*) AS n FROM acceptance_criteria WHERE item_id = ?').get(ticket),
    ).toEqual({ n: 2 });
  });

  it('retyping a ticket to Release is refused; a rollout Implementation is fine', async () => {
    const epic = await create('Epic');
    const ticket = await create('Implementation', { epic });
    const err = expectToolError(
      await h.call('update_item', {
        id: ticket,
        expected_version: version(ticket),
        type: 'Release',
      }),
      'validation',
    );
    expect(err.message).toContain(`${ticket} can't become a Release`);
    for (const words of REFUSAL) expect(err.message).toContain(words);
    expect(
      (sql().prepare('SELECT type FROM items WHERE id = ?').get(ticket) as { type: string }).type,
    ).toBe('Implementation');
    expectOk(
      await h.call('update_item', { id: ticket, expected_version: version(ticket), rollout: true }),
    );
  });
});
