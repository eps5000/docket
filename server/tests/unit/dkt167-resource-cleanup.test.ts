/** Host cleanup with synthetic Orca, git and process inventories. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tool = join(
  fileURLToPath(new URL('../../../tools/docket-sync/sources', import.meta.url)),
  'resource-cleanup.mjs',
);
const {
  cleanup,
  collect,
  decide,
  hostPorts,
  inspectHeldAbsence,
  pruneRegistered,
  settleHeld,
  removeTreeNoFollow,
} = await import(/* @vite-ignore */ pathToFileURL(tool).href);
const { processBootToken, processIncarnationToken } = await import(
  /* @vite-ignore */ pathToFileURL(
    join(
      fileURLToPath(new URL('../../../tools/docket-sync/lib', import.meta.url)),
      'inspectors.mjs',
    ),
  ).href
);
const { verifiedCustody } = await import(
  /* @vite-ignore */ pathToFileURL(
    join(
      fileURLToPath(new URL('../../../tools/docket-sync/sources', import.meta.url)),
      'orca-audit.mjs',
    ),
  ).href
);
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function registeredFixture() {
  const f = fixture();
  const repo = { repo_id: 'repo', root: 'workspace_root', relative_path: 'repo' };
  const worktree = { root: 'workspace_root', relative_path: 'tree' };
  const tree = {
    resource_id: 'rrg_tree',
    request_key: 'request_tree',
    item_id: f.target.item_id,
    run_id: f.target.run_id,
    ticket_state: 'done',
    kind: 'worktree',
    state: 'active',
    custody: 'exact',
    host_id: 'local',
    identity: { kind: 'worktree', host: 'local', instance: 'instance_1', repo, worktree },
    dispatch_id: null,
    pending_transfer_key: null,
    main_branch: 'main',
    closed_at: f.target.closed_at,
    run_ended_at: f.target.run_ended_at,
  };
  const worker = {
    resource_id: 'rrg_worker',
    request_key: 'request_worker',
    item_id: f.target.item_id,
    run_id: f.target.run_id,
    kind: 'worker',
    state: 'active',
    custody: 'exact',
    host_id: 'local',
    identity: {
      kind: 'worker',
      host: 'local',
      dispatch: f.target.dispatch_id,
      orca_run: 'orc_run',
      orca_task: 'orc_task',
      workspace_instance: 'instance_1',
      repo,
      worktree,
    },
    dispatch_id: f.target.dispatch_id,
    pending_transfer_key: null,
  };
  const rows = [tree, worker].map((r) => ({ ...r, id: r.resource_id }));
  const docket = {
    get: vi.fn(async () => ({ settings: { register_targets: [tree, worker] } })),
    hostList: vi.fn(async () => ({ rows, next_cursor: null })),
    hostRelease: vi.fn(async (id: string) => {
      const row = rows.find((r) => r.id === id)!;
      row.state = 'released';
      return row;
    }),
    hostOutcome: vi.fn(async (id: string) => {
      const row = rows.find((r) => r.id === id)!;
      row.state = 'unknown';
      row.custody = 'held';
      return row;
    }),
  };
  return { ...f, registerTree: tree, registerWorker: worker, rows, docket };
}

describe('DKT-177 register custody pruner', () => {
  it('releases an exact settled pair after guarded host cleanup and does not repeat an action', async () => {
    const f = registeredFixture();
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'clean' });
    expect(f.ports.release).toHaveBeenCalledOnce();
    expect(f.ports.remove).toHaveBeenCalledOnce();
    expect(f.docket.hostRelease).toHaveBeenCalledTimes(2);
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'triage' });
    expect(f.ports.release).toHaveBeenCalledOnce();
    expect(f.ports.remove).toHaveBeenCalledOnce();
  });

  it.each(['declared', 'held'])('%s custody cannot mutate the host', async (custody) => {
    const f = registeredFixture();
    f.registerTree.custody = custody;
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({
      state: 'triage',
      reason: 'register_custody_unproven',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.docket.hostRelease).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'pending'])('%s register state cannot mutate the host', async (state) => {
    const f = registeredFixture();
    f.registerTree.state = state;
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'triage', reason: 'register_custody_unproven' });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.docket.hostRelease).not.toHaveBeenCalled();
  });

  it('fails closed when the authenticated host capability cannot read the register', async () => {
    const f = registeredFixture();
    f.docket.hostList.mockRejectedValue(
      Object.assign(new Error('unavailable'), { code: 'host_capability_absent' }),
    );
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({
      state: 'triage',
      reason: 'host_capability_unavailable',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.docket.hostRelease).not.toHaveBeenCalled();
  });

  it('holds a failed release response without repeating host removal', async () => {
    const f = registeredFixture();
    const release = f.docket.hostRelease.getMockImplementation()!;
    f.docket.hostRelease.mockImplementation(async (id: string) => {
      if (
        id === 'rrg_tree' &&
        f.docket.hostRelease.mock.calls.filter(([key]) => key === id).length === 1
      )
        throw new Error('lost reply');
      return release(id);
    });
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'triage' });
    expect(f.rows.find((r) => r.id === 'rrg_worker')?.state).toBe('released');
    expect(f.rows.find((r) => r.id === 'rrg_tree')).toMatchObject({
      state: 'unknown',
      custody: 'held',
    });
    expect(f.docket.hostOutcome).toHaveBeenCalledWith(
      'rrg_tree',
      { request_key: 'request_tree', outcome: 'unknown' },
      expect.anything(),
    );
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'triage' });
    expect(f.ports.release).toHaveBeenCalledOnce();
    expect(f.ports.remove).toHaveBeenCalledOnce();
    expect(f.rows.find((r) => r.id === 'rrg_tree')?.state).toBe('unknown');
  });

  it('moves an uncertain host removal to held custody before another pass', async () => {
    const f = registeredFixture();
    f.ports.remove.mockRejectedValueOnce(new Error('lost removal response'));
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'triage', reason: 'worktree_remove_failed' });
    expect(f.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'rrg_tree', state: 'unknown', custody: 'held' }),
        expect.objectContaining({ id: 'rrg_worker', state: 'unknown', custody: 'held' }),
      ]),
    );
    expect(f.docket.hostOutcome).toHaveBeenCalledTimes(2);
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'triage' });
    expect(f.ports.remove).toHaveBeenCalledOnce();
  });

  it('finishes an empty leftover folder after an interrupted worktree removal', async () => {
    const f = registeredFixture();
    f.setRemoved();
    f.worker.terminalResource.releaseState = 'released';
    let folder: 'empty' | 'absent' = 'empty';
    f.ports.folder.mockImplementation(() => folder);
    f.ports.rmdir.mockImplementation(async () => {
      folder = 'absent';
    });
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'clean' });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.ports.rmdir).toHaveBeenCalledOnce();
    expect(f.docket.hostRelease).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      'dirty_worktree',
      (f: ReturnType<typeof registeredFixture>) => {
        f.tree.dirty = 1;
      },
    ],
    [
      'unpushed_worktree',
      (f: ReturnType<typeof registeredFixture>) => {
        f.tree.unpushed = 1;
      },
    ],
    [
      'dispatch_not_settled',
      (f: ReturnType<typeof registeredFixture>) => {
        f.worker.dispatch.status = 'running';
      },
    ],
    [
      'protected_worker',
      (f: ReturnType<typeof registeredFixture>) => {
        f.worker.terminalResource.retainedReason = 'owner';
      },
    ],
    [
      'register_or_host_changed',
      (f: ReturnType<typeof registeredFixture>) => {
        f.ports.worktreeIdentity.mockResolvedValue({
          worktree: {
            path: f.target.path,
            repoId: 'repo',
            hostId: 'local',
            identity: { instanceId: 'other' },
          },
        });
      },
    ],
    [
      'register_or_host_changed',
      (f: ReturnType<typeof registeredFixture>) => {
        f.worker.dispatch.taskId = 'another_task';
      },
    ],
  ])('%s holds without host mutation', async (reason, change) => {
    const f = registeredFixture();
    change(f);
    expect(
      await pruneRegistered(
        f.registerTree,
        [f.registerTree, f.registerWorker],
        f.ports,
        f.root,
        f.docket,
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'triage', reason });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.docket.hostRelease).not.toHaveBeenCalled();
  });

  it.each(['process', 'port', 'container', 'temp_dir'])(
    '%s remains kind-generic and held',
    async (kind) => {
      const f = registeredFixture();
      const result = await collect(
        {
          settings: { register_targets: [{ ...f.registerTree, kind }] },
          state: {},
          signal: new AbortController().signal,
          docket: f.docket,
        },
        { root: f.root, ports: f.ports },
      );
      expect(result.records[0]).toMatchObject({
        state: 'triage',
        reason: 'kind_host_pruner_unavailable',
        kind,
      });
      expect(f.ports.release).not.toHaveBeenCalled();
      expect(f.ports.remove).not.toHaveBeenCalled();
      expect(f.docket.hostRelease).not.toHaveBeenCalled();
    },
  );

  it('reports a held worker even when its worktree is still active', async () => {
    const f = registeredFixture();
    f.registerWorker.custody = 'held';
    const result = await collect(
      {
        settings: { register_targets: [f.registerWorker, f.registerTree] },
        state: {},
        signal: new AbortController().signal,
        docket: f.docket,
      },
      { root: f.root, ports: f.ports },
    );
    expect(result.records).toContainEqual(
      expect.objectContaining({
        key: f.registerWorker.resource_id,
        state: 'triage',
        reason: 'register_custody_unproven',
      }),
    );
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
  });

  it('does not report a register target during the retention window', async () => {
    const f = registeredFixture();
    f.registerTree.closed_at = new Date().toISOString();
    const result = await collect(
      {
        settings: { register_targets: [f.registerTree, f.registerWorker] },
        state: {},
        signal: new AbortController().signal,
        docket: f.docket,
      },
      { root: f.root, ports: f.ports },
    );
    expect(result.records).toEqual([]);
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.docket.hostRelease).not.toHaveBeenCalled();
  });
});

describe('DKT-203 held settlement', () => {
  const at = '2026-12-02T12:00:00.000Z';
  const boot = processBootToken('boot_1');
  const processIdentity = {
    kind: 'process',
    host: 'local',
    boot,
    pid: 4321,
    created_at: at,
    parent: 'parent_1',
  };
  const portIdentity = {
    kind: 'port',
    host: 'local',
    boot,
    protocol: 'tcp',
    address: '127.0.0.1',
    port: 54321,
    process: processIncarnationToken(boot, 4321, at),
  };
  function fixtureRows() {
    const make = (kind: string, identity: object | null) => ({
      id: `rrg_${kind}`,
      resource_id: `rrg_${kind}`,
      request_key: `request_${kind}`,
      item_id: 'RCP-1',
      run_id: 'run_1',
      ticket_state: 'done',
      kind,
      state: 'unknown',
      custody: 'held',
      host_id: 'local',
      identity,
      dispatch_id: null,
      pending_transfer_key: null,
      hold_at: at,
      updated_at: at,
    });
    return [make('port', portIdentity), make('process', processIdentity)];
  }
  function fixtureDocket(rows: ReturnType<typeof fixtureRows>) {
    return {
      get: vi.fn(async () => ({
        settings: { register_targets: rows.filter((r) => r.state === 'unknown') },
      })),
      hostList: vi.fn(async () => ({ rows, next_cursor: null })),
      hostSettle: vi.fn(async (id: string) => {
        const row = rows.find((r) => r.id === id)!;
        row.state = row.identity ? 'released' : 'failed';
        return row;
      }),
    };
  }

  it('settles port before process with zero host mutation and no repeat', async () => {
    const rows = fixtureRows();
    const docket = fixtureDocket(rows);
    const ports = {
      release: vi.fn(),
      remove: vi.fn(),
      stop: vi.fn(),
      worker: vi.fn(),
      tree: vi.fn(),
      folder: vi.fn(),
    };
    const options = {
      ports,
      observedAt: () => '2026-12-02T12:00:01.000Z',
      probeListener: vi.fn(async () => ({ state: 'gone' })),
      probeProcess: vi.fn(async () => ({ state: 'gone' })),
    };
    const settings = { register_targets: rows };
    const first = await collect(
      { settings, state: {}, docket, signal: new AbortController().signal },
      options,
    );
    expect(first.records).toHaveLength(2);
    expect(docket.hostSettle.mock.calls.map(([id]) => id)).toEqual(['rrg_port', 'rrg_process']);
    expect(rows.map((r) => r.state)).toEqual(['released', 'released']);
    expect(ports.release).not.toHaveBeenCalled();
    expect(ports.remove).not.toHaveBeenCalled();
    expect(ports.stop).not.toHaveBeenCalled();
    await collect({ settings, state: {}, docket, signal: new AbortController().signal }, options);
    expect(docket.hostSettle).toHaveBeenCalledTimes(2);
  });

  it('holds a present process and refuses a missing host capability', async () => {
    const rows = fixtureRows();
    const docket = fixtureDocket(rows);
    const ports = { release: vi.fn(), remove: vi.fn(), stop: vi.fn() };
    const target = rows[1]!;
    const present = await settleHeld(target, ports, '', docket, new AbortController().signal, {
      probeProcess: async () => ({ state: 'live', value: { boot: 'boot_1', created_at: at } }),
    });
    expect(present).toMatchObject({ state: 'triage', reason: 'absence_unproven' });
    expect(docket.hostSettle).not.toHaveBeenCalled();
    const missing = await settleHeld(
      target,
      ports,
      '',
      { ...docket, hostSettle: undefined },
      new AbortController().signal,
    );
    expect(missing.state).toBe('triage');
    expect(ports.release).not.toHaveBeenCalled();
    expect(ports.remove).not.toHaveBeenCalled();
    expect(ports.stop).not.toHaveBeenCalled();
  });

  it('fails only a keyed intent whose ledger proves no action started', async () => {
    const rows = fixtureRows();
    rows[0]!.identity = null;
    rows.splice(1);
    const docket = fixtureDocket(rows);
    const target = rows[0]!;
    const ledger = {
      read: vi.fn(async () => ({
        request_key: target.request_key,
        resource_id: target.resource_id,
        item_id: target.item_id,
        run_id: target.run_id,
        kind: target.kind,
        host_id: target.host_id,
      })),
    };
    const result = await settleHeld(target, {}, '', docket, new AbortController().signal, {
      ledger,
      observedAt: () => '2026-12-02T12:00:01.000Z',
    });
    expect(result).toMatchObject({ state: 'clean', actions: ['never_created'] });
    expect(rows[0]!.state).toBe('failed');
    expect(docket.hostSettle).toHaveBeenCalledWith(
      'rrg_port',
      expect.objectContaining({
        proof: { result: 'never_created', ledger: 'action_not_started' },
      }),
      expect.anything(),
    );
  });

  it('holds a missing temp folder when its approved root is a different incarnation', async () => {
    const [target] = fixtureRows();
    target!.kind = 'temp_dir';
    target!.identity = {
      kind: 'temp_dir',
      host: 'local',
      root: 'e2e_host_git',
      nonce: `fixture_${target!.request_key}_abc`,
      file_id: 'id_folder',
      root_id: 'id_creator_root',
    };
    expect(
      await inspectHeldAbsence(target, [target], {}, '', {
        probeFolder: async () => ({ state: 'gone', root_id: 'id_other_root' }),
      }),
    ).toBe('unknown');
    expect(
      await inspectHeldAbsence(target, [target], {}, '', {
        probeFolder: async () => ({ state: 'gone', root_id: 'id_creator_root' }),
      }),
    ).toBe('absent');
    const docket = fixtureDocket([target!]);
    const result = await settleHeld(target, {}, '', docket, new AbortController().signal, {
      probeFolder: async () => ({ state: 'gone', root_id: 'id_other_root' }),
    });
    expect(result.state).toBe('triage');
    expect(docket.hostSettle).not.toHaveBeenCalled();
  });
});

function fixture() {
  const settledAt = new Date(Date.now() - 10 * 60_000).toISOString();
  const root = mkdtempSync(join(tmpdir(), 'dkt167-'));
  folders.push(root);
  const path = join(root, 'tree');
  const repo_path = join(root, 'repo');
  mkdirSync(path);
  mkdirSync(repo_path);
  const target = {
    run_id: 'run_synthetic',
    item_id: 'TST-1',
    dispatch_id: 'ctx_synthetic',
    state: 'done',
    merged: true,
    path,
    repo_path,
    main_branch: 'main',
    closed_at: settledAt,
    run_ended_at: settledAt,
  };
  const worker = {
    dispatch: {
      id: target.dispatch_id,
      status: 'completed',
      completedAt: settledAt,
      runId: 'orc_run',
      taskId: 'orc_task',
      hostScope: { kind: 'local' },
    },
    projection: {
      id: target.dispatch_id,
      dispatchId: target.dispatch_id,
      runId: 'orc_run',
      taskId: 'orc_task',
      outcome: 'succeeded',
      stage: { worker: 'succeeded' },
      host: { kind: 'local' },
      workspace: { id: `repo::${path}` },
    },
    worker: {
      dispatchId: target.dispatch_id,
      state: 'succeeded',
      residualResources: [] as object[],
    },
    terminalResource: {
      worktreeId: `repo::${path}`,
      ownerDispatchId: target.dispatch_id,
      terminalHandle: 'terminal_synthetic',
      releaseState: 'reclaimable',
      retainedReason: null as string | null,
    },
  };
  const tree = {
    registered: true,
    is_main: false,
    locked: false,
    dirty: 0,
    unpushed: 0,
    merged: true,
    artifactDirs: [] as string[],
  };
  let removed = false;
  const ports = {
    workers: vi.fn(
      async () =>
        [] as {
          dispatchId: string;
          workspace: string;
          host: string;
          state?: string;
          terminalState?: string | null;
        }[],
    ),
    current: vi.fn(async () => target),
    worker: vi.fn(async () => worker),
    worktreeIdentity: vi.fn(async () => ({
      worktree: {
        path,
        repoId: 'repo',
        hostId: 'local',
        identity: { instanceId: 'instance_1' },
      },
    })),
    terminals: vi.fn(async () => ({
      truncated: false,
      hostScope: { omittedHostIds: [] },
      totalCount: 0,
      terminals: [],
    })),
    agents: vi.fn(async () => ({
      truncated: false,
      hostScope: { omittedHostIds: [] },
      agents: [],
    })),
    allAgents: vi.fn(async () => ({
      truncated: false,
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      agents: [] as { worktreeId: string; state: string }[],
    })),
    tree: vi.fn(async () => (removed ? { registered: false } : tree)),
    processes: vi.fn(
      async (): Promise<{
        read: boolean;
        count: number;
        items?: { pid: number; started_at: string }[];
      }> => ({ read: true, count: 0 }),
    ),
    release: vi.fn(async () => {
      worker.terminalResource.releaseState = 'released';
    }),
    remove: vi.fn(async () => {
      removed = true;
    }),
    folder: vi.fn((): 'absent' | 'nonempty' | 'empty' => (removed ? 'absent' : 'nonempty')),
    rmdir: vi.fn(async () => {}),
    artifactDirs: vi.fn(() => null as string[] | null),
    removeArtifacts: vi.fn(async () => {}),
  };
  return {
    root,
    target,
    worker,
    tree,
    ports,
    setRemoved: () => {
      removed = true;
    },
  };
}

describe('finished resource cleanup', () => {
  it('uses one independent 40-page inventory for absent legacy targets after 20 seconds', async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    try {
      const f = fixture();
      f.setRemoved();
      const targets = [
        { ...f.target, dispatch_id: undefined, repo_path: '' },
        { ...f.target, run_id: 'run_other_legacy', dispatch_id: undefined, repo_path: '' },
      ];
      const execute = vi.fn(
        async (_exe: string, args: string[], opts: { signal?: AbortSignal }) => {
          await new Promise<void>((resolve, reject) => {
            if (opts.signal?.aborted) return reject(new Error('aborted'));
            const onAbort = () => {
              clearTimeout(timer);
              reject(new Error('aborted'));
            };
            opts.signal?.addEventListener('abort', onAbort, { once: true });
            const timer = setTimeout(() => {
              opts.signal?.removeEventListener('abort', onAbort);
              resolve();
            }, 525);
          });
          const cursor = args.indexOf('--cursor');
          const page = cursor < 0 ? 0 : Number(args[cursor + 1]);
          return JSON.stringify({
            ok: true,
            result: {
              workers: Array.from({ length: 100 }, (_, index) => ({
                dispatchId: `ctx_inventory_${page}_${index}`,
                workspace: `repo::${f.root}/unrelated_${page}_${index}`,
              })),
              scope: { source: 'all' },
              warnings:
                page < 39
                  ? 'Showing 100 of 4000 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.'
                  : [],
              nextCursor: page < 39 ? String(page + 1) : null,
            },
          });
        },
      );
      const pending = collect(
        {
          settings: { targets },
          state: {},
          signal: new AbortController().signal,
          docket: { hostList: async () => ({ rows: [] }) },
        },
        {
          root: f.root,
          makePorts: (signal: AbortSignal) => ({
            ...f.ports,
            current: async (target: (typeof targets)[number]) => target,
            workers: hostPorts('orca', signal, execute, 'git').workers,
          }),
        },
      );
      await vi.advanceTimersByTimeAsync(21_100);
      const result = await pending;
      expect(execute).toHaveBeenCalledTimes(40);
      expect(result.records).toHaveLength(2);
      expect(result.records.map((record: { state: string }) => record.state)).toEqual([
        'clean',
        'clean',
      ]);
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it('rotates through a full legacy page even when the server has more targets', async () => {
    const targets = Array.from({ length: 500 }, (_, index) => ({
      run_id: `run-${index}`,
      item_id: `DKT-${index}`,
      dispatch_id: null,
    }));
    const result = await collect(
      { settings: { targets, more: true }, state: { offset: 60 } },
      { ports: {}, root: '' },
    );
    expect(result.records.map((record: { key: string }) => record.key)).toEqual(
      targets.slice(60, 70).map((target) => target.run_id),
    );
    expect(result.state).toEqual({ offset: 70 });
  });

  it('records absence for a settled recorded dispatch without host mutation', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.worker.terminalResource.releaseState = 'released';
    f.ports.folder.mockReturnValue('absent');
    const result = await collect(
      {
        settings: { targets: [f.target] },
        state: {},
        signal: new AbortController().signal,
        docket: { hostList: async () => ({ rows: [] }) },
      },
      { ports: f.ports, root: f.root },
    );
    expect(result.records[0]).toMatchObject({
      state: 'clean',
      resolution: 'recorded',
      actions: ['worktree_absent', 'folder_absent'],
      resources: expect.arrayContaining([
        expect.objectContaining({ kind: 'worker', state: 'released' }),
        expect.objectContaining({ kind: 'process', state: 'absent' }),
        expect.objectContaining({ kind: 'folder', state: 'absent' }),
      ]),
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.ports.rmdir).not.toHaveBeenCalled();
  });

  it('holds an absent legacy folder with a retained worker without host mutation', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.worker.terminalResource.releaseState = 'retained';
    f.worker.terminalResource.retainedReason = 'user_requested';
    f.ports.folder.mockReturnValue('absent');
    const result = await collect(
      { settings: { targets: [f.target] }, state: {}, signal: new AbortController().signal },
      { ports: f.ports, root: f.root },
    );
    expect(result.records).toEqual([
      expect.objectContaining({
        state: 'triage',
        reason: 'legacy_worker_unsettled',
        resources: expect.arrayContaining([
          expect.objectContaining({ kind: 'worker', state: 'present' }),
          expect.objectContaining({ kind: 'folder', state: 'absent' }),
        ]),
      }),
    ]);
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.ports.rmdir).not.toHaveBeenCalled();
    expect(f.ports.worker).toHaveBeenCalledOnce();
  });

  it('holds a present legacy folder and a changed target without touching either', async () => {
    const f = fixture();
    f.target.repo_path = '';
    const input = {
      settings: { targets: [f.target] },
      state: {},
      signal: new AbortController().signal,
    };
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_folder_not_absent',
    });
    f.ports.folder.mockReturnValue('absent');
    f.ports.current.mockResolvedValue({ ...f.target, closed_at: new Date().toISOString() });
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_target_changed',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.ports.rmdir).not.toHaveBeenCalled();
  });

  it('does not mistake a dangling junction for an absent legacy folder', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    symlinkSync(join(f.root, 'missing'), f.target.path, 'junction');
    f.target.repo_path = '';
    f.ports.folder.mockImplementation(hostPorts('orca').folder);
    const result = await collect(
      { settings: { targets: [f.target] }, state: {}, signal: new AbortController().signal },
      { ports: f.ports, root: f.root },
    );
    expect(result.records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_identity_unproven',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.rmdir).not.toHaveBeenCalled();
  });

  it('clears only when the complete worker inventory has no live candidate', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.target.dispatch_id = null as unknown as string;
    f.ports.folder.mockReturnValue('absent');
    f.ports.workers.mockRejectedValueOnce(new Error('unavailable'));
    const input = {
      settings: { targets: [f.target] },
      state: {},
      signal: new AbortController().signal,
    };
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_worker_inventory_unknown',
    });
    f.ports.workers.mockResolvedValueOnce([
      { dispatchId: 'ctx_one', host: 'local', workspace: `repo::${f.target.path}` },
      { dispatchId: 'ctx_two', host: 'local', workspace: `repo::${f.target.path}` },
    ]);
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_worker_unsettled',
    });
    f.ports.workers.mockResolvedValueOnce([
      { dispatchId: 'ctx_unique', host: 'local', workspace: `repo::${f.target.path}` },
    ]);
    f.worker.dispatch.id = 'ctx_unique';
    f.worker.terminalResource.ownerDispatchId = 'ctx_unique';
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      dispatch_id: null,
      resolution: 'none',
      state: 'triage',
      reason: 'legacy_worker_unsettled',
    });
    f.ports.workers.mockResolvedValueOnce([]);
    expect(
      (
        await collect(
          { ...input, docket: { hostList: async () => ({ rows: [] }) } },
          { ports: f.ports, root: f.root },
        )
      ).records[0],
    ).toMatchObject({
      resolution: 'none',
      state: 'clean',
      actions: ['worktree_absent', 'folder_absent'],
    });
    expect(f.ports.workers).toHaveBeenCalledTimes(4);
  });

  it('retires a pre-tracking worker with no current terminal or agent at the absent path', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.target.dispatch_id = null as unknown as string;
    f.ports.folder.mockReturnValue('absent');
    f.ports.workers.mockResolvedValue([
      {
        dispatchId: 'ctx_old',
        host: 'local',
        workspace: `repo::${f.target.path}`,
        state: 'succeeded',
        terminalState: null,
      },
    ]);
    f.ports.worker.mockResolvedValue({
      ...f.worker,
      dispatch: { ...f.worker.dispatch, id: 'ctx_old' },
      projection: {
        ...f.worker.projection,
        id: 'ctx_old',
        dispatchId: 'ctx_old',
      },
      worker: {
        ...f.worker.worker,
        dispatchId: 'ctx_old',
        worktreeId: `repo::${f.target.path}`,
        residualResources: [{ kind: 'terminal', role: 'agent' }],
      },
      terminal: null,
      terminalResource: null,
    } as unknown as typeof f.worker);
    const result = await collect(
      {
        settings: { targets: [f.target] },
        state: {},
        signal: new AbortController().signal,
        docket: { hostList: async () => ({ rows: [] }) },
      },
      { ports: f.ports, root: f.root },
    );
    expect(result.records[0]).toMatchObject({
      state: 'clean',
      actions: ['worktree_absent', 'folder_absent'],
    });
    expect(f.ports.worker).toHaveBeenCalledWith('ctx_old');
    expect(f.ports.allAgents).toHaveBeenCalledOnce();
    expect(f.ports.release).not.toHaveBeenCalled();
    f.ports.allAgents.mockRejectedValueOnce(new Error('unavailable'));
    const held = await collect(
      {
        settings: { targets: [f.target] },
        state: {},
        signal: new AbortController().signal,
        docket: { hostList: async () => ({ rows: [] }) },
      },
      { ports: f.ports, root: f.root },
    );
    expect(held.records[0]).toMatchObject({ state: 'triage', reason: 'legacy_agent_unproven' });
  });

  it('holds a pre-tracking worker when an Orca agent row still names its path', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.target.dispatch_id = null as unknown as string;
    f.ports.folder.mockReturnValue('absent');
    f.ports.workers.mockResolvedValue([
      {
        dispatchId: 'ctx_old',
        host: 'local',
        workspace: `repo::${f.target.path}`,
        state: 'succeeded',
        terminalState: null,
      },
    ]);
    f.ports.worker.mockResolvedValue({
      ...f.worker,
      dispatch: { ...f.worker.dispatch, id: 'ctx_old' },
      projection: { ...f.worker.projection, id: 'ctx_old', dispatchId: 'ctx_old' },
      worker: { ...f.worker.worker, dispatchId: 'ctx_old', worktreeId: `repo::${f.target.path}` },
      terminal: null,
      terminalResource: null,
    } as unknown as typeof f.worker);
    f.ports.allAgents.mockResolvedValue({
      truncated: false,
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      agents: [{ worktreeId: `repo::${f.target.path}`, state: 'blocked' }],
    });
    const result = await collect(
      {
        settings: { targets: [f.target] },
        state: {},
        signal: new AbortController().signal,
        docket: { hostList: async () => ({ rows: [] }) },
      },
      { ports: f.ports, root: f.root },
    );
    expect(result.records[0]).toMatchObject({ state: 'triage', reason: 'legacy_agent_unproven' });
    const otherSlash = sep === '\\' ? '/' : '\\';
    const equivalentPaths = [
      `${f.target.path}${sep}..${sep}${basename(f.target.path)}`,
      f.target.path.replace(sep, otherSlash),
      `${f.target.path}${sep}`,
      ...(process.platform === 'win32' ? [f.target.path.toUpperCase()] : []),
    ];
    for (const equivalent of equivalentPaths) {
      f.ports.allAgents.mockResolvedValueOnce({
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] },
        agents: [{ worktreeId: `repo::${equivalent}`, state: 'blocked' }],
      });
      const matched = await collect(
        {
          settings: { targets: [f.target] },
          state: {},
          signal: new AbortController().signal,
          docket: { hostList: async () => ({ rows: [] }) },
        },
        { ports: f.ports, root: f.root },
      );
      expect(matched.records[0]).toMatchObject({
        state: 'triage',
        reason: 'legacy_agent_unproven',
      });
    }
    for (const malformedId of ['repo::', 'repo::relative']) {
      f.ports.allAgents.mockResolvedValueOnce({
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] },
        agents: [{ worktreeId: malformedId, state: 'blocked' }],
      });
      const malformed = await collect(
        {
          settings: { targets: [f.target] },
          state: {},
          signal: new AbortController().signal,
          docket: { hostList: async () => ({ rows: [] }) },
        },
        { ports: f.ports, root: f.root },
      );
      expect(malformed.records[0]).toMatchObject({
        state: 'triage',
        reason: 'legacy_agent_unproven',
      });
    }
  });

  it('accepts a stopped historical worker only after its recorded terminal is released', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.target.dispatch_id = null as unknown as string;
    f.ports.folder.mockReturnValue('absent');
    f.ports.workers.mockResolvedValue([
      {
        dispatchId: 'ctx_old',
        host: 'local',
        workspace: `repo::${f.target.path}`,
        state: 'stopped',
        terminalState: 'released',
      },
    ]);
    f.ports.worker.mockResolvedValue({
      ...f.worker,
      dispatch: { ...f.worker.dispatch, id: 'ctx_old', status: 'failed' },
      projection: {
        ...f.worker.projection,
        id: 'ctx_old',
        dispatchId: 'ctx_old',
        outcome: 'failed',
      },
      worker: {
        ...f.worker.worker,
        dispatchId: 'ctx_old',
        state: 'stopped',
        worktreeId: `repo::${f.target.path}`,
      },
      terminalResource: { ...f.worker.terminalResource, releaseState: 'released' },
    } as unknown as typeof f.worker);
    const result = await collect(
      {
        settings: { targets: [f.target] },
        state: {},
        signal: new AbortController().signal,
        docket: { hostList: async () => ({ rows: [] }) },
      },
      { ports: f.ports, root: f.root },
    );
    expect(result.records[0]).toMatchObject({ state: 'clean' });
  });

  it('holds a recorded terminal that has not been released', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.target.dispatch_id = null as unknown as string;
    f.ports.folder.mockReturnValue('absent');
    f.ports.workers.mockResolvedValue([
      {
        dispatchId: 'ctx_old',
        host: 'local',
        workspace: `repo::${f.target.path}`,
        state: 'succeeded',
        terminalState: 'retained',
      },
    ]);
    f.ports.worker.mockResolvedValue({
      ...f.worker,
      dispatch: { ...f.worker.dispatch, id: 'ctx_old' },
      projection: { ...f.worker.projection, id: 'ctx_old', dispatchId: 'ctx_old' },
      worker: { ...f.worker.worker, dispatchId: 'ctx_old' },
      terminalResource: { ...f.worker.terminalResource, releaseState: 'retained' },
    });
    const result = await collect(
      { settings: { targets: [f.target] }, state: {}, signal: new AbortController().signal },
      { ports: f.ports, root: f.root },
    );
    expect(result.records[0]).toMatchObject({ state: 'triage', reason: 'legacy_worker_unsettled' });
  });

  it('holds a pre-tracking worker when current terminal inventory is unavailable', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.target.dispatch_id = null as unknown as string;
    f.ports.folder.mockReturnValue('absent');
    f.ports.workers.mockResolvedValue([
      {
        dispatchId: 'ctx_old',
        host: 'local',
        workspace: `repo::${f.target.path}`,
        state: 'succeeded',
        terminalState: null,
      },
    ]);
    f.ports.worker.mockResolvedValue({
      ...f.worker,
      dispatch: { ...f.worker.dispatch, id: 'ctx_old' },
      projection: { ...f.worker.projection, id: 'ctx_old', dispatchId: 'ctx_old' },
      worker: { ...f.worker.worker, dispatchId: 'ctx_old', worktreeId: `repo::${f.target.path}` },
      terminal: null,
      terminalResource: null,
    } as unknown as typeof f.worker);
    f.ports.terminals.mockRejectedValueOnce(new Error('unavailable'));
    const result = await collect(
      {
        settings: { targets: [f.target] },
        state: {},
        signal: new AbortController().signal,
        docket: { hostList: async () => ({ rows: [] }) },
      },
      { ports: f.ports, root: f.root },
    );
    expect(result.records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_terminal_unproven',
    });
  });

  it('uses a complete global terminal inventory when a removed worktree selector is gone', async () => {
    const f = fixture();
    const execute = vi.fn(async (_exe: string, args: string[]) =>
      args.includes('--worktree')
        ? JSON.stringify({ ok: false, error: { code: 'selector_not_found' } })
        : JSON.stringify({
            ok: true,
            result: {
              terminals: [
                {
                  worktreeId: `repo::${join(f.root, 'another')}`,
                  worktreePath: join(f.root, 'another'),
                },
                { worktreeId: `repo::${join(f.root, 'sleeping')}`, worktreePath: '' },
              ],
              totalCount: 2,
              truncated: false,
              hostScope: { hostIds: ['local'], omittedHostIds: [] },
            },
          }),
    );
    const result = await hostPorts('orca', undefined, execute, 'git').terminals(f.target.path);
    expect(result).toMatchObject({ terminals: [], totalCount: 0, truncated: false });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('matches an equivalent terminal path after resolving separators and dot segments', async () => {
    const f = fixture();
    const otherSlash = sep === '\\' ? '/' : '\\';
    const variant = `${f.target.path.replace(sep, otherSlash)}${sep}..${sep}${basename(f.target.path)}${sep}`;
    const execute = vi.fn(async (_exe: string, args: string[]) =>
      args.includes('--worktree')
        ? JSON.stringify({ ok: false, error: { code: 'selector_not_found' } })
        : JSON.stringify({
            ok: true,
            result: {
              terminals: [{ worktreeId: `repo::${variant}`, worktreePath: variant }],
              totalCount: 1,
              truncated: false,
              hostScope: { hostIds: ['local'], omittedHostIds: [] },
            },
          }),
    );
    const result = await hostPorts('orca', undefined, execute, 'git').terminals(f.target.path);
    expect(result).toMatchObject({
      totalCount: 1,
      terminals: [{ worktreeId: `repo::${variant}` }],
    });
  });

  it('holds when the global terminal inventory is incomplete', async () => {
    const f = fixture();
    const execute = vi.fn(async (_exe: string, args: string[]) =>
      args.includes('--worktree')
        ? JSON.stringify({ ok: false, error: { code: 'selector_not_found' } })
        : JSON.stringify({
            ok: true,
            result: {
              terminals: [],
              totalCount: 1,
              truncated: true,
              hostScope: { hostIds: ['local'], omittedHostIds: [] },
            },
          }),
    );
    await expect(
      hostPorts('orca', undefined, execute, 'git').terminals(f.target.path),
    ).rejects.toThrow('terminal_inventory_unknown');
  });

  it('holds when a global terminal has no absolute or consistent worktree path', async () => {
    const f = fixture();
    for (const terminal of [
      { worktreeId: 'repo::' },
      { worktreeId: `repo::${join(f.root, 'other')}`, worktreePath: f.target.path },
    ]) {
      const execute = vi.fn(async (_exe: string, args: string[]) =>
        args.includes('--worktree')
          ? JSON.stringify({ ok: false, error: { code: 'selector_not_found' } })
          : JSON.stringify({
              ok: true,
              result: {
                terminals: [terminal],
                totalCount: 1,
                truncated: false,
                hostScope: { hostIds: ['local'], omittedHostIds: [] },
              },
            }),
      );
      await expect(
        hostPorts('orca', undefined, execute, 'git').terminals(f.target.path),
      ).rejects.toThrow('terminal_inventory_unknown');
    }
  });

  it('does not retire an absent legacy folder when its recorded worker cannot be read', async () => {
    const f = fixture();
    rmSync(f.target.path, { recursive: true });
    f.target.repo_path = '';
    f.ports.folder.mockReturnValue('absent');
    f.ports.worker.mockRejectedValue(new Error('unavailable'));
    const result = await collect(
      { settings: { targets: [f.target] }, state: {}, signal: new AbortController().signal },
      { ports: f.ports, root: f.root },
    );
    expect(result.records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_worker_unsettled',
    });
    expect(f.ports.worker).toHaveBeenCalledOnce();
  });

  it('holds a link-bearing artifact tree without deleting the link or outside target', () => {
    const f = fixture();
    const outside = join(f.root, 'outside');
    const artifact = join(f.target.path, 'node_modules');
    mkdirSync(outside);
    mkdirSync(artifact);
    writeFileSync(join(outside, 'sentinel'), 'intact');
    writeFileSync(join(artifact, 'package.json'), '{}');
    symlinkSync(outside, join(artifact, 'linked'), 'junction');
    expect(() => removeTreeNoFollow(artifact, f.root)).toThrow('link_bearing_held');
    expect(existsSync(artifact)).toBe(true);
    expect(existsSync(join(artifact, 'linked'))).toBe(true);
    expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('intact');
  });

  it('holds a link-free non-empty folder without deleting any entry', () => {
    const f = fixture();
    const artifact = join(f.target.path, 'coverage');
    mkdirSync(artifact);
    writeFileSync(join(artifact, 'bundle.js'), 'kept');
    expect(() => removeTreeNoFollow(artifact, f.root)).toThrow('nonempty_held');
    expect(readFileSync(join(artifact, 'bundle.js'), 'utf8')).toBe('kept');
  });

  it('removes an empty, link-free folder without recursion', () => {
    const f = fixture();
    const artifact = join(f.target.path, 'coverage');
    mkdirSync(artifact);
    removeTreeNoFollow(artifact, f.root);
    expect(existsSync(artifact)).toBe(false);
  });

  it('removes a clean merged registered worktree with files through git worktree remove', async () => {
    const f = fixture();
    writeFileSync(join(f.target.path, 'source.ts'), 'kept');
    const calls: string[][] = [];
    const execute = vi.fn(async (_exe: string, args: string[]) => {
      calls.push(args);
      return '';
    });
    const host = hostPorts('orca', undefined, execute, 'git');
    f.ports.remove.mockImplementation(async () => {
      await host.remove(f.target);
      f.setRemoved();
    });
    expect(await cleanup(f.target, f.ports, f.root)).toMatchObject({
      state: 'clean',
      actions: ['worker_released', 'worktree_removed'],
    });
    expect(f.ports.release).toHaveBeenCalledOnce();
    expect(calls).toContainEqual([
      '-c',
      'core.fsmonitor=false',
      '-c',
      'gc.auto=0',
      '-C',
      f.target.repo_path,
      'worktree',
      'remove',
      f.target.path,
    ]);
    expect(calls.some((args) => args.includes('--force'))).toBe(false);
  });

  it('lets a clean registered worktree with pnpm junctions reach git worktree remove', async () => {
    const f = fixture();
    const artifact = join(f.target.path, 'node_modules');
    const packageDir = join(artifact, 'pkg');
    mkdirSync(packageDir, { recursive: true });
    symlinkSync(packageDir, join(artifact, 'linked'), 'junction');
    f.tree.artifactDirs = ['node_modules'];
    f.ports.removeArtifacts.mockImplementation(async () => {
      f.tree.artifactDirs = [];
    });
    const calls: string[][] = [];
    const host = hostPorts(
      'orca',
      undefined,
      vi.fn(async (_exe: string, args: string[]) => {
        calls.push(args);
        return '';
      }),
      'git',
    );
    f.ports.remove.mockImplementation(async () => {
      await host.remove(f.target);
      f.setRemoved();
    });
    expect(await cleanup(f.target, f.ports, f.root)).toMatchObject({
      state: 'clean',
      actions: ['worker_released', 'artifacts_removed', 'worktree_removed'],
    });
    expect(f.ports.removeArtifacts).toHaveBeenCalledOnce();
    expect(calls.some((args) => args.includes('worktree') && args.includes('remove'))).toBe(true);
  });

  it('holds an unregistered leftover with a nested junction and preserves its target', async () => {
    const f = fixture();
    f.worker.terminalResource.releaseState = 'released';
    f.setRemoved();
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'sentinel'), 'intact');
    symlinkSync(outside, join(f.target.path, 'linked'), 'junction');
    f.ports.folder.mockImplementation(hostPorts(null).folder);
    expect(await cleanup(f.target, f.ports, f.root)).toEqual({
      state: 'triage',
      reason: 'link_bearing_held',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(existsSync(join(f.target.path, 'linked'))).toBe(true);
    expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('intact');
  });

  it('matches absolute Windows and POSIX custody paths by their own syntax', () => {
    const f = fixture();
    for (const [targetPath, workspacePath] of [
      ['/tmp/dkt167/tree', '/tmp/dkt167/tree'],
      [String.raw`C:\dkt167\tree`, 'c:/DKT167/tree'],
    ] as const) {
      f.target.path = targetPath;
      f.worker.projection.workspace.id = `repo::${workspacePath}`;
      f.worker.terminalResource.worktreeId = `repo::${workspacePath}`;
      expect(verifiedCustody(f.target, f.worker)).toBe(workspacePath);
    }
  });
  it('rejects a matching path bound to a different repository workspace', async () => {
    const f = fixture();
    f.worker.terminalResource.worktreeId = `other-repo::${f.target.path}`;
    expect(verifiedCustody(f.target, f.worker)).toBeNull();
    expect(await cleanup(f.target, f.ports, f.root)).toEqual({
      state: 'triage',
      reason: 'unknown_custody',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
  });
  it('uses git worktree remove without force after exact clean reads', async () => {
    const f = fixture();
    const calls: string[][] = [];
    const fake = vi.fn(async (exe: string, args: string[]) => {
      calls.push([exe, ...args]);
      if (args.includes('list'))
        return `worktree ${f.target.path}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/test\n\n`;
      if (args.includes('rev-list')) return '0\n';
      if (args.includes('worker-release')) return JSON.stringify({ ok: true, result: {} });
      return '';
    });
    const ports = hostPorts('orca', undefined, fake, 'git');
    expect(await ports.tree(f.target)).toMatchObject({
      registered: true,
      dirty: 0,
      unpushed: 0,
      merged: true,
    });
    await ports.remove(f.target);
    await ports.release(f.target.dispatch_id);
    expect(calls).toContainEqual([
      'git',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'gc.auto=0',
      '-C',
      f.target.repo_path,
      'worktree',
      'remove',
      f.target.path,
    ]);
    expect(calls.some((call) => call.includes('--force'))).toBe(false);
    expect(calls).toContainEqual([
      'orca',
      'orchestration',
      'worker-release',
      '--dispatch',
      f.target.dispatch_id,
      '--full',
      '--json',
    ]);
  });

  it('classifies and rechecks ignored artifact directories for registered worktrees', async () => {
    const f = fixture();
    const dir = join(f.target.path, 'node_modules');
    const pkg = join(dir, 'pkg');
    mkdirSync(pkg, { recursive: true });
    const manifest = join(pkg, 'package.json');
    const compiled = join(pkg, 'index.js');
    const metadata = join(dir, '.modules.yaml');
    writeFileSync(manifest, '{}');
    writeFileSync(compiled, 'compiled');
    writeFileSync(metadata, 'layout');
    const old = new Date(Date.parse(f.target.run_ended_at) - 1000);
    for (const file of [manifest, compiled, metadata, pkg, dir]) utimesSync(file, old, old);
    const fake = vi.fn(async (_exe: string, args: string[]) => {
      if (args.includes('list'))
        return `worktree ${f.target.path}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/test\n\n`;
      if (args.includes('--ignored'))
        return 'node_modules/.modules.yaml\0node_modules/pkg/package.json\0node_modules/pkg/index.js\0';
      if (args.includes('rev-list')) return '0\n';
      return '';
    });
    const host = hostPorts('orca', undefined, fake, 'git');
    expect(await host.tree(f.target)).toMatchObject({ dirty: 0, artifactDirs: ['node_modules'] });
    await host.removeArtifacts(
      f.target.path,
      ['node_modules'],
      f.root,
      true,
      f.target.run_ended_at,
    );
    expect(existsSync(dir)).toBe(false);
    expect(fake.mock.calls.some(([, args]) => args.includes('--cached'))).toBe(true);
  });

  it('rejects an incomplete worker-list cursor instead of inferring no match', async () => {
    const fake = vi.fn(async () =>
      JSON.stringify({
        ok: true,
        result: {
          workers: Array.from({ length: 100 }, (_, index) => ({ dispatchId: `ctx_${index}` })),
          scope: { source: 'all' },
          warnings:
            'Showing 100 of 300 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.',
          nextCursor: 'repeat',
        },
      }),
    );
    await expect(hostPorts('orca', undefined, fake, 'git').workers()).rejects.toThrow('cursor');
  });

  it('accepts only Orca pagination warnings and reads the final page', async () => {
    const fake = vi.fn(async (_exe: string, args: string[]) =>
      JSON.stringify({
        ok: true,
        result: {
          workers: args.includes('--cursor')
            ? [{ dispatchId: 'ctx_last' }]
            : Array.from({ length: 100 }, (_, n) => ({ dispatchId: `ctx_first_${n}` })),
          scope: { source: 'all' },
          warnings: args.includes('--cursor')
            ? []
            : 'Showing 100 of 101 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.',
          nextCursor: args.includes('--cursor') ? null : 'next',
        },
      }),
    );
    expect(await hostPorts('orca', undefined, fake, 'git').workers()).toHaveLength(101);
    expect(fake).toHaveBeenCalledTimes(2);
  });

  it('scales the complete worker inventory beyond 50 pages', async () => {
    const fake = vi.fn(async (_exe: string, args: string[]) => {
      const cursor = args.indexOf('--cursor');
      const page = cursor < 0 ? 0 : Number(args[cursor + 1]);
      return JSON.stringify({
        ok: true,
        result: {
          workers: Array.from({ length: 100 }, (_, index) => ({
            dispatchId: `ctx_page_${page}_${index}`,
          })),
          scope: { source: 'all' },
          warnings:
            page < 50
              ? 'Showing 100 of 5100 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.'
              : [],
          nextCursor: page < 50 ? String(page + 1) : null,
        },
      });
    });
    expect(await hostPorts('orca', undefined, fake, 'git').workers()).toHaveLength(5100);
    expect(fake).toHaveBeenCalledTimes(51);
  });

  it('holds an absurd reported worker total before paging', async () => {
    const f = fixture();
    f.setRemoved();
    const target = { ...f.target, dispatch_id: undefined, repo_path: '' };
    const fake = vi.fn(async () =>
      JSON.stringify({
        ok: true,
        result: {
          workers: Array.from({ length: 100 }, (_, index) => ({ dispatchId: `ctx_${index}` })),
          scope: { source: 'all' },
          warnings:
            'Showing 100 of 1000000 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.',
          nextCursor: 'next',
        },
      }),
    );
    const result = await collect(
      {
        settings: { targets: [target] },
        state: {},
        signal: new AbortController().signal,
      },
      {
        root: f.root,
        makePorts: (signal: AbortSignal) => ({
          ...f.ports,
          current: async () => target,
          workers: hostPorts('orca', signal, fake, 'git').workers,
        }),
      },
    );
    expect(result.records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_worker_inventory_unknown',
    });
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it('releases the exact settled worker and removes a clean merged worktree', async () => {
    const f = fixture();
    f.worker.worker.residualResources = [
      { kind: 'worktree', id: f.worker.projection.workspace.id },
      { kind: 'terminal', role: 'agent', id: f.worker.terminalResource.terminalHandle },
    ];
    expect(await cleanup(f.target, f.ports, f.root)).toEqual({
      state: 'clean',
      actions: ['worker_released', 'worktree_removed'],
    });
    expect(f.ports.release).toHaveBeenCalledOnce();
    expect(f.ports.remove).toHaveBeenCalledOnce();
  });

  it.each([
    ['dirty_worktree', { dirty: 1 }],
    ['unpushed_worktree', { unpushed: 1 }],
    ['unknown_worktree', { dirty: null }],
    ['unmerged_worktree', { merged: false }],
    ['protected_worktree', { locked: true }],
  ])('holds %s before any host action', async (reason, change) => {
    const f = fixture();
    Object.assign(f.tree, change);
    expect(await cleanup(f.target, f.ports, f.root)).toEqual({ state: 'triage', reason });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
  });

  it('holds a protected worker and a worker whose custody cannot be proven', async () => {
    const f = fixture();
    f.worker.terminalResource.retainedReason = 'user_requested';
    expect(decide(f.target, f.worker, f.tree)).toMatchObject({
      state: 'triage',
      reason: 'protected_worker',
    });
    f.worker.terminalResource.retainedReason = null;
    f.worker.worker.dispatchId = 'ctx_other';
    expect(decide(f.target, f.worker, f.tree)).toMatchObject({
      state: 'triage',
      reason: 'unknown_custody',
    });
  });

  it('holds unproven parentage without stopping any process', async () => {
    const f = fixture();
    f.ports.processes.mockResolvedValue({ read: true, count: 1 });
    expect(await cleanup(f.target, f.ports, f.root)).toEqual({
      state: 'triage',
      reason: 'unproven_process_parentage',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
  });

  it('does not use path-matched process candidates as legacy custody', async () => {
    const f = fixture();
    const started_at = new Date(Date.now() - 60_000).toISOString();
    f.ports.processes.mockResolvedValue({
      read: true,
      count: 1,
      items: [{ pid: 1234, started_at }],
    });
    const result = await collect(
      { settings: { targets: [f.target] } },
      { root: f.root, ports: f.ports },
    );
    expect(result.records[0].resources).toEqual(
      expect.arrayContaining([{ kind: 'process', name: f.target.path, state: 'unknown' }]),
    );
    expect(f.ports.processes).not.toHaveBeenCalled();
    expect(f.ports.release).not.toHaveBeenCalled();
  });

  it('holds supervised descendants until coordinator custody is established', async () => {
    const f = fixture();
    f.worker.worker.residualResources = [{ kind: 'helper' }];
    f.ports.processes.mockResolvedValue({ read: true, count: 1 });
    expect(await cleanup(f.target, f.ports, f.root)).toEqual({
      state: 'triage',
      reason: 'descendant_stop_needs_custody',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
  });

  it('holds a changed Docket target before any action', async () => {
    const f = fixture();
    f.ports.current.mockResolvedValue({ ...f.target, state: 'progress' });
    expect(await cleanup(f.target, f.ports, f.root)).toEqual({
      state: 'triage',
      reason: 'custody_changed',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
  });

  it('holds a leftover folder with files and never deletes it', async () => {
    const f = fixture();
    f.worker.terminalResource.releaseState = 'released';
    f.setRemoved();
    writeFileSync(join(f.target.path, 'modified.txt'), 'kept work');
    f.ports.folder.mockImplementation(hostPorts(null).folder);
    expect(await cleanup(f.target, f.ports, f.root)).toEqual({
      state: 'triage',
      reason: 'nonempty_held',
    });
    expect(f.ports.rmdir).not.toHaveBeenCalled();
  });

  it('removes only an empty leftover folder after proven prior worktree removal', async () => {
    const f = fixture();
    f.worker.terminalResource.releaseState = 'released';
    f.setRemoved();
    f.ports.folder.mockReturnValueOnce('empty').mockReturnValue('absent');
    expect(await cleanup(f.target, f.ports, f.root)).toMatchObject({
      state: 'clean',
      actions: ['folder_removed'],
    });
    expect(f.ports.rmdir).toHaveBeenCalledOnce();
  });

  it('holds an artifact-only leftover folder without deleting its contents', async () => {
    const f = fixture();
    f.worker.terminalResource.releaseState = 'released';
    f.setRemoved();
    const dir = join(f.target.path, 'coverage');
    mkdirSync(dir);
    const file = join(dir, 'bundle.js');
    writeFileSync(file, 'compiled');
    const old = new Date(Date.parse(f.target.run_ended_at) - 1000);
    for (const entry of [file, dir]) utimesSync(entry, old, old);
    const host = hostPorts(null);
    f.ports.folder.mockImplementation(host.folder);
    f.ports.artifactDirs.mockImplementation(host.artifactDirs);
    f.ports.removeArtifacts.mockImplementation(host.removeArtifacts);
    f.ports.rmdir.mockImplementation(host.rmdir);
    expect(await cleanup(f.target, f.ports, f.root)).toMatchObject({
      state: 'triage',
      reason: 'nonempty_held',
    });
    expect(f.ports.removeArtifacts).not.toHaveBeenCalled();
    expect(readFileSync(file, 'utf8')).toBe('compiled');
  });

  it.each(['.git', 'source.ts', 'late.js'])(
    'holds a leftover artifact folder containing %s',
    async (name) => {
      const f = fixture();
      const dir = join(f.target.path, 'coverage');
      mkdirSync(dir);
      const entry = join(dir, name);
      writeFileSync(entry, 'keep');
      const old = new Date(Date.parse(f.target.run_ended_at) - 1000);
      if (name !== 'late.js') utimesSync(entry, old, old);
      utimesSync(dir, old, old);
      await expect(
        hostPorts(null).removeArtifacts(
          f.target.path,
          ['coverage'],
          f.root,
          false,
          f.target.run_ended_at,
        ),
      ).rejects.toThrow();
      expect(existsSync(entry)).toBe(true);
    },
  );

  it('keeps private dist content even below a package.json ancestor', async () => {
    const f = fixture();
    f.worker.terminalResource.releaseState = 'released';
    f.setRemoved();
    const pkg = join(f.target.path, 'dist', 'pkg');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{}');
    const privateFile = join(pkg, 'private.txt');
    writeFileSync(privateFile, 'keep');
    const host = hostPorts(null);
    f.ports.folder.mockImplementation(host.folder);
    f.ports.artifactDirs.mockImplementation(host.artifactDirs);
    expect(await cleanup(f.target, f.ports, f.root)).toMatchObject({
      state: 'triage',
      reason: 'nonempty_held',
    });
    expect(existsSync(privateFile)).toBe(true);
  });

  it('holds a partial artifact deletion before removing a registered worktree', async () => {
    const f = fixture();
    f.tree.artifactDirs = ['node_modules'];
    f.ports.removeArtifacts.mockRejectedValue(new Error('locked'));
    expect(await cleanup(f.target, f.ports, f.root)).toMatchObject({
      state: 'triage',
      reason: 'artifact_removal_failed',
      actions: ['worker_released'],
    });
    expect(f.ports.remove).not.toHaveBeenCalled();
  });

  it('refuses paths outside the configured root', async () => {
    const f = fixture();
    expect(await cleanup({ ...f.target, path: join(tmpdir(), 'other') }, f.ports, f.root)).toEqual({
      state: 'triage',
      reason: 'outside_worktree_root',
    });
    expect(f.ports.worker).not.toHaveBeenCalled();
  });

  it.each([[[]], [['ctx_other', 'ctx_synthetic']]])(
    'holds an unbound run with %j candidates',
    async (ids) => {
      const f = fixture();
      const target = { ...f.target, dispatch_id: null };
      f.ports.workers.mockResolvedValue(
        ids.map((dispatchId) => ({
          dispatchId,
          workspace: `repo::${f.target.path}`,
          host: 'local',
        })),
      );
      const result = await collect(
        { settings: { targets: [target] } },
        { root: f.root, ports: f.ports },
      );
      expect(result.records[0]).toMatchObject({
        state: 'triage',
        reason: 'legacy_target_changed',
        candidate_count: 0,
      });
      expect(f.ports.worker).not.toHaveBeenCalled();
      expect(f.ports.workers).not.toHaveBeenCalled();
    },
  );

  it('never promotes a unique workspace path match to cleanup authority', async () => {
    const f = fixture();
    const target = { ...f.target, dispatch_id: null };
    f.ports.current.mockResolvedValue(target as unknown as typeof f.target);
    f.ports.workers.mockResolvedValue([
      {
        dispatchId: f.target.dispatch_id,
        workspace: `repo::${f.target.path}`,
        host: 'local',
      },
    ]);
    const result = await collect(
      { settings: { targets: [target] } },
      { root: f.root, ports: f.ports },
    );
    expect(result.records[0]).toMatchObject({
      state: 'triage',
      reason: 'legacy_folder_not_absent',
      resolution: 'none',
      dispatch_id: null,
      candidate_count: 0,
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.workers).not.toHaveBeenCalled();
  });
});

describe('DKT-208 worktrees without a resolvable upstream', () => {
  const upstreamCases = ['unset', 'gone', 'detached'] as const;
  const safetyCases = [
    { name: 'merged and clean', merged: true, dirty: false, reason: null },
    { name: 'unmerged', merged: false, dirty: false, reason: 'unknown_worktree' },
    { name: 'dirty', merged: true, dirty: true, reason: 'unknown_worktree' },
    { name: 'stale origin ref', merged: false, dirty: false, reason: 'unknown_worktree' },
    { name: 'missing origin ref', merged: false, dirty: false, reason: 'unknown_worktree' },
  ] as const;

  it.each(
    upstreamCases.flatMap((upstream) =>
      safetyCases.flatMap((safety) =>
        (['legacy', 'register'] as const).map((path) => [upstream, safety, path] as const),
      ),
    ),
  )('%s upstream, %s, %s path preserves the worktree proof', async (upstream, safety, path) => {
    const f = registeredFixture();
    const gitCalls: string[][] = [];
    const fakeGit = vi.fn(async (_exe: string, args: string[]) => {
      gitCalls.push(args);
      if (args.includes('list')) {
        const branch = upstream === 'detached' ? 'detached' : 'branch refs/heads/test';
        return `worktree ${f.target.path}\nHEAD ${'a'.repeat(40)}\n${branch}\n\n`;
      }
      if (args.includes('status')) return safety.dirty ? ' M source.ts\n' : '';
      if (args.includes('@{upstream}..HEAD')) throw new Error(`upstream ${upstream}`);
      if (args.includes('rev-parse')) throw new Error(`upstream ${upstream}`);
      if (args.includes('reflog')) return `${'a'.repeat(40)}\n`;
      if (args.includes('rev-list')) return '0\n';
      if (args.includes('merge-base') && !safety.merged) {
        if (safety.name === 'missing origin ref')
          throw Object.assign(new Error('remote main ref does not exist'), { code: 128 });
        if (safety.name === 'stale origin ref')
          throw Object.assign(new Error('remote main ref is behind HEAD'), { code: 1 });
        throw Object.assign(new Error('HEAD diverges from remote main'), { code: 1 });
      }
      return '';
    });
    const host = hostPorts('orca', undefined, fakeGit, 'git');
    let removed = false;
    f.ports.tree.mockImplementation(async () =>
      removed ? { registered: false } : host.tree(f.target),
    );
    f.ports.remove.mockImplementation(async () => {
      removed = true;
      f.setRemoved();
    });
    const run = () =>
      path === 'register'
        ? pruneRegistered(
            f.registerTree,
            [f.registerTree, f.registerWorker],
            f.ports,
            f.root,
            f.docket,
            new AbortController().signal,
          )
        : cleanup(f.target, f.ports, f.root);
    const result = await run();
    if (safety.reason) {
      expect(result).toMatchObject({ state: 'triage', reason: safety.reason });
      expect(f.ports.release).not.toHaveBeenCalled();
      expect(f.ports.remove).not.toHaveBeenCalled();
    } else {
      expect(result).toMatchObject({ state: 'clean' });
      expect(f.ports.remove).toHaveBeenCalledOnce();
      await run();
      expect(f.ports.remove).toHaveBeenCalledOnce();
    }
    expect(gitCalls.some((args) => args.includes('merge-base'))).toBe(true);
  });

  it.each(['legacy', 'register'] as const)(
    '%s path holds a rev-list failure when upstream still resolves',
    async (path) => {
      const f = registeredFixture();
      const fakeGit = vi.fn(async (_exe: string, args: string[]) => {
        if (args.includes('list'))
          return `worktree ${f.target.path}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/test\n\n`;
        if (args.includes('@{upstream}..HEAD')) throw new Error('rev-list timeout');
        if (args.includes('rev-parse')) return 'origin/test\n';
        return '';
      });
      f.ports.tree.mockImplementation(async () =>
        hostPorts('orca', undefined, fakeGit, 'git').tree(f.target),
      );
      const result =
        path === 'register'
          ? await pruneRegistered(
              f.registerTree,
              [f.registerTree, f.registerWorker],
              f.ports,
              f.root,
              f.docket,
              new AbortController().signal,
            )
          : await cleanup(f.target, f.ports, f.root);
      expect(result).toMatchObject({ state: 'triage', reason: 'unknown_worktree' });
      expect(f.ports.remove).not.toHaveBeenCalled();
    },
  );

  it('ignores a local origin/main name when the remote main ref cannot prove ancestry', async () => {
    const f = fixture();
    const calls: string[][] = [];
    const fakeGit = vi.fn(async (_exe: string, args: string[]) => {
      calls.push(args);
      if (args.includes('list'))
        return `worktree ${f.target.path}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/test\n\n`;
      if (args.includes('@{upstream}..HEAD') || args.includes('rev-parse'))
        throw new Error('no upstream');
      if (args.includes('merge-base') && args.includes('refs/remotes/origin/main'))
        throw new Error('remote main is behind HEAD');
      return '';
    });
    const tree = await hostPorts('orca', undefined, fakeGit, 'git').tree(f.target);
    expect(tree).toMatchObject({ merged: false, unpushed: null });
    expect(calls).toContainEqual(
      expect.arrayContaining(['merge-base', '--is-ancestor', 'HEAD', 'refs/remotes/origin/main']),
    );
  });

  it('holds a reflog-only commit that would be lost with detached HEAD', async () => {
    const f = fixture();
    const calls: string[][] = [];
    const fakeGit = vi.fn(async (_exe: string, args: string[]) => {
      calls.push(args);
      if (args.includes('list'))
        return `worktree ${f.target.path}\nHEAD ${'a'.repeat(40)}\ndetached\n\n`;
      if (args.includes('@{upstream}..HEAD') || args.includes('rev-parse'))
        throw new Error('detached');
      if (args.includes('reflog')) return `${'a'.repeat(40)}\n${'b'.repeat(40)}\n`;
      if (args.includes('rev-list')) return '1\n';
      return '';
    });
    const tree = await hostPorts('orca', undefined, fakeGit, 'git').tree(f.target);
    expect(tree).toMatchObject({ merged: true, unpushed: null });
    expect(calls).toContainEqual(
      expect.arrayContaining(['rev-list', '--count', 'refs/remotes/origin/main']),
    );
  });

  it('holds ignored files outside known artifact directories', async () => {
    const f = fixture();
    const fakeGit = vi.fn(async (_exe: string, args: string[]) => {
      if (args.includes('list'))
        return `worktree ${f.target.path}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/test\n\n`;
      if (args.includes('--ignored')) return 'private/secret.txt\0';
      if (args.includes('@{upstream}..HEAD') || args.includes('rev-parse'))
        throw new Error('no upstream');
      return '';
    });
    const host = hostPorts('orca', undefined, fakeGit, 'git');
    const tree = await host.tree(f.target);
    expect(tree).toMatchObject({ dirty: 1, unpushed: null });
    f.ports.tree.mockImplementation(async () => host.tree(f.target));
    expect(await cleanup(f.target, f.ports, f.root)).toMatchObject({ state: 'triage' });
    expect(f.ports.remove).not.toHaveBeenCalled();
  });
});
