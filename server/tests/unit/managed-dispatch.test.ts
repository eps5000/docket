import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const root = join(process.cwd(), '..', 'tools', 'docket-sync');
const cli = await import(/* @vite-ignore */ pathToFileURL(join(root, 'managed-dispatch.mjs')).href);
const capture = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'sources', 'resource-register.mjs')).href
);
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function expectValidWorkerStart(args: string[]) {
  const selectors = ['--task', '--spec', '--spec-file'].filter((flag) => args.includes(flag));
  expect(selectors).toHaveLength(1);
  for (const flag of ['--environment', '--from', '--worktree', '--agent', selectors[0]!]) {
    const index = args.indexOf(flag);
    expect(index).toBeGreaterThan(-1);
    expect(args[index + 1]).toBeTruthy();
    expect(args[index + 1]).not.toMatch(/^--/);
  }
}

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'dkt204-'));
  folders.push(folder);
  const ledger = new capture.RequestLedger(join(folder, 'ledger'));
  const approvedRoot = process.platform === 'win32' ? 'C:/approved' : '/approved';
  const input = {
    itemId: 'DKT-204',
    runId: 'run_12345678',
    requestKey: 'req_12345678',
    repoId: 'repo_12345678',
    repoPath: `${approvedRoot}/repo`,
    root: approvedRoot,
    rootAlias: 'approved_1',
    from: 'orca_session_id:coordinator',
    task: 'task_12345678',
    agent: 'codex',
    briefFile: `${approvedRoot}/brief.md`,
    leaseSeconds: 3600,
  };
  const calls: string[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  let created = false;
  let started = false;
  let treeVisible = true;
  let workerVisible = true;
  const treePath = `${approvedRoot}/managed-req_12345678`;
  const tree = {
    hostId: 'local',
    repoId: input.repoId,
    path: treePath,
    displayName: 'managed-req_12345678',
    identity: { instanceId: 'instance_12345678', executionHostId: 'local' },
  };
  const workspace = `${input.repoId}::${treePath}`;
  const dispatch = { id: 'ctx_12345678', runId: 'orca_run_12345678', taskId: input.task };
  const orca = async (args: string[]) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'worktree' && args[1] === 'create') {
      expect(args).not.toContain('--agent');
      created = true;
      return { result: { worktree: tree } };
    }
    if (args[0] === 'worktree' && args[1] === 'show') {
      if (!created || !treeVisible)
        throw Object.assign(new Error('missing'), { code: 'selector_not_found' });
      return { result: { worktree: tree } };
    }
    if (args[0] === 'orchestration' && args[1] === 'worker-start') {
      expectValidWorkerStart(args);
      expect(created).toBe(true);
      expect(rows.get(input.requestKey)).toMatchObject({ state: 'active', custody: 'exact' });
      expect(args).toContain(`identity:wt2:local:${tree.identity.instanceId}`);
      started = true;
      return { result: { dispatch } };
    }
    if (args[0] === 'orchestration' && args[1] === 'worker-show') {
      if (!started || !workerVisible) throw new Error('missing');
      return {
        result: {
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
        },
      };
    }
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  const host = capture.createOrcaHost({
    root: input.root,
    rootAlias: input.rootAlias,
    repoPath: input.repoPath,
    repoId: input.repoId,
    orca,
    fs: { realpath: async (path: string) => path, linkCheck: async () => 'ok' },
    git: {
      read: async () => ({
        unknown: false,
        status: 0,
        stdout: `worktree ${treePath}\nHEAD abcdef\nbranch refs/heads/test\n`,
      }),
    },
  });
  const docket = {
    async intent(body: Record<string, unknown>) {
      calls.push(`intent ${body.kind}`);
      const old = rows.get(body.request_key as string);
      if (old) return { resource: old, created: false };
      const row = {
        ...body,
        id: `rrg_${rows.size + 12345678}`,
        state: 'pending',
        custody: 'declared',
      };
      rows.set(body.request_key as string, row);
      return { resource: row, created: true };
    },
    async hostReceipt(id: string, body: { identity: unknown }) {
      calls.push('hostReceipt');
      const row = [...rows.values()].find((value) => value.id === id)!;
      Object.assign(row, { state: 'active', custody: 'exact', identity: body.identity });
      return row;
    },
    async hostOutcome(id: string, body: { outcome: string }) {
      calls.push('hostOutcome');
      const row = [...rows.values()].find((value) => value.id === id)!;
      Object.assign(row, { state: body.outcome, custody: 'held' });
      return row;
    },
    async hostList() {
      return { rows: [...rows.values()] };
    },
  };
  const run = (override = {}, spec = 'Work DKT-204') =>
    cli.managedDispatch(
      { ...input, ...override },
      {
        docket,
        ledger,
        host,
        readSpec: async () => spec,
      },
    );
  return {
    folder,
    input,
    ledger,
    calls,
    rows,
    run,
    setTreeVisible: (value: boolean) => {
      treeVisible = value;
    },
    setPreexistingTree: () => {
      created = true;
    },
    setWorkerVisible: (value: boolean) => {
      workerVisible = value;
    },
  };
}

it('records exact before-use worktree custody before worker start and prints verified dispatch identity', async () => {
  const f = fixture();
  const result = await f.run();
  expect(result).toMatchObject({
    dispatch_id: 'ctx_12345678',
    orca_task: f.input.task,
    worktree_instance: 'instance_12345678',
  });
  const output: string[] = [];
  cli.printResult(result, (line: string) => output.push(line));
  expect(JSON.parse(output[0]!)).toEqual(result);
  expect(f.calls.indexOf('intent worktree')).toBeLessThan(f.calls.indexOf('worktree create'));
  expect(f.calls.indexOf('hostReceipt')).toBeLessThan(
    f.calls.indexOf('orchestration worker-start'),
  );
  expect(f.calls.indexOf('intent worker')).toBeLessThan(
    f.calls.indexOf('orchestration worker-start'),
  );
  expect([...f.rows.values()].map((row) => [row.kind, row.receipt_boundary, row.custody])).toEqual([
    ['worktree', 'before_use', 'exact'],
    ['worker', 'after_start', 'exact'],
  ]);
});

it('replays by exact read-back without a second create or start and rejects changed payload', async () => {
  const f = fixture();
  await f.run();
  await f.run();
  expect(f.calls.filter((name: string) => name === 'worktree create')).toHaveLength(1);
  expect(f.calls.filter((name: string) => name === 'orchestration worker-start')).toHaveLength(1);
  await expect(f.run({ task: 'task_87654321' })).rejects.toMatchObject({
    code: 'request_conflict',
  });
  await expect(f.run({ repoId: 'repo_87654321' })).rejects.toMatchObject({
    code: 'request_conflict',
  });
  await expect(f.run({}, 'Changed brief')).rejects.toMatchObject({
    code: 'request_conflict',
  });
  expect(f.calls.filter((name: string) => name === 'orchestration worker-start')).toHaveLength(1);
});

it('holds lost worktree identity before worker start and does not repeat creation', async () => {
  const f = fixture();
  f.setTreeVisible(false);
  await expect(f.run()).rejects.toMatchObject({ code: 'worktree_receipt_held' });
  await expect(f.run()).rejects.toMatchObject({ code: 'worktree_receipt_held' });
  expect(f.calls.filter((name: string) => name === 'worktree create')).toHaveLength(1);
  expect(f.calls).not.toContain('orchestration worker-start');
});

it('does not attach a preexisting Orca worktree with the requested name', async () => {
  const f = fixture();
  f.setPreexistingTree();
  await expect(f.run()).rejects.toMatchObject({ code: 'worktree_receipt_held' });
  expect(f.calls).not.toContain('worktree create');
  expect(f.calls).not.toContain('orchestration worker-start');
  expect([...f.rows.values()][0]).toMatchObject({ state: 'failed' });
});

it('holds an ambiguous worker read-back without a second worker start', async () => {
  const f = fixture();
  f.setWorkerVisible(false);
  await expect(f.run()).rejects.toMatchObject({ code: 'worker_receipt_held' });
  await expect(f.run()).rejects.toMatchObject({ code: 'worker_receipt_held' });
  expect(f.calls.filter((name: string) => name === 'orchestration worker-start')).toHaveLength(1);
});

it('holds a changed exact worktree identity on replay before another worker action', async () => {
  const f = fixture();
  await f.run();
  f.setTreeVisible(false);
  await expect(f.run()).rejects.toMatchObject({ code: 'worktree_identity_unknown' });
  expect(f.calls).toContain('hostOutcome');
  expect(f.calls.filter((name: string) => name === 'orchestration worker-start')).toHaveLength(1);
});

it('holds a lost local ledger rather than repeating worktree creation', async () => {
  const f = fixture();
  await f.run();
  rmSync(f.ledger.path(f.input.requestKey));
  await expect(f.run()).rejects.toMatchObject({ code: 'ledger_incomplete' });
  expect(f.calls.filter((name: string) => name === 'worktree create')).toHaveLength(1);
});

it('holds a lost manifest without weakening the request payload binding', async () => {
  const f = fixture();
  await f.run();
  const manifest = readdirSync(f.ledger.dir).find((name) => name.startsWith('manifest_'))!;
  rmSync(join(f.ledger.dir, manifest));
  await expect(f.run({ task: 'task_87654321' })).rejects.toMatchObject({
    code: 'ledger_incomplete',
  });
  expect(f.calls.filter((name: string) => name === 'worktree create')).toHaveLength(1);
  expect(f.calls.filter((name: string) => name === 'orchestration worker-start')).toHaveLength(1);
});

it('holds replay after losing the worker ledger without a second start', async () => {
  const f = fixture();
  await f.run();
  const worker = readdirSync(f.ledger.dir).find((name) => name.startsWith('worker_'))!;
  rmSync(join(f.ledger.dir, worker));
  await expect(f.run()).rejects.toMatchObject({ code: 'worker_identity_unknown' });
  expect(f.calls.filter((name: string) => name === 'orchestration worker-start')).toHaveLength(1);
  expect(f.calls).toContain('hostOutcome');
});

it('parses the documented host CLI arguments', () => {
  const f = fixture();
  const args = [
    '--item',
    f.input.itemId,
    '--run',
    f.input.runId,
    '--request-key',
    f.input.requestKey,
    '--repo-id',
    f.input.repoId,
    '--repo-path',
    f.input.repoPath,
    '--root',
    f.input.root,
    '--root-alias',
    f.input.rootAlias,
    '--from',
    f.input.from,
    '--task',
    f.input.task,
    '--agent',
    f.input.agent,
    '--brief-file',
    f.input.briefFile,
  ];
  expect(cli.parseArgs(args)).toEqual(f.input);
  expect(() => cli.parseArgs([...args, '--spec-file', f.input.briefFile])).toThrow();
  const bad = [...args];
  bad[bad.indexOf('--from') + 1] = '-other-flag';
  expect(() => cli.parseArgs(bad)).toThrow();
});

it('reports an explicit coverage hold and plain Orca fallback without claiming custody', () => {
  const f = fixture();
  expect(cli.capabilityFallback(f.input)).toMatchObject({
    coverage_hold: 'orca_dispatch_host_capability_absent',
    custody: 'held',
  });
  expect(cli.capabilityFallback(f.input).fallback).toContain('new-top-level');
  expectValidWorkerStart(cli.capabilityFallback(f.input).fallback.slice(1));
  expect(f.calls).toEqual([]);
  const args = [
    join(root, 'managed-dispatch.mjs'),
    '--item',
    f.input.itemId,
    '--run',
    f.input.runId,
    '--request-key',
    f.input.requestKey,
    '--repo-id',
    f.input.repoId,
    '--repo-path',
    f.input.repoPath,
    '--root',
    f.input.root,
    '--root-alias',
    f.input.rootAlias,
    '--from',
    f.input.from,
    '--task',
    f.input.task,
    '--agent',
    f.input.agent,
    '--brief-file',
    f.input.briefFile,
  ];
  const invalid = spawnSync(process.execPath, [...args, '--spec-file', f.input.briefFile], {
    encoding: 'utf8',
    env: { ...process.env, DOCKET_SYNC_HOST_KEY_FILE: join(f.ledger.dir, 'missing-key') },
  });
  expect(invalid.status).toBe(2);
  expect(f.calls).toEqual([]);
  const command = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, DOCKET_SYNC_HOST_KEY_FILE: join(f.ledger.dir, 'missing-key') },
  });
  expect(command.status).toBe(3);
  expect(JSON.parse(command.stdout)).toMatchObject({
    coverage_hold: 'orca_dispatch_host_capability_absent',
    custody: 'held',
  });
  const key = join(f.folder, 'host-capability');
  writeFileSync(key, 'fake-capability-for-tests-only-1234567890');
  const missingHome = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, DOCKET_SYNC_HOST_KEY_FILE: key, DOCKET_SYNC_HOME: '' },
  });
  expect(missingHome.status).toBe(3);
  expect(JSON.parse(missingHome.stdout).coverage_hold).toBe(
    'orca_dispatch_ledger_home_unavailable',
  );
  const missingOrca = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: {
      ...process.env,
      DOCKET_SYNC_HOST_KEY_FILE: key,
      DOCKET_SYNC_HOME: f.folder,
      DOCKET_SYNC_ORCA: join(f.folder, 'missing-orca'),
    },
  });
  expect(missingOrca.status).toBe(3);
  expect(JSON.parse(missingOrca.stdout).coverage_hold).toBe('orca_dispatch_orca_unavailable');
  expect(f.calls).toEqual([]);
});
