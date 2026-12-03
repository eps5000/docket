import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { legacyRelease } from '../release-helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
const owner = <T>(fn: Parameters<ContractHarness['server']['runtime']['write']['run']>[1]) =>
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, fn) as T;
const create = async (type: string, extra: Record<string, unknown> = {}) => {
  const result = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type,
      title: `DKT-148 ${type}`,
      status: 'planning',
      ...extra,
    }),
  ).structured;
  return (result.item as { id: string }).id;
};
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

describe('DKT-148 epic Ready and start gates over MCP', () => {
  it.each(['owner', 'producer', 'planners'] as const)(
    'only the owner may move an epic to Ready with %s Ready authority',
    async (authority) => {
      owner((w) =>
        saveWorkflowEdit(w, {
          project: 'RCP',
          content_md: `# Workflow\n\n## Switches\n- Ready authority: ${authority}\n- Solo mode: off\n- Epic run cap: 4\n`,
          note: null,
          author: 'owner',
          how: 'You saved',
        }),
      );
      const epic = await create('Epic');
      expectOk(await h.call('declare_shared_changes', { id: epic, none: true }));
      const refused = expectToolError(
        await h.call('set_status', { id: epic, status: 'ready' }),
        'ready_owner_only',
      );
      expect(refused.message).toContain('Only the owner moves an epic to Ready');
      expect(status(epic)).toBe('planning');
      // DKT-188: the owner is the authority, but the planning evidence still holds the move.
      expect(() =>
        owner((w) => h.server.runtime.services.items.setStatus(w, { id: epic, status: 'ready' })),
      ).toThrow(/Clarified spec/);
      expect(status(epic)).toBe('planning');
    },
  );

  it.each([
    ['planning', 'claim_lead'],
    ['planning', 'set_status'],
    ['inbox', 'claim_lead'],
    ['inbox', 'set_status'],
  ] as const)('%s epic %s refuses every ticket type', async (epicStatus, route) => {
    for (const type of ['Implementation', 'Bug', 'Release', 'Design', 'Exploration']) {
      const epic = await create('Epic');
      sql().prepare('UPDATE items SET status = ? WHERE id = ?').run(epicStatus, epic);
      const ticket =
        type === 'Release'
          ? legacyRelease(h.server.runtime.write, epic)
          : await create(type, { epic });
      sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
      const result = await h.call(
        route,
        route === 'claim_lead'
          ? { id: ticket, agent_label: `dkt148-${type.toLowerCase()}` }
          : { id: ticket, status: 'progress' },
      );
      const refused = expectToolError(result, 'epic_not_ready');
      expect(refused.message).toContain('Start planning');
      expect(refused.message).toContain('epic run');
      expect(refused.details).toMatchObject({
        epic,
        epic_status: epicStatus,
        ticket_type: type,
      });
      expect(status(ticket)).toBe('ready');
      expect(status(epic)).toBe(epicStatus);
    }
  });

  it.each([
    ['ready', 'claim_lead'],
    ['ready', 'set_status'],
    ['progress', 'claim_lead'],
    ['progress', 'set_status'],
    ['review', 'claim_lead'],
    ['review', 'set_status'],
  ] as const)(
    'keeps %s epic %s starts available for all ticket types',
    async (epicStatus, route) => {
      for (const type of ['Implementation', 'Bug', 'Release', 'Design', 'Exploration']) {
        const epic = await create('Epic');
        if (route === 'claim_lead') {
          // DKT-228: claim the parent before a child can claim its work.
          sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
          expectOk(await h.call('claim_lead', { id: epic, agent_label: 'epic-producer' }));
        }
        sql().prepare('UPDATE items SET status = ? WHERE id = ?').run(epicStatus, epic);
        const ticket =
          type === 'Release'
            ? legacyRelease(h.server.runtime.write, epic)
            : await create(type, { epic });
        sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
        expectOk(
          await h.call(
            route,
            route === 'claim_lead'
              ? { id: ticket, agent_label: `dkt148-${type.toLowerCase()}` }
              : { id: ticket, status: 'progress' },
          ),
        );
        expect(status(ticket)).toBe('progress');
        if (epicStatus === 'ready') expect(status(epic)).toBe('progress');
      }
    },
  );

  it.each(['Design', 'Exploration', 'Implementation', 'Bug'] as const)(
    'keeps a lone %s ticket startable',
    async (type) => {
      const ticket = await create(type);
      sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
      expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'lone-worker' }));
      expect(status(ticket)).toBe('progress');
    },
  );

  it('refuses a new claim on an In progress implementation ticket under a Planning epic', async () => {
    const epic = await create('Epic');
    const ticket = await create('Implementation', { epic });
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(ticket);
    const refused = expectToolError(
      await h.call('claim_lead', { id: ticket, agent_label: 'replacement-worker' }),
      'epic_not_ready',
    );
    expect(refused.details).toMatchObject({
      epic,
      epic_status: 'planning',
      ticket_type: 'Implementation',
    });
    expect(status(ticket)).toBe('progress');
  });

  it.each(['Implementation', 'Bug', 'Release', 'Design', 'Exploration'] as const)(
    'refuses a parked %s run resumed by its own MCP signal under a Planning epic',
    async (type) => {
      const { epic, ticket, runId } = await parkedTicket(type);
      const before = runState(runId);
      const refused = expectToolError(
        await h.call('heartbeat', { run_id: runId, note: 'Returning to work' }),
        'epic_not_ready',
      );
      expect(refused.details).toMatchObject({ epic, epic_status: 'planning', ticket_type: type });
      expect(runState(runId)).toEqual(before);
      expect(status(ticket)).toBe('progress');
      expect(status(epic)).toBe('planning');
    },
  );

  it.each(['Implementation', 'Bug', 'Release', 'Design', 'Exploration'] as const)(
    'refuses a coordinator resume of a parked %s run under a Planning epic',
    async (type) => {
      const { epic, ticket, runId } = await parkedTicket(type);
      const before = runState(runId);
      const refused = expectToolError(
        await h.call('update_run_status', { id: ticket, coordinator: 'orca', resume: true }, h.b),
        'epic_not_ready',
      );
      expect(refused.details).toMatchObject({ epic, epic_status: 'planning', ticket_type: type });
      expect(runState(runId)).toEqual(before);
      expect(status(ticket)).toBe('progress');
      expect(status(epic)).toBe('planning');
    },
  );
});

const runState = (runId: string) =>
  sql()
    .prepare('SELECT state, lease_expires_at, parked_at, version FROM runs WHERE id = ?')
    .get(runId);

async function parkedTicket(type: 'Implementation' | 'Bug' | 'Release' | 'Design' | 'Exploration') {
  const epic = await create('Epic');
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
  expectOk(await h.call('claim_lead', { id: epic, agent_label: 'epic-producer' }));
  const ticket =
    type === 'Release' ? legacyRelease(h.server.runtime.write, epic) : await create(type, { epic });
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
  const coordinator = (
    expectOk(await h.call('whoami', {}, h.b)).structured as { session_id: string }
  ).session_id;
  const claim = expectOk(
    await h.call('claim_lead', {
      id: ticket,
      agent_label: 'dkt148-resume-test',
      orchestrator: { name: 'orca', session_id: coordinator },
    }),
  );
  const runId = claim.structured.run_id as string;
  expectOk(await h.call('park_run', { run_id: runId, reason: 'Waiting for approval' }));
  sql().prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(epic);
  return { epic, ticket, runId };
}
