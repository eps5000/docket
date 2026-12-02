/** Ticket-run e2e host resources. All exact receipts pass through DKT-175 captureManaged. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  approvedRoot,
  inspectFolder,
  verifyFolder,
  probeProcess,
  verifyProcess,
  probeListener,
  verifyPort,
  processCensus,
  provenDescendants,
  stopVerifiedProcess,
  waitGone,
  classifyListeners,
} from '../../tools/docket-sync/lib/inspectors.mjs';
export {
  inspectFolder,
  verifyFolder,
  probeProcess,
  verifyProcess,
  probeListener,
  verifyPort,
  provenDescendants,
  classifyListeners,
};

const sourcePath = fileURLToPath(
  new URL('../../tools/docket-sync/sources/resource-register.mjs', import.meta.url),
);
const docketPath = fileURLToPath(
  new URL('../../tools/docket-sync/lib/docket.mjs', import.meta.url),
);
const vitePath = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
const HOST = 'local';
const TOKEN = /^[A-Za-z0-9_-]{8,100}$/;
const issue = (code) => Object.assign(new Error(code), { code });

export const registerHome = () =>
  process.env.DOCKET_E2E_REGISTER_HOME ??
  join(process.env.LOCALAPPDATA ?? tmpdir(), 'docket-e2e-register');
export const newKey = () => `req_${randomBytes(24).toString('base64url')}`;
const binding = () => {
  const item_id = process.env.DOCKET_E2E_ITEM_ID;
  const run_id = process.env.DOCKET_E2E_RUN_ID;
  return item_id && /^[A-Z]{2,5}-\d+$/.test(item_id) && run_id && TOKEN.test(run_id)
    ? { item_id, run_id }
    : null;
};
const request = (kind, key, owner) => ({
  request_key: key,
  item_id: owner.item_id,
  run_id: owner.run_id,
  kind,
  host_id: HOST,
  lease_seconds: 3600,
});

async function dependencies() {
  const [source, { createDocket }] = await Promise.all([
    import(pathToFileURL(sourcePath).href),
    import(pathToFileURL(docketPath).href),
  ]);
  const docket = createDocket({
    baseUrl: process.env.DOCKET_REGISTER_URL ?? 'http://127.0.0.1:7420',
  }).reader();
  return { source, docket, ledger: new source.RequestLedger(registerHome()) };
}

/** A failed coverage write never converts an unverified resource into exact custody. */
export async function holdCoverage(docket, kind, reason) {
  try {
    await docket.hostCoverage({
      kind,
      source: { process: 'process', port: 'port', temp_dir: 'filesystem' }[kind],
      observed_at: new Date().toISOString(),
      complete: false,
      unmatched_count: 1,
      next_actor: 'producer',
    });
  } catch {
    // The local result remains held when the Docket service or host capability is absent.
  }
  console.warn(`E2E ${kind} coverage held: ${reason}`);
}

async function holdResource(docket, resource, key, kind, reason) {
  if (resource?.id) {
    try {
      await docket.hostOutcome(resource.id, { request_key: key, outcome: 'unknown' });
    } catch {
      // A lost host write is not a release receipt.
    }
  }
  await holdCoverage(docket, kind, reason);
}

/** Create a fixture before returning its path, or name the hold and keep tests running. */
export async function hostFolder(prefix = 'fixture-', { deps } = {}) {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(prefix)) throw issue('folder_prefix_invalid');
  const key = newKey();
  const owner = binding();
  const { source, docket, ledger } = deps ?? (await dependencies());
  const root = await approvedRoot();
  const host = {
    hostId: HOST,
    isAuthorized: (intent) => intent.host_id === HOST && intent.kind === 'temp_dir',
    inspectFolder,
  };
  let createdPath = null;
  let resource = null;
  let reason = owner ? null : 'no_run_binding';
  if (owner) {
    try {
      resource = await source.captureManaged({
        docket,
        ledger,
        host,
        intent: request('temp_dir', key, owner),
        action: async (requestKey) => {
          createdPath = await mkdtemp(join(root, `fixture_${requestKey}_`));
          return { request_id: basename(createdPath) };
        },
        inspect: (requestKey) => host.inspectFolder(requestKey),
        verify: verifyFolder,
      });
      if (resource.custody !== 'exact' || resource.state !== 'active') reason = 'no_exact_receipt';
    } catch (error) {
      if (
        [
          'invalid_intent',
          'host_not_authorized',
          'request_conflict',
          'intent_mismatch',
          'terminal_intent',
        ].includes(error?.code)
      )
        throw error;
      reason = 'register_unavailable';
    }
  }
  const observed = await inspectFolder(key);
  if (!observed && !createdPath) {
    const staged = owner ? await ledger.read(key) : null;
    if (staged?.phase === 'action_started') throw issue('folder_creation_unknown');
    createdPath = await mkdtemp(join(root, `fixture_${key}_`));
  }
  const folder = await inspectFolder(key);
  if (!folder) throw issue('folder_identity_unknown');
  if (reason) await holdResource(docket, resource, key, 'temp_dir', reason);
  let removed = false;
  return {
    dir: folder.path.replace(/\\/g, '/'),
    async remove() {
      if (removed) return;
      const current = await inspectFolder(key);
      if (!current || current.file_id !== folder.file_id || current.path !== folder.path) {
        await holdResource(docket, resource, key, 'temp_dir', 'folder_identity_unknown');
        throw issue('folder_identity_unknown');
      }
      await rm(current.path, { recursive: true });
      if (await inspectFolder(key)) {
        await holdResource(docket, resource, key, 'temp_dir', 'folder_removal_unverified');
        throw issue('folder_removal_unverified');
      }
      removed = true;
      if (resource?.custody === 'exact' && resource.state === 'active') {
        try {
          const row = await docket.hostRelease(resource.id, { request_key: key });
          if (row.state !== 'released') throw issue('folder_release_unverified');
        } catch {
          await holdResource(docket, resource, key, 'temp_dir', 'folder_release_unverified');
        }
      }
    },
  };
}

/** OS facts are transient; the register gets only bounded hashes and typed fields. */
const pidFromLedger = (record) => {
  const match = /^pid_(\d+)$/.exec(record?.request_id ?? '');
  return match ? Number(match[1]) : null;
};
const statePath = (key) => {
  if (!TOKEN.test(key)) throw issue('bad_request_key');
  return join(registerHome(), `kit_${key}.json`);
};
const exact = (row) => row?.custody === 'exact' && row.state === 'active';

/** Called by Playwright's webServer command; Playwright owns stopping this tree. */
export async function startKitServer({
  key,
  port,
  spawnVite = defaultSpawnVite,
  deps,
  inspectProcess = probeProcess,
  inspectListener = probeListener,
} = {}) {
  if (!TOKEN.test(key) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw issue('kit_request_invalid');
  const { source, docket, ledger } = deps ?? (await dependencies());
  const owner = binding();
  const parentSeen = await inspectProcess(process.pid);
  const parent = parentSeen.state === 'live' ? parentSeen.value : null;
  let child = null;
  let processRow = null;
  let portRow = null;
  let processReason = owner ? null : 'no_run_binding';
  let portReason = processReason;
  const processKey = `${key}_process`;
  const portKey = `${key}_port`;
  const host = {
    hostId: HOST,
    port,
    parentPid: process.pid,
    parentCreatedAt: parent?.created_at,
    boot: parent?.boot,
    isAuthorized: (intent) =>
      intent.host_id === HOST && ['process', 'port'].includes(intent.kind) && !!parent,
    probeProcess: inspectProcess,
  };
  if (owner && parent) {
    try {
      processRow = await source.captureManaged({
        docket,
        ledger,
        host,
        intent: request('process', processKey, owner),
        action: async () => {
          child = await spawnVite(port);
          host.pid = child.pid;
          return { request_id: `pid_${String(child.pid).padStart(8, '0')}` };
        },
        inspect: async (_key, record) => {
          const pid = pidFromLedger(record);
          if (!pid) return null;
          host.pid = pid;
          const seen = await inspectProcess(pid);
          return seen.state === 'live' ? seen.value : null;
        },
        verify: async (observation, context) => verifyProcess(observation, context),
      });
      if (!exact(processRow)) processReason = 'no_exact_receipt';
    } catch (error) {
      if (
        [
          'invalid_intent',
          'host_not_authorized',
          'request_conflict',
          'intent_mismatch',
          'terminal_intent',
        ].includes(error?.code)
      )
        throw error;
      processReason = 'register_unavailable';
    }
  } else if (owner) processReason = 'parent_identity_unknown';
  const preheld = !child && !!processReason;
  if (preheld) {
    await holdCoverage(docket, 'process', processReason);
    await holdCoverage(docket, 'port', processReason);
  }
  if (!child) {
    const staged = owner ? await ledger.read(processKey) : null;
    if (staged?.phase === 'action_started') throw issue('kit_process_outcome_unknown');
    child = await spawnVite(port);
    host.pid = child.pid;
  }
  const seen = await inspectProcess(child.pid);
  const processIdentity =
    seen.state === 'live' ? verifyProcess(seen.value, { intent: { host_id: HOST }, host }) : null;
  if (!processIdentity) processReason = 'process_identity_unknown';
  host.processCreatedAt = processIdentity?.created_at;
  if (owner && processIdentity && exact(processRow)) {
    try {
      portRow = await source.captureManaged({
        docket,
        ledger,
        host,
        intent: request('port', portKey, owner),
        action: async () => ({}),
        inspect: async () => {
          const until = Date.now() + 30_000;
          while (Date.now() < until) {
            const found = await inspectListener(port, child.pid);
            if (found.state === 'live') return found.value;
            if (found.state === 'unknown') return null;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return null;
        },
        verify: verifyPort,
      });
      if (!exact(portRow)) portReason = 'no_exact_receipt';
    } catch (error) {
      if (
        [
          'invalid_intent',
          'host_not_authorized',
          'request_conflict',
          'intent_mismatch',
          'terminal_intent',
        ].includes(error?.code)
      )
        throw error;
      portReason = 'register_unavailable';
    }
  } else portReason = processReason ?? 'process_identity_unknown';
  if (processReason && !preheld)
    await holdResource(docket, processRow, processKey, 'process', processReason);
  if (portReason && !preheld) await holdResource(docket, portRow, portKey, 'port', portReason);
  await mkdir(registerHome(), { recursive: true, mode: 0o700 });
  await writeFile(
    statePath(key),
    JSON.stringify({
      key,
      port,
      pid: child.pid,
      owner,
      parent: parent && { pid: parent.pid, created_at: parent.created_at, boot: parent.boot },
      process_identity: processIdentity,
      process_resource_id: exact(processRow) ? processRow.id : null,
      port_resource_id: exact(portRow) ? portRow.id : null,
    }),
    { flag: 'wx', mode: 0o600 },
  );
  return child;
}

async function defaultSpawnVite(port) {
  const child = spawn(
    process.execPath,
    [vitePath, '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  return child;
}

const canonical = (value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, canonical(value[key])]),
      )
    : value;
const sameIdentity = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

async function registeredRows(docket, state) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const query = new URLSearchParams({
      item_id: state.owner.item_id,
      run_id: state.owner.run_id,
      limit: '100',
    });
    if (cursor) query.set('cursor', cursor);
    const result = await docket.hostList(query.toString());
    rows.push(...result.rows);
    if (!result.next_cursor) return rows;
    cursor = result.next_cursor;
  }
  throw issue('register_list_incomplete');
}

/** Host mutation requires a fresh, exact pair of register rows and OS incarnations. */
export async function settleKitServer(
  state,
  {
    docket,
    inspectProcess = probeProcess,
    inspectListener = probeListener,
    census = processCensus,
    stop = stopVerifiedProcess,
    wait = waitGone,
  } = {},
) {
  const hold = async (reason) => {
    await holdResource(
      docket,
      state.process_resource_id && { id: state.process_resource_id },
      `${state.key}_process`,
      'process',
      reason,
    );
    await holdResource(
      docket,
      state.port_resource_id && { id: state.port_resource_id },
      `${state.key}_port`,
      'port',
      reason,
    );
    return 'held';
  };
  if (
    !state.owner ||
    !state.process_resource_id ||
    !state.port_resource_id ||
    !state.process_identity ||
    !state.parent
  )
    return hold('no_exact_receipt');
  let rows;
  try {
    rows = await registeredRows(docket, state);
  } catch {
    return hold('register_unavailable');
  }
  const processRow = rows.find((row) => row.id === state.process_resource_id);
  const portRow = rows.find((row) => row.id === state.port_resource_id);
  if (
    !processRow ||
    !portRow ||
    ![processRow, portRow].every(
      (row) =>
        row.item_id === state.owner.item_id &&
        row.run_id === state.owner.run_id &&
        row.state === 'active' &&
        row.custody === 'exact',
    ) ||
    processRow.kind !== 'process' ||
    portRow.kind !== 'port' ||
    !sameIdentity(processRow.identity, state.process_identity)
  )
    return hold('register_identity_changed');

  const seen = await inspectProcess(state.pid);
  if (seen.state === 'unknown') return hold('process_identity_unknown');
  if (seen.state !== 'live') return hold('descendant_exit_unverified');
  if (seen.state === 'live') {
    const parentSeen = await inspectProcess(state.parent.pid);
    if (
      parentSeen.state !== 'live' ||
      parentSeen.value.created_at !== state.parent.created_at ||
      parentSeen.value.boot !== state.parent.boot
    )
      return hold('parent_identity_changed');
    const host = {
      pid: state.pid,
      port: state.port,
      parentPid: state.parent.pid,
      parentCreatedAt: state.parent.created_at,
      boot: state.parent.boot,
      processCreatedAt: state.process_identity.created_at,
      probeProcess: inspectProcess,
    };
    const identity = verifyProcess(seen.value, { intent: { host_id: HOST }, host });
    if (!identity || !sameIdentity(identity, processRow.identity))
      return hold('process_identity_changed');
    const listener = await inspectListener(state.port, state.pid);
    if (listener.state !== 'live') return hold('listener_identity_unknown');
    const portIdentity = await verifyPort(listener.value, { intent: { host_id: HOST }, host });
    if (!portIdentity || !sameIdentity(portIdentity, portRow.identity))
      return hold('listener_identity_changed');
    let descendants;
    try {
      descendants = provenDescendants(seen.value, await census());
    } catch {
      return hold('descendant_census_unknown');
    }
    let freshRows;
    try {
      freshRows = await registeredRows(docket, state);
    } catch {
      return hold('register_unavailable');
    }
    const freshProcessRow = freshRows.find((row) => row.id === processRow.id);
    const freshPortRow = freshRows.find((row) => row.id === portRow.id);
    if (
      !freshProcessRow ||
      !freshPortRow ||
      ![freshProcessRow, freshPortRow].every(
        (row) =>
          row.state === 'active' &&
          row.custody === 'exact' &&
          row.item_id === state.owner.item_id &&
          row.run_id === state.owner.run_id,
      ) ||
      !sameIdentity(freshProcessRow.identity, processRow.identity) ||
      !sameIdentity(freshPortRow.identity, portRow.identity)
    )
      return hold('register_identity_changed');
    const freshProcess = await inspectProcess(state.pid);
    const freshParent = await inspectProcess(state.parent.pid);
    const freshListener = await inspectListener(state.port, state.pid);
    if (
      freshProcess.state !== 'live' ||
      freshParent.state !== 'live' ||
      freshParent.value.created_at !== state.parent.created_at ||
      freshParent.value.boot !== state.parent.boot ||
      freshListener.state !== 'live' ||
      !sameIdentity(
        verifyProcess(freshProcess.value, { intent: { host_id: HOST }, host }),
        processRow.identity,
      ) ||
      !sameIdentity(
        await verifyPort(freshListener.value, { intent: { host_id: HOST }, host }),
        portRow.identity,
      )
    )
      return hold('pre_stop_identity_changed');
    try {
      await stop(freshProcess.value);
      for (const child of descendants.reverse()) await stop(child);
      if (!(await wait(seen.value))) return hold('process_exit_unverified');
      for (const child of descendants) {
        if (!(await wait(child))) return hold('descendant_exit_unverified');
      }
    } catch {
      return hold('process_stop_unverified');
    }
  }
  const after = await inspectProcess(state.pid);
  const listenerAfter = await inspectListener(state.port, state.pid);
  if (
    after.state === 'unknown' ||
    (after.state === 'live' && after.value.created_at === processRow.identity.created_at) ||
    listenerAfter.state !== 'gone'
  )
    return hold('exit_unverified');
  try {
    for (const [kind, row] of [
      ['port', portRow],
      ['process', processRow],
    ]) {
      const released = await docket.hostRelease(row.id, { request_key: `${state.key}_${kind}` });
      if (released.state !== 'released') throw issue('release_unverified');
    }
  } catch {
    return hold('release_unverified');
  }
  return 'released';
}

/** Global teardown runs before Playwright's webServer plugin tears down. */
export async function releaseKitServer(key, options = {}) {
  if (!TOKEN.test(key)) return;
  const path = statePath(key);
  if (!existsSync(path) && existsSync(join(registerHome(), `${key}_process.json`))) {
    const until = Date.now() + 90_000;
    while (!existsSync(path) && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 100));
    if (!existsSync(path)) {
      const docket = options.docket ?? (await dependencies()).docket;
      await holdCoverage(docket, 'process', 'kit_state_missing');
      await holdCoverage(docket, 'port', 'kit_state_missing');
      return;
    }
  }
  if (!existsSync(path)) return;
  const state = JSON.parse(await readFile(path, 'utf8'));
  if (state.key !== key || !Number.isInteger(state.pid)) throw issue('kit_state_invalid');
  if (!state.owner) {
    await rm(path);
    return;
  }
  const docket = options.docket ?? (await dependencies()).docket;
  if ((await settleKitServer(state, { ...options, docket })) === 'released') await rm(path);
}
