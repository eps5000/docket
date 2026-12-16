import { describe, expect, it } from 'vitest';
import { planDispatch, type DispatchState } from '../../src/domain/dispatcher.js';

const state = (facts: DispatchState['facts'], fallback?: string[]): DispatchState => ({
  now: '2026-12-16T07:00:00Z',
  host_limit: 2,
  epic_limit: 4,
  projects: [
    {
      key: 'DKT',
      started_by: 'docket',
      total_workers: null,
      held: false,
      paused: false,
      role_agents: { implementer: 'claude' },
      memory_threshold_mb: null,
      ...(fallback && { fallback }),
    },
  ],
  epics: [{ id: 'DKT-1', project: 'DKT', rank: 1, held: false, paused: false }],
  tickets: [
    {
      id: 'DKT-2',
      project: 'DKT',
      epic: 'DKT-1',
      title: 'DKT-2',
      role: 'implementer',
      priority: 2,
      unlocks: 0,
      created_at: '2026-01-01T00:00:00Z',
      parts: [],
    },
  ],
  active: [],
  machines: [
    {
      id: 'wm_local',
      name: 'This PC',
      project: null,
      kind: 'local',
      sort: 0,
      slots: null,
      state: 'working',
      free_memory_mb: null,
    },
  ],
  facts,
});
const limit = (key: string, reset_at: string | null) => ({
  kind: 'agent_limit' as const,
  key,
  reset_at,
});

describe('DKT-447 usage-limit facts in the dispatcher', () => {
  it('a fact past its reset_at no longer holds its agent', () => {
    const plan = planDispatch(state([limit('claude', '2026-12-16T06:59:59Z')]));
    expect(plan.starts[0]).toMatchObject({ item_id: 'DKT-2', agent: 'claude' });
    expect(plan.waits).toEqual([]);
  });

  it('a fact before its reset holds its agent and the next one in the order starts', () => {
    const plan = planDispatch(state([limit('claude', '2026-12-16T08:59:00Z')], ['codex']));
    expect(plan.starts[0]).toMatchObject({ item_id: 'DKT-2', agent: 'codex' });
  });

  it('with every agent limited the wait names the earliest reset', () => {
    const plan = planDispatch(
      state(
        [limit('claude', '2026-12-16T10:30:00Z'), limit('codex', '2026-12-16T08:59:00Z')],
        ['codex'],
      ),
    );
    expect(plan.starts).toEqual([]);
    expect(plan.waits[0]?.reason).toBe('No working agent for implementers until 08:59 UTC');
  });

  it('a limit that is not held by a time, and a role with no agent, give no time', () => {
    expect(planDispatch(state([limit('claude', null)])).waits[0]?.reason).toBe(
      'No working agent for implementers',
    );
  });
});
