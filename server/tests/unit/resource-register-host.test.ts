import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const source = await import(
  /* @vite-ignore */ pathToFileURL(
    join(process.cwd(), '..', 'tools', 'docket-sync', 'sources', 'resource-register.mjs'),
  ).href
);
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'dkt175-'));
  folders.push(folder);
  const ledger = new source.RequestLedger(join(folder, 'ledger'));
  const intent = {
    request_key: 'request_host_12345678',
    item_id: 'RCP-1',
    run_id: 'run_12345678',
    kind: 'worktree',
    host_id: 'host_1',
    lease_seconds: 3600,
  };
  const row = { id: 'rrg_1', ...intent, state: 'pending', custody: 'declared' };
  const calls = { action: 0, receipt: 0, outcome: 0 };
  let staged = false;
  const docket = {
    async intent() {
      const created = !staged;
      staged = true;
      return { resource: row, created };
    },
    async hostReceipt(_id: string, body: unknown) {
      calls.receipt++;
      Object.assign(row, {
        state: 'active',
        custody: 'exact',
        identity: (body as { identity: unknown }).identity,
      });
      return row;
    },
    async hostOutcome(_id: string, body: unknown) {
      calls.outcome++;
      Object.assign(row, { state: (body as { outcome: string }).outcome, custody: 'held' });
      return row;
    },
  };
  const host = { isAuthorized: () => true, protectedContainer: () => false };
  const identity = {
    kind: 'worktree',
    host: 'host_1',
    instance: 'instance_1',
    repo: { repo_id: 'repo_1', root: 'approved', relative_path: 'repo' },
    worktree: { root: 'approved', relative_path: 'tree' },
  };
  return { ledger, intent, row, calls, docket, host, identity };
}

it('stages one intent before the action, binds one verified receipt, and never repeats creation', async () => {
  const f = fixture();
  const run = () =>
    source.captureManaged({
      docket: f.docket,
      ledger: f.ledger,
      host: f.host,
      intent: f.intent,
      action: async () => {
        f.calls.action++;
        return { request_id: 'request_orca_1' };
      },
      inspect: async () => ({ ok: true }),
      verify: async () => f.identity,
    });
  expect((await run()).custody).toBe('exact');
  expect((await run()).custody).toBe('exact');
  expect(f.calls).toEqual({ action: 1, receipt: 1, outcome: 0 });
});

it('holds an ambiguous lost receipt, then reads the same request without another action', async () => {
  const f = fixture();
  let found = false;
  const run = () =>
    source.captureManaged({
      docket: f.docket,
      ledger: f.ledger,
      host: f.host,
      intent: f.intent,
      action: async () => {
        f.calls.action++;
        throw new Error('lost response');
      },
      inspect: async () => (found ? { ok: true } : null),
      verify: async () => f.identity,
    });
  expect((await run()).state).toBe('unknown');
  found = true;
  expect((await run()).custody).toBe('exact');
  expect(f.calls).toEqual({ action: 1, receipt: 1, outcome: 1 });
});

it('does not repeat a host action when its local ledger is lost', async () => {
  const f = fixture();
  const args = {
    docket: f.docket,
    ledger: f.ledger,
    host: f.host,
    intent: f.intent,
    action: async () => {
      f.calls.action++;
    },
    inspect: async () => null,
    verify: async () => null,
  };
  expect((await source.captureManaged(args)).state).toBe('unknown');
  rmSync(f.ledger.dir, { recursive: true });
  expect((await source.captureManaged(args)).state).toBe('unknown');
  expect(f.calls.action).toBe(1);
});

it('reads a lost Orca worker receipt by the same request before inspecting its dispatch', async () => {
  const calls: string[] = [];
  const host = source.createOrcaHost({
    repoPath: 'C:/approved/repo',
    orca: async (args: string[]) => {
      calls.push(args[1] ?? '');
      return args[1] === 'request-show'
        ? { result: { state: 'completed', receipt: { dispatch: { id: 'ctx_12345678' } } } }
        : { result: { dispatch: { id: 'ctx_12345678' } } };
    },
  });
  expect(
    (await host.inspectWorker('request_host_12345678', { request_id: 'req_12345678' })).result
      .dispatch.id,
  ).toBe('ctx_12345678');
  expect(calls).toEqual(['request-show', 'worker-show']);
});

it('makes zero host mutations when authority or a protected identity is unknown', async () => {
  const f = fixture();
  let actions = 0;
  const args = {
    docket: f.docket,
    ledger: f.ledger,
    host: { ...f.host, isAuthorized: () => false },
    intent: f.intent,
    action: async () => {
      actions++;
    },
    inspect: async () => null,
    verify: async () => null,
  };
  await expect(source.captureManaged(args)).rejects.toMatchObject({ code: 'host_not_authorized' });
  await expect(
    source.captureManaged({
      ...args,
      host: { ...f.host, protectedContainer: () => true },
      intent: { ...f.intent, kind: 'container' },
    }),
  ).rejects.toMatchObject({ code: 'protected_identity' });
  expect(actions).toBe(0);
});

it.each(['process', 'port', 'temp_dir'])(
  'captures one host-verified %s receipt and rechecks the incarnation on replay',
  async (kind) => {
    const f = fixture();
    f.row.kind = kind;
    let actions = 0;
    const identity =
      kind === 'process'
        ? {
            kind,
            host: 'host_1',
            boot: 'boot_1',
            pid: 123,
            created_at: new Date(0).toISOString(),
            parent: 'parent_1',
          }
        : kind === 'port'
          ? {
              kind,
              host: 'host_1',
              boot: 'boot_1',
              protocol: 'tcp',
              address: '127.0.0.1',
              port: 5179,
              process: 'process_1',
            }
          : { kind, host: 'host_1', root: 'e2e_git', nonce: 'fixture_1', file_id: 'file_1' };
    let observed: unknown = identity;
    const run = () =>
      source.captureManaged({
        docket: f.docket,
        ledger: f.ledger,
        host: f.host,
        intent: { ...f.intent, kind },
        action: async () => {
          actions++;
          return { request_id: 'host_action_1' };
        },
        inspect: async () => observed,
        verify: async (value: unknown) => value,
      });
    expect((await run()).custody).toBe('exact');
    expect((await run()).custody).toBe('exact');
    expect(actions).toBe(1);
    expect(f.calls.receipt).toBe(1);
    observed = { ...identity, host: 'other_host' };
    expect((await run()).state).toBe('unknown');
    expect(f.calls.outcome).toBe(1);
  },
);

it('fails closed before container creation without a protected-identity or host-authority check', async () => {
  const f = fixture();
  let actions = 0;
  const args = {
    docket: f.docket,
    ledger: f.ledger,
    intent: { ...f.intent, kind: 'container' },
    action: async () => {
      actions++;
    },
    inspect: async () => null,
    verify: async () => null,
  };
  await expect(
    source.captureManaged({ ...args, host: { isAuthorized: () => true } }),
  ).rejects.toMatchObject({ code: 'protected_identity' });
  await expect(
    source.captureManaged({ ...args, host: { ...f.host, isAuthorized: () => false } }),
  ).rejects.toMatchObject({
    code: 'host_not_authorized',
  });
  expect(actions).toBe(0);
});

it('refuses to start an Orca worker without an exact worktree from the same run', async () => {
  const f = fixture();
  let started = 0;
  const host = {
    ...f.host,
    repoId: 'repo_1',
    startWorker: async () => {
      started++;
    },
  };
  const intent = { ...f.intent, kind: 'worker' };
  await expect(
    source.captureOrcaWorker({
      docket: {
        ...f.docket,
        hostList: async () => ({
          rows: [{ id: 'rrg_worktree', kind: 'worktree', custody: 'held' }],
        }),
      },
      ledger: f.ledger,
      host,
      intent,
      start: { worktree: 'wt2:host_1:instance_1' },
      worktreeResourceId: 'rrg_worktree',
    }),
  ).rejects.toMatchObject({ code: 'worktree_custody_unknown' });
  expect(started).toBe(0);
});

it('holds a worker read-back from a different worktree instance', async () => {
  const f = fixture();
  let started = 0;
  const workspace = 'repo_1::C:/approved/tree';
  const dispatch = { id: 'ctx_12345678', runId: 'orca_run_1', taskId: 'task_12345678' };
  const host = {
    ...f.host,
    root: 'C:/approved',
    repoPath: 'C:/approved/repo',
    rootAlias: 'approved',
    repoId: 'repo_1',
    fs: { linkCheck: async () => 'ok', realpath: async (path: string) => path },
    gitWorktreeContains: async () => true,
    showWorktree: async () => ({
      hostId: 'host_1',
      repoId: 'repo_1',
      identity: { instanceId: 'instance_2', executionHostId: 'host_1' },
    }),
    startWorker: async () => {
      started++;
      return { dispatch_id: dispatch.id };
    },
    inspectWorker: async () => ({
      dispatch,
      projection: {
        id: dispatch.id,
        dispatchId: dispatch.id,
        runId: dispatch.runId,
        taskId: dispatch.taskId,
        workspace: { id: workspace },
        host: { id: 'host_1' },
      },
      worker: { dispatchId: dispatch.id, worktreeId: workspace },
    }),
  };
  const intent = { ...f.intent, kind: 'worker' };
  const docket = {
    ...f.docket,
    intent: async () => ({ resource: { ...f.row, kind: 'worker' }, created: true }),
    hostList: async () => ({
      rows: [
        {
          id: 'rrg_worktree',
          kind: 'worktree',
          state: 'active',
          custody: 'exact',
          item_id: intent.item_id,
          run_id: intent.run_id,
          identity: {
            host: 'host_1',
            instance: 'instance_1',
            repo: { repo_id: 'repo_1', root: 'approved' },
            worktree: { root: 'approved' },
          },
        },
      ],
    }),
  };
  const result = await source.captureOrcaWorker({
    docket,
    ledger: f.ledger,
    host,
    intent,
    start: { worktree: 'wt2:host_1:instance_1', task: dispatch.taskId },
    worktreeResourceId: 'rrg_worktree',
  });
  expect(result.state).toBe('unknown');
  expect(started).toBe(1);
  expect(f.calls.receipt).toBe(0);
});

it('requires an Orca instance, repo identity, confined roots, and git membership', async () => {
  const fs = { linkCheck: async () => 'ok', realpath: async (path: string) => path };
  const host = {
    root: 'C:/approved',
    repoPath: 'C:/approved/task-lite/hydra',
    rootAlias: 'approved',
    repoId: 'repo_1',
    requestName: () => 'managed-request',
    gitWorktreeContains: async () => true,
    fs,
  };
  const intent = { host_id: 'local', request_key: 'request_host_1' };
  const tree = {
    hostId: 'local',
    repoId: 'repo_1',
    displayName: 'managed-request',
    identity: { instanceId: 'instance_1', executionHostId: 'local' },
    path: 'C:/approved/task-lite/tree',
    isMainWorktree: false,
  };
  expect((await source.verifyWorktree({ worktree: tree }, { intent, host })).instance).toBe(
    'instance_1',
  );
  expect(
    await source.verifyWorktree({ worktree: { ...tree, repoId: 'other' } }, { intent, host }),
  ).toBeNull();
  expect(
    await source.verifyWorktree(
      { worktree: { ...tree, path: 'C:/outside/tree' } },
      { intent, host },
    ),
  ).toBeNull();
  expect(
    await source.verifyWorktree(
      { worktree: tree },
      {
        intent,
        host: {
          ...host,
          fs: {
            ...fs,
            linkCheck: async (path: string) => (path.endsWith('/tree') ? 'link' : 'ok'),
          },
        },
      },
    ),
  ).toBeNull();
});

it('holds a worker whose Orca worktree belongs to another host', async () => {
  const host = {
    root: 'C:/approved',
    repoPath: 'C:/approved/repo',
    rootAlias: 'approved',
    repoId: 'repo_1',
    fs: { linkCheck: async () => 'ok', realpath: async (path: string) => path },
    gitWorktreeContains: async () => true,
    showWorktree: async () => ({
      hostId: 'remote',
      repoId: 'repo_1',
      identity: { instanceId: 'instance_1', executionHostId: 'remote' },
    }),
  };
  const dispatch = { id: 'ctx_12345678', runId: 'orca_run_1', taskId: 'task_12345678' };
  const workspace = 'repo_1::C:/approved/tree';
  const observation = {
    dispatch,
    projection: {
      id: dispatch.id,
      dispatchId: dispatch.id,
      runId: dispatch.runId,
      taskId: dispatch.taskId,
      workspace: { id: workspace },
      host: { id: 'local' },
    },
    worker: { dispatchId: dispatch.id, worktreeId: workspace },
  };
  expect(await source.verifyWorker(observation, { intent: { host_id: 'local' }, host })).toBeNull();
  const local = {
    ...host,
    showWorktree: async () => ({
      hostId: 'local',
      repoId: 'repo_1',
      identity: { instanceId: 'instance_1', executionHostId: 'local' },
    }),
  };
  expect(
    (await source.verifyWorker(observation, { intent: { host_id: 'local' }, host: local }))
      ?.dispatch,
  ).toBe(dispatch.id);
});

it('publishes bounded held coverage for every kind without a host action', async () => {
  const sent: unknown[] = [];
  const result = await source.collect(
    {
      docket: {
        hostCoverage: async (row: unknown) => {
          sent.push(row);
        },
      },
      state: {},
      signal: undefined,
    },
    {
      inventory: async (kind: string) =>
        kind === 'worktree' ? { complete: true, unmatched_count: 2 } : null,
    },
  );
  expect(sent).toHaveLength(6);
  expect(sent[0]).toMatchObject({
    kind: 'worktree',
    source: 'orca',
    complete: true,
    unmatched_count: 2,
  });
  expect(result.state.held).toBe(6);
  expect(JSON.stringify(sent)).not.toMatch(/C:\\|command|title|prompt|environment/);
});

it('counts unmatched Orca incarnations without assigning them from workspace paths', async () => {
  const root = 'C:/approved';
  const docket = {
    hostList: async () => ({
      rows: [
        {
          id: 'rrg_1',
          kind: 'worktree',
          state: 'active',
          custody: 'exact',
          identity: { host: 'local', instance: 'instance_1', repo: { repo_id: 'repo_1' } },
        },
        {
          id: 'rrg_2',
          kind: 'worker',
          state: 'active',
          custody: 'exact',
          identity: { dispatch: 'ctx_owned' },
        },
      ],
      next_cursor: null,
    }),
  };
  const common = { root, linkCheck: async () => 'ok', confined: async () => 'task-lite/tree' };
  const trees = await source.inventoryWorktrees(
    { docket },
    {
      ...common,
      orcaList: async () => ({
        ok: true,
        result: {
          worktrees: [
            {
              hostId: 'local',
              repoId: 'repo_1',
              path: 'C:/approved/task-lite/one',
              identity: { instanceId: 'instance_1' },
            },
            {
              hostId: 'local',
              repoId: 'repo_1',
              path: 'C:/approved/task-lite/two',
              identity: { instanceId: 'instance_2' },
            },
          ],
          truncated: false,
          hostScope: { omittedHostIds: [] },
        },
      }),
    },
  );
  expect(trees).toEqual({ complete: true, unmatched_count: 1 });
  const outside = await source.inventoryWorktrees(
    { docket },
    {
      ...common,
      orcaList: async () => ({
        ok: true,
        result: {
          worktrees: [
            {
              hostId: 'local',
              repoId: 'repo_1',
              path: 'C:/other/tree',
              identity: { instanceId: 'instance_3' },
            },
          ],
          truncated: false,
          hostScope: { omittedHostIds: [] },
        },
      }),
    },
  );
  expect(outside).toEqual({ complete: false, unmatched_count: 0 });
  const workers = await source.inventoryWorkers(
    { docket },
    {
      ...common,
      orcaList: async (args: string[]) => ({
        ok: true,
        result: {
          scope: { source: 'all' },
          workers: args.includes('active')
            ? [
                {
                  host: 'local',
                  workspace: 'repo_1::C:/approved/task-lite/one',
                  dispatchId: 'ctx_owned',
                },
                {
                  host: 'local',
                  workspace: 'repo_1::C:/approved/task-lite/two',
                  dispatchId: 'ctx_unknown',
                },
              ]
            : [],
          nextCursor: null,
        },
      }),
    },
  );
  expect(workers).toEqual({ complete: true, unmatched_count: 1 });
  const outsideWorker = await source.inventoryWorkers(
    { docket },
    {
      ...common,
      orcaList: async () => ({
        ok: true,
        result: {
          scope: { source: 'all' },
          workers: [{ host: 'local', workspace: 'repo_1::C:/other/tree', dispatchId: 'ctx_other' }],
          nextCursor: null,
        },
      }),
    },
  );
  expect(outsideWorker).toEqual({ complete: false, unmatched_count: 0 });
});
