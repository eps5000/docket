import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const managed = await import(
  /* @vite-ignore */ pathToFileURL(join(process.cwd(), '..', 'web', 'e2e', 'managed-resources.mjs'))
    .href
);
const source = await import(
  /* @vite-ignore */ pathToFileURL(
    join(process.cwd(), '..', 'tools', 'docket-sync', 'sources', 'resource-register.mjs'),
  ).href
);
const cleanup: string[] = [];
const originalHome = process.env.DOCKET_E2E_REGISTER_HOME;
const originalItem = process.env.DOCKET_E2E_ITEM_ID;
const originalRun = process.env.DOCKET_E2E_RUN_ID;
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (originalHome === undefined) delete process.env.DOCKET_E2E_REGISTER_HOME;
  else process.env.DOCKET_E2E_REGISTER_HOME = originalHome;
  if (originalItem === undefined) delete process.env.DOCKET_E2E_ITEM_ID;
  else process.env.DOCKET_E2E_ITEM_ID = originalItem;
  if (originalRun === undefined) delete process.env.DOCKET_E2E_RUN_ID;
  else process.env.DOCKET_E2E_RUN_ID = originalRun;
});

const boot = 'boot_12345678';
const parent = { pid: 51, created_at: '2026-12-02T12:00:00.000Z', boot };
const child = {
  pid: 52,
  created_at: '2026-12-02T12:00:01.000Z',
  parent_pid: parent.pid,
  parent_created_at: parent.created_at,
  boot,
};
const listener = { pid: child.pid, port: 5179, address: '127.0.0.1' };

async function fixture() {
  const host = {
    pid: child.pid,
    port: listener.port,
    parentPid: parent.pid,
    parentCreatedAt: parent.created_at,
    processCreatedAt: child.created_at,
    boot,
    probeProcess: async () => ({ state: 'live', value: child }),
  };
  const processIdentity = managed.verifyProcess(child, { intent: { host_id: 'local' }, host });
  const portIdentity = await managed.verifyPort(listener, { intent: { host_id: 'local' }, host });
  const owner = { item_id: 'DKT-196', run_id: 'run_12345678' };
  const key = 'req_12345678';
  const state = {
    key,
    owner,
    pid: child.pid,
    port: listener.port,
    parent,
    process_identity: processIdentity,
    process_resource_id: 'rrg_process',
    port_resource_id: 'rrg_port',
  };
  const rows = [
    {
      id: 'rrg_process',
      ...owner,
      state: 'active',
      custody: 'exact',
      kind: 'process',
      identity: processIdentity,
    },
    {
      id: 'rrg_port',
      ...owner,
      state: 'active',
      custody: 'exact',
      kind: 'port',
      identity: portIdentity,
    },
  ];
  const calls = {
    stop: [] as number[],
    release: [] as string[],
    outcome: [] as string[],
    coverage: [] as string[],
  };
  const docket = {
    hostList: async () => ({ rows, next_cursor: null }),
    hostRelease: async (id: string) => {
      calls.release.push(id);
      return { state: 'released' };
    },
    hostOutcome: async (id: string) => {
      calls.outcome.push(id);
      return { state: 'unknown' };
    },
    hostCoverage: async (body: { kind: string }) => {
      calls.coverage.push(body.kind);
    },
  };
  return { host, state, rows, calls, docket };
}

it('stages the process before spawn, then verifies process and listener through one capture path', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'dkt196-host-'));
  cleanup.push(folder);
  process.env.DOCKET_E2E_REGISTER_HOME = folder;
  process.env.DOCKET_E2E_ITEM_ID = 'DKT-196';
  process.env.DOCKET_E2E_RUN_ID = 'run_12345678';
  const events: string[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  const docket = {
    intent: async (body: { kind: string; request_key: string }) => {
      events.push(`intent:${body.kind}`);
      const row = { id: `rrg_${body.kind}`, ...body, state: 'pending', custody: 'declared' };
      rows.set(body.kind, row);
      return { resource: row, created: true };
    },
    hostReceipt: async (_id: string, body: { identity: { kind: string } }) => {
      events.push(`receipt:${body.identity.kind}`);
      const row = rows.get(body.identity.kind)!;
      Object.assign(row, { state: 'active', custody: 'exact', identity: body.identity });
      return row;
    },
    hostCoverage: async () => {
      events.push('coverage');
    },
  };
  const inspectProcess = async (pid: number) => ({
    state: 'live',
    value:
      pid === process.pid
        ? { pid: process.pid, created_at: parent.created_at, boot }
        : { ...child, parent_pid: process.pid, parent_created_at: parent.created_at },
  });
  const key = 'req_kit_12345678';
  const started = await managed.startKitServer({
    key,
    port: listener.port,
    deps: { source, docket, ledger: new source.RequestLedger(folder) },
    inspectProcess,
    inspectListener: async () => ({ state: 'live', value: listener }),
    spawnVite: async () => {
      events.push('spawn');
      return { pid: child.pid };
    },
  });
  expect(started.pid).toBe(child.pid);
  expect(events).toEqual([
    'intent:process',
    'spawn',
    'receipt:process',
    'intent:port',
    'receipt:port',
  ]);
  expect(JSON.stringify([...rows.values()])).not.toMatch(
    /command|environment|raw_path|C:\\private/,
  );
});

it('creates a keyed Git fixture only after intent and releases its verified file incarnation', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'dkt196-folder-'));
  cleanup.push(folder);
  process.env.DOCKET_E2E_ITEM_ID = 'DKT-196';
  process.env.DOCKET_E2E_RUN_ID = 'run_12345678';
  const events: string[] = [];
  const rows: Record<string, unknown>[] = [];
  const docket = {
    intent: async (body: Record<string, unknown>) => {
      events.push('intent');
      const row = { id: 'rrg_folder', ...body, state: 'pending', custody: 'declared' };
      rows.push(row);
      return { resource: row, created: true };
    },
    hostReceipt: async (_id: string, body: { identity: Record<string, unknown> }) => {
      events.push('receipt');
      Object.assign(rows[0]!, { state: 'active', custody: 'exact', identity: body.identity });
      return rows[0];
    },
    hostRelease: async () => {
      events.push('release');
      return { state: 'released' };
    },
    hostCoverage: async () => {
      events.push('coverage');
    },
  };
  const fixture = await managed.hostFolder('docket-e2e-b42-', {
    deps: { source, docket, ledger: new source.RequestLedger(folder) },
  });
  expect(events).toEqual(['intent', 'receipt']);
  expect(rows[0]?.identity).toMatchObject({
    kind: 'temp_dir',
    host: 'local',
    root: 'e2e_host_git',
  });
  expect(rows[0]?.identity).not.toHaveProperty('path');
  await fixture.remove();
  expect(events).toEqual(['intent', 'receipt', 'release']);
});

it('keeps a Git fixture usable when the register is unreachable and publishes a held observation', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'dkt196-held-'));
  cleanup.push(folder);
  process.env.DOCKET_E2E_ITEM_ID = 'DKT-196';
  process.env.DOCKET_E2E_RUN_ID = 'run_12345678';
  const coverage: unknown[] = [];
  const docket = {
    intent: async () => {
      throw new Error('register unavailable');
    },
    hostCoverage: async (body: unknown) => {
      coverage.push(body);
    },
  };
  const fixture = await managed.hostFolder('docket-e2e-b76-', {
    deps: { source, docket, ledger: new source.RequestLedger(folder) },
  });
  expect(fixture.dir).toContain('fixture_req_');
  expect(coverage).toMatchObject([
    { kind: 'temp_dir', source: 'filesystem', complete: false, next_actor: 'producer' },
  ]);
  await fixture.remove();
});

it('proves listener ownership, stops only the recorded process, then releases port before process', async () => {
  const f = await fixture();
  let stopped = false;
  const result = await managed.settleKitServer(f.state, {
    docket: f.docket,
    inspectProcess: async (pid: number) =>
      pid === parent.pid
        ? { state: 'live', value: parent }
        : stopped
          ? { state: 'gone' }
          : { state: 'live', value: child },
    inspectListener: async () => (stopped ? { state: 'gone' } : { state: 'live', value: listener }),
    census: async () => [child],
    stop: async (row: { pid: number }) => {
      f.calls.stop.push(row.pid);
      stopped = true;
    },
    wait: async () => stopped,
  });
  expect(result).toBe('released');
  expect(f.calls).toEqual({
    stop: [child.pid],
    release: ['rrg_port', 'rrg_process'],
    outcome: [],
    coverage: [],
  });
});

it('holds a reused PID and makes no host mutation', async () => {
  const f = await fixture();
  const reused = { ...child, created_at: '2026-12-02T12:01:00.000Z' };
  expect(
    await managed.settleKitServer(f.state, {
      docket: f.docket,
      inspectProcess: async (pid: number) => ({
        state: 'live',
        value: pid === parent.pid ? parent : reused,
      }),
      inspectListener: async () => ({ state: 'live', value: listener }),
      stop: async () => {
        f.calls.stop.push(999);
      },
    }),
  ).toBe('held');
  expect(f.calls.stop).toEqual([]);
  expect(f.calls.release).toEqual([]);
  expect(f.calls.outcome).toEqual(['rrg_process', 'rrg_port']);
});

it('holds a listener that remains after stopping the verified process', async () => {
  const f = await fixture();
  let stopped = false;
  expect(
    await managed.settleKitServer(f.state, {
      docket: f.docket,
      inspectProcess: async (pid: number) =>
        pid === parent.pid
          ? { state: 'live', value: parent }
          : stopped
            ? { state: 'gone' }
            : { state: 'live', value: child },
      inspectListener: async () => ({ state: 'live', value: listener }),
      census: async () => [child],
      stop: async (row: { pid: number }) => {
        f.calls.stop.push(row.pid);
        stopped = true;
      },
      wait: async () => true,
    }),
  ).toBe('held');
  expect(f.calls.stop).toEqual([child.pid]);
  expect(f.calls.release).toEqual([]);
  expect(f.calls.coverage).toEqual(['process', 'port']);
});

it('holds unbound creation and rejects an unproven descendant', async () => {
  const f = await fixture();
  f.state.owner = null as never;
  expect(
    await managed.settleKitServer(f.state, {
      docket: f.docket,
      stop: async () => {
        f.calls.stop.push(999);
      },
    }),
  ).toBe('held');
  expect(f.calls.stop).toEqual([]);
  expect(
    managed.provenDescendants(child, [
      {
        pid: 60,
        parent_pid: child.pid,
        parent_created_at: '2020-01-01T00:00:00.000Z',
        created_at: '2026-12-02T12:00:02.000Z',
        boot,
      },
    ]),
  ).toEqual([]);
});

it('folder verifier rejects a changed file incarnation', async () => {
  const observation = {
    path: 'C:/safe/fixture_req_12345678_abc',
    nonce: 'fixture_req_12345678_abc',
    file_id: 'file_12345678',
  };
  const host = {
    hostId: 'local',
    inspectFolder: async () => ({ ...observation, file_id: 'file_other' }),
  };
  expect(
    await managed.verifyFolder(observation, {
      intent: { host_id: 'local', request_key: 'req_12345678' },
      host,
    }),
  ).toBeNull();
});
