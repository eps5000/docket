import { expect, it } from 'vitest';
import { planDispatch, type DispatchState } from '../../src/domain/dispatcher.js';

it('hard caps one box provider, waits instead of failing, and uses a second provider own slots', () => {
  const base: DispatchState = {
    now: '2026-12-13T10:00:00Z',
    host_limit: 8,
    epic_limit: 8,
    projects: [
      {
        key: 'DKT',
        started_by: 'docket',
        total_workers: 8,
        held: false,
        paused: false,
        role_agents: { implementer: 'codex' },
        memory_threshold_mb: null,
      },
    ],
    epics: [{ id: 'DKT-1', project: 'DKT', rank: 1, held: false, paused: false }],
    tickets: Array.from({ length: 5 }, (_, i) => ({
      id: `DKT-${i + 2}`,
      project: 'DKT',
      epic: 'DKT-1',
      title: 'Box work',
      role: 'implementer',
      priority: 1,
      unlocks: 0,
      created_at: '2026-12-13T09:00:00Z',
      parts: [],
    })),
    active: [],
    facts: [],
    machines: [
      {
        id: 'wm_one',
        name: 'Box one',
        project: null,
        kind: 'box',
        sort: 0,
        slots: 3,
        state: 'ready',
        free_memory_mb: null,
      },
    ],
  };
  const one = planDispatch(base);
  expect(one.starts).toHaveLength(3);
  expect(one.waits).toHaveLength(2);
  expect(one.waits.every((wait) => wait.reason === 'Waiting for a free slot')).toBe(true);
  const two = planDispatch({
    ...base,
    machines: [
      ...base.machines,
      { ...base.machines[0]!, id: 'wm_two', name: 'Box two', sort: 1, slots: 2 },
    ],
  });
  expect(two.starts).toHaveLength(5);
  expect(two.starts.filter((start) => start.machine_id === 'wm_one')).toHaveLength(3);
  expect(two.starts.filter((start) => start.machine_id === 'wm_two')).toHaveLength(2);
});
