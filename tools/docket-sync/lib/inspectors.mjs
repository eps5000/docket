/** Read-only host inspectors shared by the e2e launchers and installed cleanup helper. */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, readlink, realpath } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const ROOT_ALIAS = 'e2e_host_git';
const FOLDER_ROOT = join(tmpdir(), 'docket-e2e-host-git');
const TOKEN = /^[A-Za-z0-9_-]{8,100}$/;
const hash = (...parts) =>
  `id_${createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 32)}`;
const issue = (code) => Object.assign(new Error(code), { code });

const fileId = (stat) =>
  stat.isDirectory() && stat.ino > 0n
    ? hash(String(stat.dev), String(stat.ino), String(stat.birthtimeNs))
    : null;

async function rootIdentity(root) {
  const id = fileId(await lstat(root, { bigint: true }));
  return id ? hash(root, id) : null;
}

export async function approvedRoot(create = true) {
  if (create) await mkdir(FOLDER_ROOT, { recursive: true, mode: 0o700 });
  const root = await lstat(FOLDER_ROOT);
  if (!root.isDirectory() || root.isSymbolicLink()) throw issue('folder_root_unverified');
  const actual = await realpath(FOLDER_ROOT);
  const parent = await realpath(tmpdir());
  if (actual !== join(parent, basename(FOLDER_ROOT))) throw issue('folder_root_unverified');
  return actual;
}

/** Read only the keyed leaf inside one approved, non-link root. */
export async function inspectFolder(key, createRoot = true) {
  const root = await approvedRoot(createRoot);
  const root_id = await rootIdentity(root);
  if (!root_id) return null;
  const prefix = `fixture_${key}_`;
  const names = (await readdir(root)).filter((name) => name.startsWith(prefix));
  if (names.length !== 1 || !/^[A-Za-z0-9_-]+$/.test(names[0])) return null;
  const path = join(root, names[0]);
  const stat = await lstat(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
  const resolved = await realpath(path);
  if (resolved !== path) return null;
  const id = fileId(stat);
  return id ? { path, nonce: names[0], file_id: id, root_id } : null;
}

/** A missing leaf is distinct from an ambiguous or changed keyed folder. */
export async function probeFolder(key) {
  try {
    const root = await approvedRoot(false);
    const root_id = await rootIdentity(root);
    if (!root_id) return { state: 'unknown' };
    const names = (await readdir(root)).filter((name) => name.startsWith(`fixture_${key}_`));
    if (names.length === 0) return { state: 'gone', root_id };
    if (names.length !== 1) return { state: 'unknown' };
    const value = await inspectFolder(key, false);
    return value && value.root_id === root_id
      ? { state: 'live', value, root_id }
      : { state: 'unknown' };
  } catch {
    return { state: 'unknown' };
  }
}

export async function verifyFolder(observation, { intent, host }) {
  if (
    !observation ||
    host.hostId !== intent.host_id ||
    !observation.nonce?.startsWith(`fixture_${intent.request_key}_`) ||
    !TOKEN.test(observation.file_id) ||
    !TOKEN.test(observation.root_id)
  )
    return null;
  const current = await host.inspectFolder(intent.request_key);
  if (
    !current ||
    current.path !== observation.path ||
    current.file_id !== observation.file_id ||
    current.root_id !== observation.root_id
  )
    return null;
  return {
    kind: 'temp_dir',
    host: intent.host_id,
    root: ROOT_ALIAS,
    nonce: observation.nonce,
    file_id: observation.file_id,
    root_id: observation.root_id,
  };
}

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

export async function linuxProcess(pid, io = { readFile, exec }) {
  let statText;
  try {
    statText = await io.readFile(`/proc/${pid}/stat`, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      // A missing PID proves absence only while the current /proc boot source is readable.
      const boot = (await io.readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
      if (!boot) throw issue('process_probe_unknown');
      return null;
    }
    throw error;
  }
  const [bootId, osStat, hzOutput] = await Promise.all([
    io.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
    io.readFile('/proc/stat', 'utf8'),
    io.exec('getconf', ['CLK_TCK'], { timeout: 10_000, maxBuffer: 100 }).then((x) => x.stdout),
  ]);
  const fields = statText
    .slice(statText.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/);
  const parentPid = Number(fields[1]);
  const startTicks = Number(fields[19]);
  const hz = Number(hzOutput.trim());
  const bootSeconds = Number(osStat.match(/^btime (\d+)$/m)?.[1]);
  if (![parentPid, startTicks, hz, bootSeconds].every(Number.isFinite) || hz <= 0 || !bootId.trim())
    throw issue('process_probe_unknown');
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

export async function processCensus() {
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

export async function stopVerifiedProcess(record) {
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

export async function waitGone(record) {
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

export async function probeProcess(
  pid,
  inspect = (id) => (process.platform === 'win32' ? windowsProcess(id) : linuxProcess(id)),
) {
  if (!Number.isInteger(pid) || pid <= 0) return { state: 'unknown' };
  try {
    const value = await inspect(pid);
    return value ? { state: 'live', value } : { state: 'gone' };
  } catch {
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

export const processBootToken = (boot) => hash(hostname(), boot);
export const processIncarnationToken = (boot, pid, createdAt) => hash(boot, pid, createdAt);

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
