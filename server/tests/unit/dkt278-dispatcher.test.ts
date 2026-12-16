import { describe, expect, it } from 'vitest';
import { planDispatch, type DispatchState } from '../../src/domain/dispatcher.js';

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
