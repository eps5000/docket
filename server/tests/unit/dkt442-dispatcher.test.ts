import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import type { WritePath } from '../../src/domain/write.js';
import { planDispatch, startDispatcher, type DispatchState } from '../../src/domain/dispatcher.js';

const ticket = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  project: 'DKT',
  epic: 'DKT-1',
  title: id,
  role: 'implementer',
  priority: 2,
  unlocks: 0,
  created_at: '2026-01-01T00:00:00Z',
  parts: [] as string[],
  ...patch,
});

const state = (patch: Partial<DispatchState> = {}): DispatchState => ({
  now: '2026-12-12T15:00:00Z',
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
      memory_threshold_mb: null,
    },
  ],
  epics: [{ id: 'DKT-1', project: 'DKT', rank: 1, held: false, paused: false }],
  tickets: [],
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
      free_memory_mb: 128,
    },
  ],
  facts: [],
  ...patch,
});

describe('DKT-442 pure dispatcher', () => {
  it('charges requested workers against Ready starts like any worker', () => {
    const requested = ['verifier', 'reviewer', 'planner', 'investigator'].map((role) => ({
      item_id: 'DKT-1',
      project: 'DKT',
      epic: 'DKT-1',
      role,
      state: 'queued',
      machine_id: 'wm_local',
      parts: [],
      requested_by: 'producer',
    }));
    const result = planDispatch(
      state({
        host_limit: 4,
        active: requested,
        tickets: [ticket('DKT-2')],
        machines: [{ ...state().machines[0]!, slots: 4 }],
      }),
    );
    expect(result.starts.map((x) => x.item_id)).toEqual([]);
  });

  it('a dispatch queued on a box that is off holds no limit and no files (DKT-563)', () => {
    const [project, pc] = [state().projects[0]!, state().machines[0]!];
    const provider = { provider: 'p', slots: null, used: 0, trial: false, off: true };
    const health = { state: 'working', message: null, until: null } as const;
    const box = { id: 'wm_box', kind: 'box', project: 'DKT', provider: { ...provider, ...health } };
    const parts = ['a.ts'];
    const result = planDispatch(
      state({
        host_limit: 1,
        projects: [project, { ...project, key: 'GF' }],
        machines: [
          { ...pc, ...box },
          { ...pc, project: 'GF' },
        ] as DispatchState['machines'],
        active: [{ ...ticket('DKT-2', { parts }), item_id: 'DKT-2', state: 'queued' }].map(
          (row) => ({ ...row, machine_id: 'wm_box', dispatch_id: 'dp_1' }),
        ) as DispatchState['active'],
        tickets: [ticket('DKT-3', { parts }), ticket('GF-1', { project: 'GF', epic: null })],
      }),
    );
    expect(result.starts.map((x) => x.item_id)).toEqual(['GF-1']);
    const waits = result.waits.find((x) => x.item_id === 'DKT-3')!;
    expect(waits.reason).toBe('Cloud boxes are not switched on yet');
  });

  it('lets an implementer start beside a requested reviewer on its own declared files', () => {
    const requestedReviewer = {
      item_id: 'DKT-2',
      project: 'DKT',
      epic: 'DKT-1',
      role: 'reviewer',
      state: 'queued',
      machine_id: 'wm_local',
      parts: ['server/src/a.ts'],
      requested_by: 'producer',
    };
    const result = planDispatch(
      state({
        tickets: [ticket('DKT-2', { parts: ['server/src/a.ts'] })],
        active: [requestedReviewer],
      }),
    );
    expect(result.starts.map((x) => x.item_id)).toEqual(['DKT-2']);
  });
  it('does not hold a requested role behind an implementer with the same files', () => {
    const result = planDispatch(
      state({
        projects: [
          { ...state().projects[0]!, role_agents: { implementer: 'codex', verifier: 'codex' } },
        ],
        tickets: [ticket('DKT-2', { role: 'verifier', parts: ['server/src/a.ts'] })],
        active: [
          {
            item_id: 'DKT-3',
            project: 'DKT',
            epic: 'DKT-1',
            role: 'implementer',
            state: 'working',
            machine_id: 'wm_local',
            parts: ['server/src/a.ts'],
          },
        ],
      }),
    );
    expect(result.starts.map((x) => x.item_id)).toEqual(['DKT-2']);
  });
  it('honors roadmap rank before priority, then age after equal priority and unlocks', () => {
    const result = planDispatch(
      state({
        host_limit: 1,
        machines: [{ ...state().machines[0]!, slots: 1 }],
        epics: [
          state().epics[0]!,
          { id: 'DKT-2', project: 'DKT', rank: 2, held: false, paused: false },
        ],
        tickets: [
          ticket('DKT-9', { epic: 'DKT-2', priority: 1 }),
          ticket('DKT-3', { priority: 2, created_at: '2026-02-01T00:00:00Z' }),
          ticket('DKT-2', { priority: 2, created_at: '2026-01-01T00:00:00Z' }),
        ],
      }),
    );
    expect(result.starts.map((s) => s.item_id)).toEqual(['DKT-2']);
    expect(result.waits.map((w) => w.item_id)).toEqual(['DKT-3', 'DKT-9']);
  });

  it('uses epic rank then digest priority, unlocks and age; counts slots and declared files', () => {
    const result = planDispatch(
      state({
        tickets: [
          ticket('DKT-3', { priority: 3 }),
          ticket('DKT-2', { priority: 1, unlocks: 1, parts: ['server/src/a.ts'] }),
          ticket('DKT-1', { priority: 1, unlocks: 2, parts: ['server/src/a.ts'] }),
          ticket('DKT-4', { priority: 2 }),
        ],
      }),
    );
    expect(result.starts.map((x) => x.item_id)).toEqual(['DKT-1', 'DKT-4']);
    expect(result.waits).toContainEqual(
      expect.objectContaining({ item_id: 'DKT-2', reason: 'Waits for DKT-1 (same files)' }),
    );
    expect(result.waits).toContainEqual(
      expect.objectContaining({ item_id: 'DKT-3', reason: 'Waiting for a free slot' }),
    );
  });

  it.each([
    [{ started_by: 'docket', held: false, paused: true }, 'Project paused'],
    [{ started_by: 'docket', held: true, paused: false }, 'Project held'],
    [{ started_by: 'orca', held: false, paused: false }, 'Orca starts workers for this project'],
    [
      { started_by: 'docket', held: false, paused: false, role_agents: {} },
      'No working agent for implementers',
    ],
  ])('holds a project or agent condition: %j', (settings, reason) => {
    const result = planDispatch(
      state({
        projects: [
          {
            ...state().projects[0]!,
            ...settings,
            started_by: settings.started_by as 'orca' | 'docket',
          },
        ],
        tickets: [ticket('DKT-1')],
      }),
    );
    expect(result.starts).toHaveLength(0);
    expect(result.waits).toContainEqual(expect.objectContaining({ item_id: 'DKT-1', reason }));
  });

  it('holds an epic and a low GitHub capacity with distinct reasons', () => {
    const held = planDispatch(
      state({ epics: [{ ...state().epics[0]!, held: true }], tickets: [ticket('DKT-1')] }),
    );
    expect(held.starts).toHaveLength(0);
    expect(held.waits[0]?.reason).toBe('Epic held');
    const limited = planDispatch(
      state({
        tickets: [ticket('DKT-1')],
        facts: [
          { kind: 'github', key: 'github', remaining: 499, reset_at: '2026-12-12T15:17:00Z' },
        ],
      }),
    );
    expect(limited.starts).toHaveLength(0);
    expect(limited.waits[0]?.reason).toBe("Starts wait for GitHub's limit until 15:17 UTC");
  });

  it('skips an agent whose limit has not reset and uses a configured fallback', () => {
    const limited = state({
      tickets: [ticket('DKT-1')],
      facts: [{ kind: 'agent_limit', key: 'codex', reset_at: '2026-12-12T17:00:00Z' }],
    });
    expect(planDispatch(limited).waits[0]?.reason).toBe(
      'No working agent for implementers until 17:00 UTC',
    );
    expect(
      planDispatch({ ...limited, projects: [{ ...limited.projects[0]!, fallback: ['claude'] }] })
        .starts[0]?.agent,
    ).toBe('claude');
  });

  it('blocks low memory only when an owner threshold is set', () => {
    const low = state({
      tickets: [ticket('DKT-1')],
      projects: [{ ...state().projects[0]!, memory_threshold_mb: 256 }],
    });
    expect(planDispatch(low).waits[0]?.reason).toBe('Waits for free memory on This PC');
    expect(planDispatch(state({ tickets: [ticket('DKT-1')] })).starts).toHaveLength(1);
  });

  it('counts a Settings cap only within its project, while machine slots count every project', () => {
    const base = state({
      projects: [{ ...state().projects[0]!, total_workers: 2 }],
      tickets: [ticket('DKT-1')],
      active: [
        {
          item_id: 'OTHER-1',
          project: 'OTHER',
          epic: 'OTHER-1',
          role: 'implementer',
          state: 'working',
          machine_id: 'wm_local',
          parts: [],
        },
      ],
    });
    expect(planDispatch(base).starts).toHaveLength(1);
    expect(
      planDispatch({ ...base, machines: [{ ...base.machines[0]!, slots: 1 }] }).waits[0]?.reason,
    ).toBe('Waiting for a free slot');
  });

  it('plans a 20-project, 5,000-item snapshot under 100 ms', () => {
    const projects = Array.from({ length: 20 }, (_, i) => ({
      ...state().projects[0]!,
      key: `P${i}`,
    }));
    const epics = projects.map((p, i) => ({
      ...state().epics[0]!,
      id: `${p.key}-1`,
      project: p.key,
      rank: i + 1,
    }));
    const tickets = Array.from({ length: 5000 }, (_, i) =>
      ticket(`P${i % 20}-${i + 2}`, { project: `P${i % 20}`, epic: `P${i % 20}-1` }),
    );
    const fixture = state({ projects, epics, tickets, host_limit: 4 });
    const started = performance.now();
    const result = planDispatch(fixture);
    expect(performance.now() - started).toBeLessThan(100);
    expect(result.starts).toHaveLength(4);
    expect(result.waits).toHaveLength(4996);
  });
});

describe('DKT-442 pass scheduling', () => {
  it('runs within two seconds of the first change even while more changes arrive', () => {
    vi.useFakeTimers();
    const run = vi.fn(() => ({ result: { starts: [], waits: [] } }));
    const listeners = new Set<() => void>();
    const bus = {
      on: (_event: 'change', listener: () => void) => listeners.add(listener),
      off: (_event: 'change', listener: () => void) => listeners.delete(listener),
    };
    const stop = startDispatcher({ run } as unknown as WritePath, {} as never, bus, () => {});
    try {
      vi.advanceTimersByTime(1000);
      for (const listener of listeners) listener();
      vi.advanceTimersByTime(900);
      for (const listener of listeners) listener();
      vi.advanceTimersByTime(100);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});

describe('DKT-738 the owner start option', () => {
  const box = {
    id: 'wm_box',
    name: 'Box',
    project: 'DKT',
    kind: 'box' as const,
    sort: 1,
    slots: 4,
    state: 'working',
    free_memory_mb: 128,
  };
  const cloud = {
    providers: [{ provider: 'fake', cap: 20, spent: 19, machine_id: 'wm_box' }],
    machines: [{ id: 'wm_box', provider: 'fake', price: 2 }],
    queued: [],
    denied: [],
    missingPrice: [],
  };
  const full = state({
    host_limit: 1,
    machines: [{ ...state().machines[0]!, state: 'not_working' }, box],
    active: [
      {
        item_id: 'DKT-3',
        project: 'DKT',
        epic: 'DKT-1',
        role: 'implementer',
        state: 'working',
        machine_id: 'wm_box',
        parts: [],
      },
    ],
    tickets: [ticket('DKT-2', { stopped: true })],
    cloud,
  });
  it('lifts only the stop for the owner, and the weekly cloud cap still applies past the caps', () => {
    expect(planDispatch(full).waits[0]!.reason).toBe('Stopped by the owner');
    expect(planDispatch(full, { overCap: false }).waits[0]!.reason).toBe(SLOT);
    expect(planDispatch(full, { overCap: true }).waits[0]!.reason).toBe(
      'Weekly cloud cap reached ($20.00)',
    );
    const funded = {
      ...full,
      cloud: { ...cloud, providers: [{ ...cloud.providers[0]!, spent: 0 }] },
    };
    expect(planDispatch(funded, { overCap: true }).starts.map((s) => s.machine_id)).toEqual([
      'wm_box',
    ]);
  });
});
const SLOT = 'Waiting for a free slot';
