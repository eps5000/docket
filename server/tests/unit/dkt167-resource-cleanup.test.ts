/** Host cleanup with synthetic Orca, git and process inventories. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tool = join(
  fileURLToPath(new URL('../../../tools/docket-sync/sources', import.meta.url)),
  'resource-cleanup.mjs',
);
const { cleanup, decide, hostPorts } = await import(/* @vite-ignore */ pathToFileURL(tool).href);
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
  };
  let removed = false;
  const ports = {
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
    processes: vi.fn(async () => ({ read: true, count: 0 })),
    release: vi.fn(async () => {
      worker.terminalResource.releaseState = 'released';
    }),
    remove: vi.fn(async () => {
      removed = true;
    }),
    folder: vi.fn((): 'absent' | 'nonempty' | 'empty' => (removed ? 'absent' : 'nonempty')),
    rmdir: vi.fn(async () => {}),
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

  it('releases the exact settled worker and removes a clean merged worktree', async () => {
    const f = fixture();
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
      reason: 'leftover_folder_has_files',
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

  it('refuses paths outside the configured root', async () => {
    const f = fixture();
    expect(await cleanup({ ...f.target, path: join(tmpdir(), 'other') }, f.ports, f.root)).toEqual({
      state: 'triage',
      reason: 'outside_worktree_root',
    });
    expect(f.ports.worker).not.toHaveBeenCalled();
  });
});
