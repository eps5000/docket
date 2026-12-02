/** Ticket-run e2e host resources. All exact receipts pass through DKT-175 captureManaged. */
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const exec = promisify(execFile);
const sourcePath = fileURLToPath(
  new URL('../../tools/docket-sync/sources/resource-register.mjs', import.meta.url),
);
const docketPath = fileURLToPath(
  new URL('../../tools/docket-sync/lib/docket.mjs', import.meta.url),
);
const vitePath = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
const HOST = 'local';
const ROOT_ALIAS = 'e2e_host_git';
const FOLDER_ROOT = join(tmpdir(), 'docket-e2e-host-git');
const TOKEN = /^[A-Za-z0-9_-]{8,100}$/;
const hash = (...parts) =>
  `id_${createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 32)}`;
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

const fileId = (stat) =>
  stat.isDirectory() && stat.ino > 0n
    ? hash(String(stat.dev), String(stat.ino), String(stat.birthtimeNs))
    : null;

async function approvedRoot() {
  await mkdir(FOLDER_ROOT, { recursive: true, mode: 0o700 });
  const root = await lstat(FOLDER_ROOT);
  if (!root.isDirectory() || root.isSymbolicLink()) throw issue('folder_root_unverified');
  const actual = await realpath(FOLDER_ROOT);
  const parent = await realpath(tmpdir());
  if (actual !== join(parent, basename(FOLDER_ROOT))) throw issue('folder_root_unverified');
  return actual;
}

/** Read only the keyed leaf inside one approved, non-link root. */
export async function inspectFolder(key) {
  const root = await approvedRoot();
  const prefix = `fixture_${key}_`;
  const names = (await readdir(root)).filter((name) => name.startsWith(prefix));
  if (names.length !== 1 || !/^[A-Za-z0-9_-]+$/.test(names[0])) return null;
  const path = join(root, names[0]);
  const stat = await lstat(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
  const resolved = await realpath(path);
  if (resolved !== path) return null;
  const id = fileId(stat);
  return id ? { path, nonce: names[0], file_id: id } : null;
}

export async function verifyFolder(observation, { intent, host }) {
  if (
    !observation ||
    host.hostId !== intent.host_id ||
    !observation.nonce?.startsWith(`fixture_${intent.request_key}_`) ||
    !TOKEN.test(observation.file_id)
  )
    return null;
  const current = await host.inspectFolder(intent.request_key);
  if (!current || current.path !== observation.path || current.file_id !== observation.file_id)
    return null;
  return {
    kind: 'temp_dir',
    host: intent.host_id,
    root: ROOT_ALIAS,
    nonce: observation.nonce,
    file_id: observation.file_id,
  };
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
async function windowsProcess(pid) {
  const script =
    '$p=[int]$env:DOCKET_E2E_PROBE_PID; $x=Get-CimInstance Win32_Process -Filter "ProcessId = $p" -ErrorAction Stop; $b=Get-CimInstance Win32_OperatingSystem -ErrorAction Stop; if(!$x){[Console]::Write("null");exit}; $a=Get-CimInstance Win32_Process -Filter ("ProcessId = " + $x.ParentProcessId) -ErrorAction Stop; $v=@{pid=[int]$x.ProcessId;created_at=$x.CreationDate.ToUniversalTime().ToString("o");parent_pid=[int]$x.ParentProcessId;parent_created_at=if($a){$a.CreationDate.ToUniversalTime().ToString("o")}else{$null};boot=$b.LastBootUpTime.ToUniversalTime().ToString("o")};[Console]::Write((ConvertTo-Json -InputObject $v -Compress))';
  const { stdout } = await exec(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 20_000,
      env: { ...process.env, DOCKET_E2E_PROBE_PID: String(pid) },
    },
  );
  return JSON.parse(stdout);
}

async function linuxProcess(pid) {
  const [statText, bootId, osStat, hzOutput] = await Promise.all([
    readFile(`/proc/${pid}/stat`, 'utf8'),
    readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
    readFile('/proc/stat', 'utf8'),
    exec('getconf', ['CLK_TCK'], { timeout: 10_000, maxBuffer: 100 }).then((x) => x.stdout),
  ]);
  const fields = statText
    .slice(statText.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/);
  const parentPid = Number(fields[1]);
  const startTicks = Number(fields[19]);
  const hz = Number(hzOutput.trim());
  const bootSeconds = Number(osStat.match(/^btime (\d+)$/m)?.[1]);
  if (![parentPid, startTicks, hz, bootSeconds].every(Number.isFinite) || hz <= 0) return null;
  let parentCreated = null;
  try {
    const parentStat = await readFile(`/proc/${parentPid}/stat`, 'utf8');
    const parentFields = parentStat
      .slice(parentStat.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/);
    parentCreated = new Date((bootSeconds + Number(parentFields[19]) / hz) * 1000).toISOString();
  } catch {
    /* The parent may already be gone. */
  }
  return {
    pid,
    created_at: new Date((bootSeconds + startTicks / hz) * 1000).toISOString(),
    parent_pid: parentPid,
    parent_created_at: parentCreated,
    boot: bootId.trim(),
  };
}

async function processCensus() {
  if (process.platform === 'win32') {
    const script =
      '$b=(Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime.ToUniversalTime().ToString("o");$rows=@(Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object {@{pid=[int]$_.ProcessId;parent_pid=[int]$_.ParentProcessId;created_at=$_.CreationDate.ToUniversalTime().ToString("o");boot=$b}});[Console]::Write((ConvertTo-Json -InputObject $rows -Compress -Depth 3))';
    const { stdout } = await exec(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        windowsHide: true,
        timeout: 20_000,
        maxBuffer: 2 * 1024 * 1024,
      },
    );
    const rows = JSON.parse(stdout);
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    return rows.map((row) => ({
      ...row,
      parent_created_at: byPid.get(row.parent_pid)?.created_at ?? null,
    }));
  }
  const [names, bootId, osStat, hzOutput] = await Promise.all([
    readdir('/proc'),
    readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
    readFile('/proc/stat', 'utf8'),
    exec('getconf', ['CLK_TCK'], { timeout: 10_000, maxBuffer: 100 }).then((x) => x.stdout),
  ]);
  const hz = Number(hzOutput.trim());
  const bootSeconds = Number(osStat.match(/^btime (\d+)$/m)?.[1]);
  if (!Number.isFinite(hz) || !Number.isFinite(bootSeconds) || hz <= 0)
    throw issue('process_census_unknown');
  const rows = await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map(async (name) => {
        try {
          const statText = await readFile(`/proc/${name}/stat`, 'utf8');
          const fields = statText
            .slice(statText.lastIndexOf(')') + 2)
            .trim()
            .split(/\s+/);
          return {
            pid: Number(name),
            parent_pid: Number(fields[1]),
            created_at: new Date((bootSeconds + Number(fields[19]) / hz) * 1000).toISOString(),
            boot: bootId.trim(),
          };
        } catch (error) {
          if (error?.code === 'ENOENT') return null;
          throw issue('process_census_unknown');
        }
      }),
  );
  const present = rows.filter(Boolean);
  const byPid = new Map(present.map((row) => [row.pid, row]));
  return present.map((row) => ({
    ...row,
    parent_created_at: byPid.get(row.parent_pid)?.created_at ?? null,
  }));
}

/** A descendant is proven only through a live parent incarnation, never a PID alone. */
export function provenDescendants(parent, rows) {
  const found = [];
  const visit = (ancestor) => {
    for (const row of rows) {
      if (
        row.parent_pid === ancestor.pid &&
        row.pid !== ancestor.pid &&
        row.boot === ancestor.boot &&
        row.parent_created_at === ancestor.created_at &&
        Number.isFinite(Date.parse(row.created_at)) &&
        Date.parse(row.created_at) >= Date.parse(ancestor.created_at) &&
        !found.some((prior) => prior.pid === row.pid)
      ) {
        found.push(row);
        visit(row);
      }
    }
  };
  visit(parent);
  return found;
}

async function stopVerifiedProcess(record) {
  const seen = await probeProcess(record.pid);
  if (
    seen.state === 'gone' ||
    (seen.state === 'live' &&
      (seen.value.boot !== record.boot || seen.value.created_at !== record.created_at))
  )
    return false;
  if (seen.state !== 'live') throw issue('process_incarnation_unknown');
  process.kill(record.pid, 'SIGTERM');
  return true;
}

async function waitGone(record) {
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    const seen = await probeProcess(record.pid);
    if (seen.state === 'gone') return true;
    if (
      seen.state === 'live' &&
      (seen.value.boot !== record.boot || seen.value.created_at !== record.created_at)
    )
      return true;
    if (seen.state === 'unknown') return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

export async function probeProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return { state: 'unknown' };
  try {
    const value =
      process.platform === 'win32' ? await windowsProcess(pid) : await linuxProcess(pid);
    return value ? { state: 'live', value } : { state: 'gone' };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ESRCH') return { state: 'gone' };
    return { state: 'unknown' };
  }
}

export function verifyProcess(observation, { intent, host }) {
  if (
    !observation ||
    observation.pid !== host.pid ||
    observation.parent_pid !== host.parentPid ||
    observation.parent_created_at !== host.parentCreatedAt ||
    observation.boot !== host.boot ||
    !Number.isFinite(Date.parse(observation.created_at))
  )
    return null;
  return {
    kind: 'process',
    host: intent.host_id,
    boot: hash(hostname(), observation.boot),
    pid: observation.pid,
    created_at: observation.created_at,
    parent: hash(observation.boot, observation.parent_pid, observation.parent_created_at),
  };
}

async function windowsListener(port) {
  const script =
    '$p=[int]$env:DOCKET_E2E_PROBE_PORT; $rows=@(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object {$_.LocalPort -eq $p -and $_.LocalAddress -eq "127.0.0.1"} | ForEach-Object {@{pid=[int]$_.OwningProcess;port=[int]$_.LocalPort;address=$_.LocalAddress}});[Console]::Write((ConvertTo-Json -InputObject $rows -Compress))';
  const { stdout } = await exec(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 20_000,
      env: { ...process.env, DOCKET_E2E_PROBE_PORT: String(port) },
    },
  );
  const rows = JSON.parse(stdout);
  return classifyListeners(rows);
}

/** An ambiguous read can never prove that a recorded listener is absent. */
export function classifyListeners(rows) {
  if (rows.length === 0) return { state: 'gone' };
  if (rows.length !== 1) return { state: 'unknown' };
  return { state: 'live', value: rows[0] };
}

async function linuxListener(port, pid) {
  const rows = (await readFile('/proc/net/tcp', 'utf8')).trim().split('\n').slice(1);
  const wanted = port.toString(16).toUpperCase().padStart(4, '0');
  const inodes = rows
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => cols[1] === `0100007F:${wanted}` && cols[3] === '0A')
    .map((cols) => cols[9]);
  if (inodes.length !== 1) return classifyListeners(inodes);
  const fds = await readdir(`/proc/${pid}/fd`);
  for (const fd of fds) {
    try {
      if ((await readlink(`/proc/${pid}/fd/${fd}`)) === `socket:[${inodes[0]}]`)
        return { state: 'live', value: { pid, port, address: '127.0.0.1' } };
    } catch {
      /* An fd may close during the scan. */
    }
  }
  return { state: 'unknown' };
}

export async function probeListener(port, pid) {
  try {
    return process.platform === 'win32'
      ? await windowsListener(port)
      : await linuxListener(port, pid);
  } catch {
    return { state: 'unknown' };
  }
}

export async function verifyPort(observation, { intent, host }) {
  if (
    !observation ||
    observation.pid !== host.pid ||
    observation.port !== host.port ||
    observation.address !== '127.0.0.1'
  )
    return null;
  const processSeen = await host.probeProcess(host.pid);
  const identity =
    processSeen.state === 'live'
      ? verifyProcess(processSeen.value, { intent: { host_id: intent.host_id }, host })
      : null;
  if (!identity || identity.created_at !== host.processCreatedAt) return null;
  return {
    kind: 'port',
    host: intent.host_id,
    boot: identity.boot,
    protocol: 'tcp',
    address: '127.0.0.1',
    port: host.port,
    process: hash(identity.boot, identity.pid, identity.created_at),
  };
}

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
