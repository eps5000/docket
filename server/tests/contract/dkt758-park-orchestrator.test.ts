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

interface Card {
  next_owner: { kind: string; name: string; item_id: string | null; step: string };
}
const ok = (r: Awaited<ReturnType<ContractHarness['call']>>) =>
  expectOk(r).structured as Record<string, unknown>;
const claim = async (id: string, extra: Record<string, unknown> = {}) =>
  ok(await h.call('claim_lead', { id, agent_label: 'worker', ...extra })).run_id as string;
const parkOnOrchestrator = async (run_id: string) =>
  (
    ok(
      await h.call('park_run', {
        run_id,
        reason: "Waiting for the producer's review",
        waiting_on: { orchestrator: true },
      }),
    ).wait as Card
  ).next_owner;
const needs = () =>
  h.server.runtime.services.views.needsYou(
    readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
    { scope: 'RCP' },
  );
/** What the owner sees for this run: owner-actor problems and owner actions on its item. */
const ownerRows = (run: string, item: string) => {
  const view = needs();
  return [
    ...view.problems
      .filter((p) => p.run_id === run && needsYouProblemActor(p) === 'owner')
      .map((p) => `${p.kind}: ${p.explanation?.who_text ?? ''}`),
    ...(view.owner_actions ?? []).filter((a) => a.item_id === item).map((a) => a.kind),
  ];
};
const wakeProblem = (run: string) =>
  [...needs().problems, ...(needs().agent_problems ?? [])].find(
    (p) => p.run_id === run && p.kind === 'wait_missing_wake',
  );

describe('DKT-758 park_run waiting on the orchestrator', () => {
  it('a recorded Orca orchestrator answers as before', async () => {
    await claim('RCP-1', { agent_label: 'rcp-producer' });
    const session = ok(await h.call('whoami', {}, h.b)).session_id as string;
    const run = await claim('RCP-17', { orchestrator: { name: 'orca', session_id: session } });
    const next = await parkOnOrchestrator(run);
    expect(next).toMatchObject({ kind: 'orchestrator', name: 'orca' });
    expect(next.step).toBe('RCP-17: name a wake event, actor and deadline');
    expect(wakeProblem(run)?.explanation).toMatchObject({ who: 'agent' });
    expect(ownerRows(run, 'RCP-17')).toEqual([]);
  });

  it('names the epic lead, not the owner, when only a producer leads the epic', async () => {
    await claim('RCP-1', { agent_label: 'rcp-producer' });
    const run = await claim('RCP-17');
    const next = await parkOnOrchestrator(run);
    expect(next).toMatchObject({ kind: 'lead', name: 'rcp-producer', item_id: 'RCP-1' });
    expect(next.step).toBe('RCP-17: name a wake event, actor and deadline');
    const p = wakeProblem(run);
    expect(p?.explanation).toMatchObject({ who: 'agent' });
    expect(p?.explanation?.who_text).toContain('rcp-producer');
    expect(p?.explanation?.fix).toMatch(/^rcp-producer: /);
    expect(ownerRows(run, 'RCP-17')).toEqual([]);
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
    const next = await parkOnOrchestrator(run);
    expect(next).toEqual({
      kind: 'orchestrator',
      name: 'no orchestrator recorded',
      item_id: null,
      step: `${id}: no orchestrator is recorded; name a wake event, actor and deadline, or say what it waits for`,
    });
    expect(wakeProblem(run)?.explanation).toMatchObject({ who: 'agent' });
    expect(ownerRows(run, id)).toEqual([]);
  });

  it('a planner child run names the run that started it', async () => {
    const lead = await claim('RCP-1', { agent_label: 'rcp-producer' });
    const child = ok(
      await h.call('start_run', { id: 'RCP-1', parent_run_id: lead, agent_label: 'rcp-planner' }),
    ).run_id as string;
    const next = await parkOnOrchestrator(child);
    expect(next).toMatchObject({ kind: 'lead', item_id: 'RCP-1' });
    expect(next.name).toContain('rcp-producer');
    expect(wakeProblem(child)?.explanation).toMatchObject({ who: 'agent' });
    expect(ownerRows(child, 'RCP-1')).toEqual([]);
  });

  it('never routes a parked_too_long orchestrator wait to the owner first', async () => {
    await claim('RCP-1', { agent_label: 'rcp-producer' });
    const run = await claim('RCP-17');
    const due_at = new Date(h.server.clock.now().getTime() + 30 * 86_400_000).toISOString();
    expectOk(
      await h.call('park_run', {
        run_id: run,
        reason: 'Waiting for the producer',
        waiting_on: {
          orchestrator: true,
          wake: { actor: 'rcp-producer', event: 'review', due_at },
        },
      }),
    );
    h.server.clock.advance(h.server.runtime.config.parkMaxMs);
    expect(ownerRows(run, 'RCP-17')).toEqual([]);
  });
});
