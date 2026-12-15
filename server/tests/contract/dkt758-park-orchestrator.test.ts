import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { needsYouProblemActor } from '@docket/shared';
import { readContext } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

// DKT-758: a run parked on its orchestrator names the agent that relays the
// wake, never the owner, and puts nothing in front of the owner.

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ autoClaimParent: false });
  // No project coordinator: the fallback this ticket is about.
  h.server.runtime.db.sqlite
    .prepare("UPDATE projects SET coordinators = NULL WHERE key = 'RCP'")
    .run();
});
afterEach(() => h.close());

type Next = { kind: string; name: string; item_id: string | null; step: string };
const ok = (r: Awaited<ReturnType<ContractHarness['call']>>) =>
  expectOk(r).structured as Record<string, unknown>;
const claim = async (id: string, extra: Record<string, unknown> = {}) =>
  ok(await h.call('claim_lead', { id, agent_label: 'worker', ...extra })).run_id as string;
const park = async (run_id: string, waiting_on: Record<string, unknown> = { orchestrator: true }) =>
  (
    ok(await h.call('park_run', { run_id, reason: 'Waiting for my producer', waiting_on }))
      .wait as {
      next_owner: Next;
    }
  ).next_owner;
/** The owner sees nothing for the run, and its missing-wake Problem is an agent's. */
const nothingForOwner = (run: string, item: string, wake = true) => {
  const view = h.server.runtime.services.views.needsYou(
    readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
    { scope: 'RCP' },
  );
  const all = [...view.problems, ...(view.agent_problems ?? [])].filter((p) => p.run_id === run);
  expect(all.filter((p) => needsYouProblemActor(p) === 'owner').map((p) => p.kind)).toEqual([]);
  expect((view.owner_actions ?? []).filter((a) => a.item_id === item)).toEqual([]);
  if (wake) expect(all.find((p) => p.kind === 'wait_missing_wake')?.explanation?.who).toBe('agent');
  return all;
};
const WAKE_STEP = 'name a wake event, actor and deadline';

describe('DKT-758 park_run waiting on the orchestrator', () => {
  it('a recorded Orca orchestrator answers as before', async () => {
    await claim('RCP-1', { agent_label: 'rcp-producer' });
    const session = ok(await h.call('whoami', {}, h.b)).session_id as string;
    const run = await claim('RCP-17', { orchestrator: { name: 'orca', session_id: session } });
    expect(await park(run)).toMatchObject({
      kind: 'orchestrator',
      name: 'orca',
      step: `RCP-17: ${WAKE_STEP}`,
    });
    nothingForOwner(run, 'RCP-17');
  });

  it('names the epic lead, not the owner, when only a producer leads the epic', async () => {
    await claim('RCP-1', { agent_label: 'rcp-producer' });
    const run = await claim('RCP-17');
    expect(await park(run)).toEqual({
      kind: 'lead',
      name: 'rcp-producer',
      item_id: 'RCP-1',
      step: `RCP-17: ${WAKE_STEP}`,
    });
    const wake = nothingForOwner(run, 'RCP-17').find((p) => p.kind === 'wait_missing_wake');
    expect(wake?.explanation).toMatchObject({
      who_text: 'Producer: rcp-producer',
      fix: expect.stringMatching(/^rcp-producer: /),
    });
  });

  it('names the wait plainly when no orchestrator, coordinator or producer is recorded', async () => {
    const id = (
      ok(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Bug',
          title: 'DKT-758 standalone',
          status: 'planning',
          outcome_md: 'A bounded outcome.',
          acceptance: ['Regression test: proven.'],
          shared: 'none',
        }),
      ).item as { id: string }
    ).id;
    const run = await claim(id);
    expect(await park(run)).toEqual({
      kind: 'orchestrator',
      name: 'no orchestrator recorded',
      item_id: null,
      step: `${id}: no orchestrator is recorded; ${WAKE_STEP}, or say what it waits for`,
    });
    nothingForOwner(run, id);
  });

  it('a planner child run names the run that started it', async () => {
    const lead = await claim('RCP-1', { agent_label: 'rcp-producer' });
    const child = ok(
      await h.call('start_run', { id: 'RCP-1', parent_run_id: lead, agent_label: 'rcp-planner' }),
    ).run_id as string;
    const next = await park(child);
    expect(next).toMatchObject({ kind: 'lead', item_id: 'RCP-1' });
    expect(next.name).toContain('rcp-producer');
    nothingForOwner(child, 'RCP-1');
  });

  it('a parked_too_long orchestrator wait goes to the producer first, not the owner', async () => {
    await claim('RCP-1', { agent_label: 'rcp-producer' });
    const run = await claim('RCP-17');
    const due_at = new Date(h.server.clock.now().getTime() + 30 * 86_400_000).toISOString();
    await park(run, {
      orchestrator: true,
      wake: { actor: 'rcp-producer', event: 'review', due_at },
    });
    h.server.clock.advance(h.server.runtime.config.parkMaxMs);
    const late = nothingForOwner(run, 'RCP-17', false).find((p) => p.kind === 'parked_too_long');
    expect(late?.explanation).toMatchObject({ who: 'agent', who_text: 'Producer: rcp-producer' });
  });
});
