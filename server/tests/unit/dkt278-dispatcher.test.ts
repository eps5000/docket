import { describe, expect, it } from 'vitest';
import {
  FAILED_START_WAIT,
  planDispatch,
  type DispatchState,
  unclaimableWait,
} from '../../src/domain/dispatcher.js';
import type { TicketStartRefusal } from '../../src/domain/epic-readiness.js';

const ticket = (id: string) => ({
  id,
  project: 'DKT',
  epic: 'DKT-1',
  title: id,
  role: 'implementer',
  priority: 2,
  unlocks: 0,
  created_at: '2026-01-01T00:00:00Z',
  parts: [] as string[],
});

/** One Ready ticket, This PC, and the project's memory rule and This PC's reported memory. */
const state = (threshold: number | null, free: number | null): DispatchState => ({
  now: '2026-12-16T09:00:00Z',
  host_limit: 2,
  epic_limit: 4,
  projects: [
    {
      key: 'DKT',
      started_by: 'docket',
      total_workers: null,
      held: false,
      paused: false,
      role_agents: { implementer: 'codex' },
      memory_threshold_mb: threshold,
    },
  ],
  epics: [{ id: 'DKT-1', project: 'DKT', rank: 1, held: false, paused: false }],
  tickets: [ticket('DKT-2')],
  active: [],
  machines: [
    {
      id: 'wm_local',
      name: 'This PC',
      project: null,
      kind: 'local',
      sort: 0,
      slots: null,
      state: 'ready',
      free_memory_mb: free,
    },
  ],
  facts: [],
});

describe('DKT-757 memory rule: only machines known to be low are held', () => {
  it('holds a start on a machine whose reported free memory is below the owner’s threshold', () => {
    const plan = planDispatch(state(2048, 1024));
    expect(plan.starts).toHaveLength(0);
    expect(plan.waits[0]?.reason).toBe('Waits for free memory on This PC');
  });

  it('never holds a start for unknown memory, even with a threshold set', () => {
    const plan = planDispatch(state(2048, null));
    expect(plan.waits).toEqual([]);
    expect(plan.starts).toEqual([expect.objectContaining({ machine_id: 'wm_local' })]);
  });

  it('starts at or above the threshold, and never checks memory without one', () => {
    expect(planDispatch(state(2048, 2048)).starts).toHaveLength(1);
    expect(planDispatch(state(2048, 4096)).starts).toHaveLength(1);
    expect(planDispatch(state(null, 0)).starts).toHaveLength(1);
    expect(planDispatch(state(null, null)).starts).toHaveLength(1);
  });
});

describe('DKT-791 a ticket claim_lead would refuse', () => {
  const HELD =
    "Can't start yet: added mid-flight, waiting for its scope check. Verifier: Check DKT-2.";
  const one = (over: Partial<DispatchState['tickets'][number]>, owner = false) => {
    const s = state(null, null);
    s.tickets = [{ ...ticket('DKT-2'), unclaimable: HELD, ...over }];
    return planDispatch(s, owner ? { overCap: true } : undefined);
  };

  it('waits with the workflow’s words and starts nothing, also for the owner’s Start', () => {
    for (const plan of [one({}), one({}, true)]) {
      expect(plan.starts).toEqual([]);
      expect(plan.waits.map((w) => w.reason)).toEqual([HELD]);
    }
  });

  it('comes before the owner’s stop and an old failure, after project and epic holds', () => {
    expect(one({ stopped: true, blocked_reason: FAILED_START_WAIT }).waits[0]!.reason).toBe(HELD);
    const held = state(null, null);
    held.tickets = [{ ...ticket('DKT-2'), unclaimable: HELD }];
    held.epics[0]!.held = true;
    expect(planDispatch(held).waits[0]!.reason).toBe('Epic held');
  });
});

describe('DKT-791 the wait says where the ticket is, then who does what', () => {
  const words = (substatus: string, next_owner: string | null, next_action: string | null) =>
    unclaimableWait({
      state: { substatus, next_owner } as TicketStartRefusal['state'],
      next_action,
    } as TicketStartRefusal);
  it.each([
    [
      'triage',
      'producer',
      'Write up and classify the mid-flight ticket DKT-2',
      "Can't start yet: added mid-flight, waiting for triage. Producer: Write up and classify the mid-flight ticket DKT-2.",
    ],
    [
      'scope_check',
      'verifier',
      'Check DKT-2 against the approved scope',
      "Can't start yet: added mid-flight, waiting for its scope check. Verifier: Check DKT-2 against the approved scope.",
    ],
    [
      'readiness_check',
      'verifier',
      'Check readiness for DKT-2',
      "Can't start yet: added mid-flight, waiting for its readiness check. Verifier: Check readiness for DKT-2.",
    ],
    [
      'owner_scope_decision',
      'owner',
      'Decide whether to add, defer or drop DKT-2',
      "Can't start yet: added mid-flight, waiting for the owner's scope decision. Owner: Decide whether to add, defer or drop DKT-2.",
    ],
    [
      'drafting',
      'planner',
      'Write the outcome, acceptance and shared declaration for DKT-2',
      "Can't start yet: still being written up. Planner: Write the outcome, acceptance and shared declaration for DKT-2.",
    ],
    [
      'shaped',
      'producer',
      'Wait for the epic verification and Ready move for DKT-2',
      "Can't start yet: waiting for its epic's Ready move. Producer: Wait for the epic verification and Ready move for DKT-2.",
    ],
    // The workflow's own text names who acts already: a pin that disagrees, said once.
    [
      'triage',
      'owner',
      'Owner: DKT-2 is held at ready by the owner. Use Clear pin on DKT-2 to release the hold.',
      "Can't start yet: added mid-flight, waiting for triage. Owner: DKT-2 is held at ready by the owner. Use Clear pin on DKT-2 to release the hold.",
    ],
    // No plain words yet: as the ticket page shows it.
    // A capital and a colon alone don't name who acts.
    [
      'shaped',
      'producer',
      'Readiness is stale: DKT-2 changed after the pass',
      "Can't start yet: waiting for its epic's Ready move. Producer: Readiness is stale: DKT-2 changed after the pass.",
    ],
    [
      'in_merge',
      null,
      null,
      "Can't start yet: in_merge. Open the ticket to see what it waits for.",
    ],
  ])('%s, next %s', (substatus, owner, next, text) => {
    expect(words(substatus, owner, next)).toBe(text);
  });
});
