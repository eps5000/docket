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
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tool = join(
  fileURLToPath(new URL('../../../tools/docket-sync/sources', import.meta.url)),
  'resource-cleanup.mjs',
);
const { cleanup, collect, decide, hostPorts, removeTreeNoFollow } = await import(
  /* @vite-ignore */ pathToFileURL(tool).href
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
      hostScope: { kind: 'local' },
    },
    projection: {
      id: target.dispatch_id,
      dispatchId: target.dispatch_id,
      runId: 'orc_run',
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
    workers: vi.fn(async () => [] as { dispatchId: string; workspace: string; host: string }[]),
    current: vi.fn(async () => target),
    worker: vi.fn(async () => worker),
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
  it('retires only an absent legacy folder and preserves a retained worker hold', async () => {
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
        reason: 'legacy_absent_retired',
        resources: expect.arrayContaining([
          expect.objectContaining({ kind: 'worker', state: 'present' }),
          expect.objectContaining({ kind: 'folder', state: 'absent' }),
        ]),
      }),
    ]);
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.remove).not.toHaveBeenCalled();
    expect(f.ports.rmdir).not.toHaveBeenCalled();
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
      reason: 'resource_identity_unknown',
    });
    f.ports.folder.mockReturnValue('absent');
    f.ports.current.mockResolvedValue({ ...f.target, closed_at: new Date().toISOString() });
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      state: 'triage',
      reason: 'custody_changed',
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
      reason: 'resource_identity_unknown',
    });
    expect(f.ports.release).not.toHaveBeenCalled();
    expect(f.ports.rmdir).not.toHaveBeenCalled();
  });

  it('keeps a legacy target visible when worker inventory is unavailable or ambiguous', async () => {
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
      reason: 'worker_inventory_unknown',
    });
    f.ports.workers.mockResolvedValueOnce([
      { dispatchId: 'ctx_one', host: 'local', workspace: `repo::${f.target.path}` },
      { dispatchId: 'ctx_two', host: 'local', workspace: `repo::${f.target.path}` },
    ]);
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      state: 'triage',
      reason: 'dispatch_ambiguous',
    });
    f.ports.workers.mockResolvedValueOnce([
      { dispatchId: 'ctx_unique', host: 'local', workspace: `repo::${f.target.path}` },
    ]);
    f.worker.dispatch.id = 'ctx_unique';
    f.worker.terminalResource.ownerDispatchId = 'ctx_unique';
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      dispatch_id: 'ctx_unique',
      resolution: 'workspace_unique',
      state: 'triage',
      reason: 'legacy_absent_retired',
    });
    f.ports.workers.mockResolvedValueOnce([]);
    expect((await collect(input, { ports: f.ports, root: f.root })).records[0]).toMatchObject({
      resolution: 'none',
      state: 'triage',
      reason: 'legacy_absent_retired',
    });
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
    expect(result.records[0]).toMatchObject({ state: 'triage', reason: 'unknown_host_state' });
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
          workers: [],
          scope: { source: 'all' },
          warnings: [],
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

  it('records candidate PID and start time as unknown without stopping it', async () => {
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
      expect.arrayContaining([
        { kind: 'process', name: f.target.path, state: 'unknown', pid: 1234, started_at },
      ]),
    );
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

  it.each([
    [[], 'dispatch_no_match', 0],
    [['ctx_other', 'ctx_synthetic'], 'dispatch_ambiguous', 2],
  ])('triages an unbound run with %j matching dispatches', async (ids, reason, count) => {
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
    expect(result.records[0]).toMatchObject({ state: 'triage', reason, candidate_count: count });
    expect(f.ports.worker).not.toHaveBeenCalled();
  });

  it('cleans an unbound run only after exactly one workspace match', async () => {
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
      state: 'clean',
      resolution: 'workspace_unique',
      dispatch_id: f.target.dispatch_id,
      candidate_count: 1,
    });
    expect(f.ports.release).toHaveBeenCalledOnce();
  });
});
