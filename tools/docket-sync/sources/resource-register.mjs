/** Managed allocation and read-only reconciliation. Host commands are injected so tests never launch one. */
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { linkCheck, safeHostPath } from './worktrees.mjs';
import { parseWorktreeList } from './worktrees.mjs';
import { orcaExecutable } from './orca-presence.mjs';
import { createGit } from '../lib/git.mjs';
import { hostKeyPath } from '../lib/docket.mjs';

export const name = 'resource-register';
export const intervalMs = 60_000;
export const local = true;
export const independent = true;
export const enabled = () => !!hostKeyPath() && existsSync(hostKeyPath());
const TOKEN = /^[A-Za-z0-9_-]{8,100}$/;
const KINDS = ['worktree', 'worker', 'process', 'port', 'container', 'temp_dir'];
const SOURCE = {
  worktree: 'orca',
  worker: 'orca',
  process: 'process',
  port: 'port',
  container: 'docker',
  temp_dir: 'filesystem',
};
const boundary = (kind) =>
  ['worktree', 'container', 'temp_dir'].includes(kind) ? 'before_use' : 'after_start';
const problem = (code) => Object.assign(new Error(code), { code });
const pathApi = (path) => (/^[A-Za-z]:[\\/]/.test(path) ? win32 : posix);
const safeLocalPath = (path) =>
  safeHostPath(path, pathApi(path) === win32 ? 'win32' : process.platform);
const underRoot = (root, path) => {
  const api = pathApi(root);
  const part = api.relative(root, path).replaceAll('\\', '/');
  return !!part && part !== '..' && !part.startsWith('../') && !api.isAbsolute(part);
};

/** Absolute roots only. Each ancestor is lstat'd and resolved so junctions cannot escape. */
export async function confined(root, path, fs = { realpath, linkCheck }) {
  const api = pathApi(root);
  if (
    !safeLocalPath(root) ||
    !safeLocalPath(path) ||
    !api.isAbsolute(root) ||
    !api.isAbsolute(path)
  )
    return null;
  if ((await fs.linkCheck(root)) !== 'ok' || (await fs.linkCheck(path)) !== 'ok') return null;
  let resolvedRoot, resolvedPath;
  try {
    resolvedRoot = await fs.realpath(root);
    resolvedPath = await fs.realpath(path);
  } catch {
    return null;
  }
  const inside = api.relative(resolvedRoot, resolvedPath).replaceAll('\\', '/');
  if (
    !inside ||
    inside.startsWith('../') ||
    inside === '..' ||
    api.isAbsolute(inside) ||
    inside.split('/').includes('..')
  )
    return null;
  if (
    !/^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(inside) ||
    inside.length > 240
  )
    return null;
  return inside;
}

/** A durable one-shot gate. Presence means the host action may already have happened. */
export class RequestLedger {
  constructor(dir) {
    this.dir = dir;
  }
  path(key) {
    if (!TOKEN.test(key)) throw problem('bad_request_key');
    return join(this.dir, `${key}.json`);
  }
  async read(key) {
    try {
      const data = JSON.parse(await readFile(this.path(key), 'utf8'));
      return data?.request_key === key ? data : null;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw problem('ledger_unreadable');
    }
  }
  async begin(key, intent) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const path = this.path(key);
    let file;
    try {
      file = await open(path, 'wx', 0o600);
    } catch (err) {
      if (err.code === 'EEXIST') return false;
      throw problem('ledger_unwritable');
    }
    try {
      await file.writeFile(JSON.stringify({ request_key: key, ...intent }));
      await file.sync();
    } finally {
      await file.close();
    }
    return true;
  }
  async record(key, receipt) {
    const before = await this.read(key);
    if (!before) throw problem('ledger_unreadable');
    const safe = Object.fromEntries(
      Object.entries(receipt).filter(
        ([name, value]) =>
          (['request_id', 'dispatch_id', 'instance_id', 'resource_id'].includes(name) &&
            typeof value === 'string' &&
            TOKEN.test(value)) ||
          (name === 'phase' && ['action_started', 'no_container'].includes(value)),
      ),
    );
    const path = this.path(key),
      temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify({ ...before, ...safe }), { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  }
}

/** The action is called at most once. Replays only inspect the exact keyed request. */
export async function captureManaged({ docket, ledger, host, intent, action, inspect, verify }) {
  if (
    !KINDS.includes(intent.kind) ||
    !TOKEN.test(intent.request_key) ||
    !TOKEN.test(intent.run_id) ||
    !/^[A-Z]{2,5}-\d+$/.test(intent.item_id)
  )
    throw problem('invalid_intent');
  if (intent.kind === 'container') {
    if (typeof host.protectedContainer !== 'function' || host.protectedContainer(intent) !== false)
      throw problem('protected_identity');
  }
  if ((await host.isAuthorized?.(intent)) !== true) throw problem('host_not_authorized');
  const request = { ...intent, receipt_boundary: boundary(intent.kind) };
  const existing = await ledger.read(intent.request_key);
  if (
    existing &&
    (existing.item_id !== intent.item_id ||
      existing.run_id !== intent.run_id ||
      existing.kind !== intent.kind ||
      existing.host_id !== intent.host_id)
  )
    throw problem('request_conflict');
  // Reserve locally first: if the file disappears or the caller crashes, a replay cannot
  // mistake an existing server intent for permission to perform a second host action.
  const first = !existing && (await ledger.begin(intent.request_key, intent));
  const staged = await docket.intent(request); // Docket must accept the live run before any host action.
  const row = staged.resource;
  if (
    row.request_key !== intent.request_key ||
    row.item_id !== intent.item_id ||
    row.run_id !== intent.run_id ||
    row.kind !== intent.kind ||
    row.host_id !== intent.host_id
  )
    throw problem('intent_mismatch');
  await ledger.record(intent.request_key, { resource_id: row.id });
  const recheck = ['process', 'port', 'temp_dir'].includes(intent.kind);
  if (row.state === 'active' && row.custody === 'exact' && !recheck) return row;
  if (row.state === 'failed' || row.state === 'released') throw problem('terminal_intent');
  let actionError;
  if (first && staged.created === true) {
    await ledger.record(intent.request_key, { phase: 'action_started' });
    try {
      const receipt = await action(intent.request_key);
      if (receipt) await ledger.record(intent.request_key, receipt);
    } catch (err) {
      actionError = err;
      if (err?.request_id && TOKEN.test(err.request_id))
        await ledger.record(intent.request_key, { request_id: err.request_id });
      // A host error may occur after creation. Only an explicit, verified no-effect error is failed.
      if (err?.noEffect === true)
        return docket.hostOutcome(row.id, { request_key: intent.request_key, outcome: 'failed' });
    }
  }
  let observation;
  let inspected = false;
  try {
    observation = await inspect(intent.request_key, await ledger.read(intent.request_key));
    inspected = true;
  } catch {
    observation = null;
  }
  if (
    intent.kind === 'container' &&
    actionError?.diagnostic === 'build_failed' &&
    inspected &&
    observation === null
  ) {
    await ledger.record(intent.request_key, { phase: 'no_container' });
    await docket.hostOutcome(row.id, { request_key: intent.request_key, outcome: 'failed' });
    throw actionError;
  }
  const identity = observation
    ? await verify(observation, { intent, host }).catch(() => null)
    : null;
  if (row.state === 'active' && row.custody === 'exact') {
    if (identity && isDeepStrictEqual(identity, row.identity)) return row;
    return docket.hostOutcome(row.id, { request_key: intent.request_key, outcome: 'unknown' });
  }
  if (!identity || identity.kind !== intent.kind || identity.host !== intent.host_id)
    return docket.hostOutcome(row.id, { request_key: intent.request_key, outcome: 'unknown' });
  return docket.hostReceipt(row.id, {
    request_key: intent.request_key,
    identity,
    dispatch_id: identity.kind === 'worker' ? identity.dispatch : undefined,
    observed_at: new Date().toISOString(),
  });
}

/** Orca wt2 identity plus git repo path. A name or path alone never establishes custody. */
export async function verifyWorktree(observation, { intent, host }) {
  const tree = observation?.result?.worktree ?? observation?.worktree;
  if (
    !tree ||
    tree.isMainWorktree ||
    tree.isArchived ||
    tree.hostId !== intent.host_id ||
    tree.repoId !== host.repoId ||
    !tree.identity?.instanceId ||
    tree.identity.executionHostId !== intent.host_id ||
    tree.displayName !== host.requestName(intent.request_key)
  )
    return null;
  const repoPath = await confined(host.root, host.repoPath, host.fs);
  const treePath = await confined(host.root, tree.path, host.fs);
  if (!repoPath || !treePath || !(await host.gitWorktreeContains(tree.path, tree.repoId)))
    return null;
  return {
    kind: 'worktree',
    host: intent.host_id,
    instance: tree.identity.instanceId,
    repo: { repo_id: tree.repoId, root: host.rootAlias, relative_path: repoPath },
    worktree: { root: host.rootAlias, relative_path: treePath },
  };
}

/** A worker receipt requires the dispatch, projection and worker to agree. */
export async function verifyWorker(observation, { intent, host }) {
  const body = observation?.result ?? observation;
  const dispatch = body?.dispatch,
    projection = body?.projection,
    worker = body?.worker;
  const workspace = projection?.workspace?.id;
  const split = typeof workspace === 'string' ? workspace.split('::') : [];
  if (
    !dispatch?.id ||
    dispatch.id !== projection?.id ||
    dispatch.id !== projection?.dispatchId ||
    dispatch.id !== worker?.dispatchId ||
    dispatch.runId !== projection?.runId ||
    dispatch.taskId !== projection?.taskId ||
    split.length !== 2 ||
    split[0] !== host.repoId ||
    worker?.worktreeId !== workspace ||
    projection?.host?.id !== intent.host_id
  )
    return null;
  const tree = await host.showWorktree(workspace);
  const repoPath = await confined(host.root, host.repoPath, host.fs);
  const treePath = await confined(host.root, split[1], host.fs);
  if (
    !tree?.identity?.instanceId ||
    tree.hostId !== intent.host_id ||
    tree.identity.executionHostId !== intent.host_id ||
    tree.repoId !== host.repoId ||
    !repoPath ||
    !treePath ||
    !(await host.gitWorktreeContains(split[1], tree.repoId))
  )
    return null;
  return {
    kind: 'worker',
    host: intent.host_id,
    dispatch: dispatch.id,
    orca_run: dispatch.runId,
    orca_task: dispatch.taskId,
    workspace_instance: tree.identity.instanceId,
    repo: { repo_id: tree.repoId, root: host.rootAlias, relative_path: repoPath },
    worktree: { root: host.rootAlias, relative_path: treePath },
  };
}

/** A caller must supply a cryptographically random key; this helper is for that caller. */
export const newRequestKey = () => `req_${randomBytes(24).toString('base64url')}`;

const CONTAINER_ID = /^[a-f0-9]{64}$/;
const PROTECTED_CONTAINERS = new Set(['docket', 'docket-dev']);
const PROTECTED_VOLUMES = new Set(['docket-data', 'tasklite-data', 'docket-dev-data']);
export const E2E_REQUEST_LABEL = 'com.docket.e2e.request';
export const E2E_WORKTREE_LABEL = 'com.docket.e2e.worktree';
export const E2E_STARTED_LABEL = 'com.docket.e2e.started';

/** Keep the failure category separate from the bounded, redacted build-output tail. */
function dockerFailureDiagnostic(error, output) {
  if (error?.killed) return 'timeout';
  if (error?.code === 'ENOBUFS') return 'output_limit';
  if (error?.code === 'ENOENT') return 'docker_missing';
  output = String(output).toLowerCase();
  if (/no space left on device|disk full/.test(output)) return 'disk_full';
  if (/cannot connect to the docker daemon|docker daemon is not running/.test(output))
    return 'daemon_unavailable';
  if (/permission denied|access is denied/.test(output)) return 'permission_denied';
  if (/failed to (?:solve|build)|build failed|dockerfile/.test(output)) return 'build_failed';
  return 'other_failure';
}

/** Keep only a small, printable, redacted tail; never persist Docker's raw build output. */
function dockerFailureTail(stdout, stderr, extraEnv) {
  const sensitiveName =
    /TOKEN|SECRET|PASS(?:WORD)?|KEY|CREDENTIAL|AUTH|COOKIE|PRIVATE|DATABASE_URL/i;
  const values = new Set(
    Object.entries({ ...process.env, ...extraEnv })
      .filter(
        ([name, value]) =>
          typeof value === 'string' &&
          value.length >= 4 &&
          (Object.hasOwn(extraEnv, name) || sensitiveName.test(name)),
      )
      .map(([, value]) => value),
  );
  const redact = (raw) => {
    let output = String(raw ?? '');
    for (const value of [...values].sort((a, b) => b.length - a.length)) {
      output = output.replaceAll(value, '[REDACTED]');
    }
    return output
      .replace(/\b((?:Proxy-)?Authorization|(?:Set-)?Cookie)\s*:\s*[^\r\n]+/gi, '$1: [REDACTED]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [REDACTED]')
      .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[REDACTED]@')
      .replace(/\b(?:ghp_|github_pat_|sk-|req_)[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]')
      .replace(
        /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASS|KEY|CREDENTIAL|AUTH|COOKIE)[A-Za-z0-9_]*\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
        '$1[REDACTED]',
      )
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  };
  const tail = (stream, label) =>
    stream ? `${label}:\n${redact(stream).split(/\r?\n/).slice(-19).join('\n').slice(-2000)}` : '';
  return [tail(stderr, 'stderr'), tail(stdout, 'stdout')]
    .filter(Boolean)
    .join('\n')
    .slice(-4096)
    .trim();
}

/** Docker output is inspected only on the host. No inspect blob or label set reaches Docket. */
export async function dockerCall(args, extraEnv = {}, timeoutMs = 30_000, execute = execFile) {
  const composeBuild = args[0] === 'compose' && args.includes('create') && args.includes('--build');
  return new Promise((resolve, reject) =>
    execute(
      'docker',
      args,
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: composeBuild ? 32 * 1024 * 1024 : 2 * 1024 * 1024,
        env: { ...process.env, ...extraEnv },
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout.trim());
        const diagnostic = composeBuild
          ? dockerFailureDiagnostic(error, `${stderr ?? ''}\n${stdout ?? ''}`)
          : undefined;
        reject(
          Object.assign(problem('docker_unavailable'), {
            diagnostic,
            outputTail: composeBuild ? dockerFailureTail(stdout, stderr, extraEnv) : undefined,
          }),
        );
      },
    ),
  );
}

/** Only the one disposable Compose project is eligible for this staged wrapper. */
export function createDockerHost({
  docker = dockerCall,
  composeFiles,
  project = 'docket-e2e',
  containerName = 'docket-e2e',
  volumeName = 'docket-e2e-data',
  imageName = 'docket:e2e',
  worktreePath = null,
  startedAt = null,
  hostId = 'local',
} = {}) {
  if (
    !Array.isArray(composeFiles) ||
    composeFiles.length < 2 ||
    !/^docket-e2e(?:-[a-z0-9-]{1,48})?$/.test(project) ||
    containerName !== project ||
    volumeName !== `${project}-data` ||
    (project !== 'docket-e2e' &&
      imageName !== `docket:e2e-${project.slice('docket-e2e-'.length)}`) ||
    (project !== 'docket-e2e' && (!worktreePath || !Number.isFinite(Date.parse(startedAt))))
  )
    throw problem('container_scope_invalid');
  const composeArgs = ['compose', '-p', project, ...composeFiles.flatMap((file) => ['-f', file])];
  const runCompose = (args, key) =>
    docker(
      [...composeArgs, ...args],
      {
        DOCKET_E2E_REQUEST_KEY: key,
        DOCKET_E2E_CONTAINER: containerName,
        DOCKET_E2E_VOLUME: volumeName,
        DOCKET_E2E_IMAGE: imageName,
        DOCKET_E2E_WORKTREE: worktreePath ?? '',
        DOCKET_E2E_STARTED_AT: startedAt ?? '',
        DOCKET_E2E_ALLOWED_HOSTS: `127.0.0.1:${process.env.DOCKET_HOST_PORT ?? 7420},127.0.0.1:7420`,
        DOCKET_SEED: 'sample',
        DOCKET_SEED_STRESS: process.env.DOCKET_SEED_STRESS ?? '1',
      },
      600_000,
    );
  return {
    hostId,
    project,
    containerName,
    volumeName,
    imageName,
    worktreePath,
    startedAt,
    protectedContainer: (intent) =>
      intent.kind !== 'container' ||
      intent.host_id !== hostId ||
      PROTECTED_CONTAINERS.has(containerName),
    async isAuthorized(intent) {
      return intent.host_id === hostId && this.protectedContainer(intent) === false;
    },
    async engine() {
      const raw = await docker(['info', '--format', '{{.ID}}']);
      if (!raw || raw.length > 200) throw problem('docker_identity_unknown');
      return `eng_${createHash('sha256').update(raw).digest('hex').slice(0, 32)}`;
    },
    async assertVacant() {
      const named = await docker([
        'ps',
        '-a',
        '--filter',
        `name=^/${containerName}$`,
        '--format',
        '{{.ID}}',
      ]);
      const projectRows = await docker([
        'ps',
        '-a',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--format',
        '{{.ID}}',
      ]);
      if (named.trim() || projectRows.trim())
        throw Object.assign(problem('container_name_taken'), { noEffect: true });
    },
    async createContainer(key) {
      await this.assertVacant();
      try {
        await runCompose(['create', '--build', '--no-recreate', 'docket'], key);
      } catch (err) {
        console.warn(
          `Disposable e2e Compose create failed: ${err?.diagnostic ?? 'other_failure'}` +
            (err?.diagnostic === 'build_failed' && err?.outputTail ? `\n${err.outputTail}` : ''),
        );
        throw err;
      }
    },
    async inspectContainer(key) {
      const ids = (
        await docker([
          'ps',
          '-a',
          '--filter',
          `label=${E2E_REQUEST_LABEL}=${key}`,
          '--format',
          '{{.ID}}',
        ])
      )
        .split(/\r?\n/)
        .filter(Boolean);
      if (ids.length === 0) return null;
      if (ids.length !== 1) throw problem('container_identity_unknown');
      const containers = JSON.parse(await docker(['inspect', '--type', 'container', ids[0]]));
      if (!Array.isArray(containers) || containers.length !== 1)
        throw problem('container_identity_unknown');
      return containers[0];
    },
    async startContainer(id) {
      if (!CONTAINER_ID.test(id)) throw problem('container_identity_unknown');
      await docker(['start', id]);
    },
    async down(key) {
      await runCompose(
        ['down', '--volumes', ...(project === 'docket-e2e' ? [] : ['--rmi', 'all'])],
        key,
      );
    },
    async assertSoleContainer(id) {
      const rows = (
        await docker([
          'ps',
          '-a',
          '--no-trunc',
          '--filter',
          `label=com.docker.compose.project=${project}`,
          '--format',
          '{{.ID}}',
        ])
      )
        .split(/\r?\n/)
        .filter(Boolean);
      if (rows.length !== 1 || rows[0] !== id) throw problem('container_project_unknown');
    },
  };
}

/** The request label, full ID, engine and creation time must all agree before use. */
export async function verifyDockerContainer(observation, { intent, host, requireCreated = true }) {
  const name = observation?.Name?.replace(/^\//, '');
  const labels = observation?.Config?.Labels;
  const mounts = observation?.Mounts;
  if (
    !CONTAINER_ID.test(observation?.Id ?? '') ||
    name !== host.containerName ||
    PROTECTED_CONTAINERS.has(name) ||
    labels?.[E2E_REQUEST_LABEL] !== intent.request_key ||
    labels?.['com.docker.compose.project'] !== host.project ||
    labels?.['com.docker.compose.service'] !== 'docket' ||
    observation?.Config?.Image !== host.imageName ||
    !observation?.Config?.Env?.includes('DOCKET_SEED=sample') ||
    !Array.isArray(mounts) ||
    mounts.some((mount) => PROTECTED_VOLUMES.has(mount?.Name)) ||
    !mounts.some((mount) => mount?.Destination === '/data' && mount?.Name === host.volumeName) ||
    (host.worktreePath && labels?.['com.docket.e2e.managed'] !== '1') ||
    (host.worktreePath && labels?.[E2E_WORKTREE_LABEL] !== host.worktreePath) ||
    (host.startedAt && labels?.[E2E_STARTED_LABEL] !== host.startedAt) ||
    (requireCreated && observation?.State?.Status !== 'created') ||
    !Number.isFinite(Date.parse(observation?.Created ?? ''))
  )
    return null;
  return {
    kind: 'container',
    host: intent.host_id,
    engine: await host.engine(),
    container_id: observation.Id,
    created_at: new Date(observation.Created).toISOString(),
  };
}

export const captureDockerContainer = ({ docket, ledger, host, intent }) =>
  captureManaged({
    docket,
    ledger,
    host,
    intent: { ...intent, kind: 'container' },
    action: (key) => host.createContainer(key),
    inspect: (key) => host.inspectContainer(key),
    verify: verifyDockerContainer,
  });

async function holdContainerCoverage(docket) {
  try {
    await docket?.hostCoverage?.({
      kind: 'container',
      source: 'docker',
      observed_at: new Date().toISOString(),
      complete: false,
      unmatched_count: 1,
      next_actor: 'producer',
    });
  } catch {
    // The local hold remains visible to the caller even when Docket is unreachable.
  }
}

async function holdContainerResource(docket, started) {
  if (started.resource_id) {
    try {
      await docket.hostOutcome(started.resource_id, {
        request_key: started.request_key,
        outcome: 'unknown',
      });
    } catch {
      // A failed host write cannot prove a row transition. Coverage stays held.
    }
  }
  await holdContainerCoverage(docket);
}

/** CI and an unavailable register still run against a newly labelled disposable instance. */
export async function startDockerE2e({ docket, ledger, host, intent, requestKey }) {
  if (
    !TOKEN.test(requestKey) ||
    host?.protectedContainer?.({
      kind: 'container',
      host_id: host.hostId,
    }) !== false
  )
    throw problem('protected_identity');
  let resource = null;
  let captureFailed = false;
  if (intent) {
    if (intent.request_key !== requestKey || intent.host_id !== host.hostId)
      throw problem('invalid_intent');
    try {
      resource = await captureDockerContainer({ docket, ledger, host, intent });
    } catch (err) {
      if (
        [
          'protected_identity',
          'invalid_intent',
          'host_not_authorized',
          'request_conflict',
          'intent_mismatch',
          'terminal_intent',
        ].includes(err?.code)
      )
        throw err;
      if (
        err?.diagnostic === 'build_failed' &&
        (await ledger.read(requestKey))?.phase === 'no_container'
      )
        throw err;
      captureFailed = true;
    }
  }
  let observation = await host.inspectContainer(requestKey);
  if (!observation) {
    const record = intent ? await ledger.read(requestKey) : null;
    if (record?.phase === 'action_started') throw problem('container_outcome_unknown');
    let createError;
    try {
      await host.createContainer(requestKey);
    } catch (err) {
      createError = err;
      // A lost Compose response may follow a successful create. Read the same
      // request label instead of issuing another create.
    }
    observation = await host.inspectContainer(requestKey);
    if (!observation && createError?.diagnostic === 'build_failed') throw createError;
  }
  const identity = await verifyDockerContainer(observation, {
    intent: { request_key: requestKey, host_id: host.hostId },
    host,
  });
  if (!identity) throw problem('container_identity_unknown');
  if (
    resource?.custody === 'exact' &&
    (resource.state !== 'active' || resource.identity?.container_id !== identity.container_id)
  )
    throw problem('container_receipt_mismatch');
  const exact = resource?.state === 'active' && resource.custody === 'exact';
  const ledgerRecord = intent ? await ledger.read(requestKey) : null;
  if (!exact) await holdContainerCoverage(docket);
  const started = {
    request_key: requestKey,
    container_id: identity.container_id,
    resource_id: exact ? resource.id : (ledgerRecord?.resource_id ?? null),
    exact,
    coverage_hold: !exact,
    hold_reason: !exact
      ? !intent
        ? 'no_run_binding'
        : captureFailed
          ? 'register_unavailable'
          : 'no_exact_receipt'
      : null,
  };
  try {
    await host.startContainer(identity.container_id);
  } catch {
    try {
      await stopDockerE2e({ docket, host, started });
    } catch {
      throw problem('container_start_held');
    }
    throw problem('container_start_failed');
  }
  return started;
}

/** Down is allowed only for the exact labelled ID this setup created. */
export async function stopDockerE2e({ docket, host, started }) {
  try {
    const observation = await host.inspectContainer(started.request_key);
    const identity = await verifyDockerContainer(observation, {
      intent: { request_key: started.request_key, host_id: host.hostId },
      host,
      requireCreated: false,
    });
    if (!identity || identity.container_id !== started.container_id)
      throw problem('container_identity_unknown');
    await host.assertSoleContainer(identity.container_id);
    await host.down(started.request_key);
    if (await host.inspectContainer(started.request_key))
      throw problem('container_down_unverified');
    if (started.resource_id && started.exact) {
      const row = await docket.hostRelease(started.resource_id, {
        request_key: started.request_key,
      });
      if (row.state !== 'released') throw problem('container_release_unverified');
    } else if (started.resource_id) {
      // A staged but unreceipted row cannot be released. Its coverage is
      // already held; a failed outcome write cannot undo verified Docker down.
      try {
        await docket.hostOutcome(started.resource_id, {
          request_key: started.request_key,
          outcome: 'unknown',
        });
      } catch {
        // The row remains pending or held for producer reconciliation.
      }
    }
  } catch (err) {
    await holdContainerResource(docket, started);
    throw problem(
      err?.code === 'container_identity_unknown'
        ? 'container_identity_unknown'
        : 'container_teardown_held',
    );
  }
}

async function orcaCall(args, { cwd, signal } = {}) {
  const exe = orcaExecutable();
  if (!exe) throw problem('orca_unavailable');
  const output = await new Promise((resolve, reject) =>
    execFile(
      exe,
      args,
      {
        cwd,
        signal,
        shell: false,
        windowsHide: true,
        timeout: 30000,
        maxBuffer: 8 * 1024 * 1024,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^ORCA_/i.test(key)),
        ),
      },
      (err, stdout) => (err && !stdout ? reject(err) : resolve(stdout)),
    ),
  );
  let reply;
  try {
    reply = JSON.parse(output);
  } catch {
    throw problem('orca_incomplete');
  }
  if (reply?.ok !== true) {
    const err = problem(
      /^[a-z0-9_]{1,40}$/.test(reply?.error?.code ?? '') ? reply.error.code : 'orca_incomplete',
    );
    const requestId = reply?.result?.requestId ?? reply?.error?.requestId;
    if (typeof requestId === 'string' && TOKEN.test(requestId)) err.request_id = requestId;
    throw err;
  }
  return reply;
}

export function createOrcaHost({
  root,
  rootAlias,
  repoPath,
  repoId,
  hostId = 'local',
  git = createGit(),
  orca = orcaCall,
  fs,
} = {}) {
  const requestName = (key) => `managed-${key.slice(0, 40)}`;
  return {
    root,
    rootAlias,
    repoPath,
    repoId,
    hostId,
    fs,
    requestName,
    async isAuthorized(intent) {
      return (
        intent.host_id === hostId &&
        !!repoId &&
        TOKEN.test(repoId) &&
        TOKEN.test(rootAlias) &&
        !!(await confined(root, repoPath, fs))
      );
    },
    async showWorktree(id) {
      const reply = await orca(
        ['worktree', 'show', '--environment', 'local', '--worktree', `id:${id}`, '--json'],
        { cwd: repoPath },
      );
      return reply.result?.worktree;
    },
    async gitWorktreeContains(path, expectedRepo) {
      if (expectedRepo !== repoId || !(await confined(root, path, fs))) return false;
      const read = await git.read(repoPath, ['worktree', 'list', '--porcelain'], {
        timeoutMs: 15000,
      });
      return (
        !read.unknown &&
        read.status === 0 &&
        parseWorktreeList(read.stdout).some(
          (tree) =>
            tree.path.toLowerCase().replaceAll('\\', '/') ===
            path.toLowerCase().replaceAll('\\', '/'),
        )
      );
    },
    async createWorktree(key) {
      // Never attach a pre-existing name to this request, even if its path looks right.
      try {
        await orca(
          [
            'worktree',
            'show',
            '--environment',
            'local',
            '--worktree',
            `name:${requestName(key)}`,
            '--json',
          ],
          { cwd: repoPath },
        );
        throw Object.assign(problem('name_taken'), { noEffect: true });
      } catch (err) {
        if (err.code !== 'selector_not_found') throw err;
      }
      const reply = await orca(
        [
          'worktree',
          'create',
          '--environment',
          'local',
          '--repo',
          `id:${repoId}`,
          '--name',
          requestName(key),
          '--no-parent',
          '--json',
        ],
        { cwd: repoPath },
      );
      const instance_id =
        reply.result?.worktree?.identity?.instanceId ?? reply.result?.worktree?.instanceId;
      return instance_id ? { instance_id } : null;
    },
    async inspectWorktree(key, ledger) {
      const reply = await orca(
        [
          'worktree',
          'show',
          '--environment',
          'local',
          '--worktree',
          `name:${requestName(key)}`,
          '--json',
        ],
        { cwd: repoPath },
      );
      const instance = reply.result?.worktree?.identity?.instanceId;
      return instance && (!ledger?.instance_id || instance === ledger.instance_id) ? reply : null;
    },
    async startWorker(_key, { from, task, worktree, agent, briefFile }) {
      if (
        !TOKEN.test(task) ||
        !/^[a-z][a-z0-9_-]{1,39}$/.test(agent) ||
        !/^wt2:local:[A-Za-z0-9_-]+$/.test(worktree) ||
        !from ||
        !(await confined(root, briefFile, fs))
      )
        throw Object.assign(problem('worker_request_invalid'), { noEffect: true });
      const reply = await orca(
        [
          'orchestration',
          'worker-start',
          '--environment',
          'local',
          '--from',
          from,
          '--task',
          task,
          '--worktree',
          `identity:${worktree}`,
          '--agent',
          agent,
          '--json',
          '--full',
        ],
        { cwd: repoPath },
      );
      const dispatch_id = reply.result?.dispatch?.id ?? reply.result?.dispatchId;
      return dispatch_id ? { dispatch_id } : null;
    },
    async inspectWorker(_key, ledger) {
      let dispatchId = ledger?.dispatch_id;
      if (!dispatchId && ledger?.request_id) {
        const receipt = await orca(
          [
            'orchestration',
            'request-show',
            '--environment',
            'local',
            '--request',
            ledger.request_id,
            '--json',
            '--full',
          ],
          { cwd: repoPath },
        );
        if (receipt.result?.state !== 'completed') return null;
        dispatchId = receipt.result?.receipt?.dispatch?.id ?? receipt.result?.result?.dispatch?.id;
      }
      if (!dispatchId) return null;
      return orca(
        [
          'orchestration',
          'worker-show',
          '--environment',
          'local',
          '--dispatch',
          dispatchId,
          '--json',
          '--full',
        ],
        { cwd: repoPath },
      );
    },
  };
}

export const captureOrcaWorktree = ({ docket, ledger, host, intent }) =>
  captureManaged({
    docket,
    ledger,
    host,
    intent: { ...intent, kind: 'worktree' },
    action: (key) => host.createWorktree(key),
    inspect: (key, record) => host.inspectWorktree(key, record),
    verify: verifyWorktree,
  });
export async function captureOrcaWorker({
  docket,
  ledger,
  host,
  intent,
  start,
  worktreeResourceId,
}) {
  if (!TOKEN.test(worktreeResourceId ?? '') || typeof docket.hostList !== 'function')
    throw problem('worktree_custody_unknown');
  let worktreeResource = null,
    cursor = 'rrg_';
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({
      run_id: intent.run_id,
      kind: 'worktree',
      limit: '100',
      cursor,
    });
    const result = await docket.hostList(query);
    worktreeResource = result?.rows?.find((r) => r.id === worktreeResourceId) ?? null;
    if (worktreeResource || !result?.next_cursor) break;
    cursor = result.next_cursor;
  }
  if (
    worktreeResource?.kind !== 'worktree' ||
    worktreeResource.state !== 'active' ||
    worktreeResource.custody !== 'exact' ||
    worktreeResource.lease_recheck_due === true ||
    worktreeResource.item_id !== intent.item_id ||
    worktreeResource.run_id !== intent.run_id ||
    worktreeResource.identity?.host !== intent.host_id ||
    worktreeResource.identity?.repo?.repo_id !== host.repoId ||
    worktreeResource.identity?.repo?.root !== host.rootAlias ||
    worktreeResource.identity?.worktree?.root !== host.rootAlias ||
    start?.worktree !== `wt2:${intent.host_id}:${worktreeResource.identity?.instance}`
  )
    throw problem('worktree_custody_unknown');
  return captureManaged({
    docket,
    ledger,
    host,
    intent: { ...intent, kind: 'worker' },
    action: (key) => host.startWorker(key, start),
    inspect: (key, record) => host.inspectWorker(key, record),
    verify: async (observation, context) => {
      const identity = await verifyWorker(observation, context);
      return identity?.orca_task === start.task &&
        identity.workspace_instance === worktreeResource.identity.instance
        ? identity
        : null;
    },
  });
}

async function orcaWorktrees(signal) {
  const exe = orcaExecutable();
  if (!exe) return null;
  const output = await new Promise((resolve, reject) =>
    execFile(
      exe,
      ['worktree', 'list', '--json'],
      {
        windowsHide: true,
        shell: false,
        timeout: 20000,
        maxBuffer: 8 * 1024 * 1024,
        signal,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^ORCA_/i.test(key)),
        ),
      },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    ),
  ).catch(() => null);
  if (!output) return null;
  try {
    return JSON.parse(output);
  } catch {
    return null;
  }
}

async function exactRegisterRows(docket, signal) {
  const rows = [];
  let cursor = 'rrg_';
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ limit: '100' });
    query.set('cursor', cursor);
    const result = await docket.hostList(query, { signal });
    if (!Array.isArray(result?.rows)) return null;
    rows.push(...result.rows.filter((r) => r.custody === 'exact' && r.state === 'active'));
    if (!result.next_cursor) return rows;
    cursor = result.next_cursor;
  }
  return null;
}

export async function inventoryWorktrees({ docket, signal }, options = {}) {
  const root = options.root ?? process.env.DOCKET_SYNC_WORKTREE_ROOT;
  if (!root || !safeLocalPath(root) || (await (options.linkCheck ?? linkCheck)(root)) !== 'ok')
    return null;
  const [reply, exact] = await Promise.all([
    options.orcaList?.(signal) ?? orcaWorktrees(signal),
    exactRegisterRows(docket, signal),
  ]);
  const list = reply?.result;
  if (
    !exact ||
    reply?.ok !== true ||
    list?.truncated !== false ||
    list?.hostScope?.omittedHostIds?.length ||
    !Array.isArray(list.worktrees) ||
    list.worktrees.length > 1000
  )
    return null;
  const owned = new Set(
    exact
      .filter((r) => r.kind === 'worktree')
      .map((r) => `${r.identity?.host}:${r.identity?.instance}:${r.identity?.repo?.repo_id}`),
  );
  let unmatched = 0;
  let complete = true;
  for (const tree of list.worktrees) {
    if (tree.isMainWorktree || tree.hostId !== 'local') continue;
    if (!tree.path || !underRoot(root, tree.path)) {
      complete = false;
      continue;
    }
    const relativePath = await (options.confined ?? confined)(root, tree.path);
    if (!relativePath) {
      complete = false;
      unmatched++;
      continue;
    }
    const key = `${tree.hostId}:${tree.identity?.instanceId}:${tree.repoId}`;
    if (!owned.has(key)) unmatched++;
  }
  return { complete, unmatched_count: unmatched };
}

export async function inventoryWorkers({ docket, signal }, options = {}) {
  const root = options.root ?? process.env.DOCKET_SYNC_WORKTREE_ROOT;
  if (!root || !safeLocalPath(root) || (await (options.linkCheck ?? linkCheck)(root)) !== 'ok')
    return null;
  const exact = await exactRegisterRows(docket, signal);
  if (!exact) return null;
  const owned = new Set(exact.filter((r) => r.kind === 'worker').map((r) => r.identity?.dispatch));
  let unmatched = 0;
  let complete = true;
  for (const state of ['active', 'retained', 'reclaimable', 'release_pending', 'release_unknown']) {
    let cursor = null;
    for (let page = 0; page < 5; page++) {
      const args = [
        'orchestration',
        'worker-list',
        '--environment',
        'local',
        '--terminal-state',
        state,
        '--limit',
        '100',
        '--json',
      ];
      if (cursor) args.push('--cursor', cursor);
      const reply = options.orcaList
        ? await options.orcaList(args, signal)
        : await orcaCall(args, { signal });
      if (
        !Array.isArray(reply?.result?.workers) ||
        reply.result.workers.length > 100 ||
        reply.result?.scope?.source !== 'all'
      )
        return null;
      for (const worker of reply.result.workers) {
        if (worker.host !== 'local') continue;
        if (typeof worker.workspace !== 'string') {
          complete = false;
          continue;
        }
        const path = worker.workspace.split('::')[1];
        if (!path || !underRoot(root, path)) {
          complete = false;
          continue;
        }
        if (!(await (options.confined ?? confined)(root, path)) || !owned.has(worker.dispatchId))
          unmatched++;
      }
      cursor = reply.result.nextCursor;
      if (!cursor) break;
      if (page === 4) return { complete: false, unmatched_count: unmatched };
    }
  }
  return { complete, unmatched_count: unmatched };
}

/** Read-only e2e Compose census. Other Docker paths remain a named coverage hold. */
export async function inventoryContainers({ docket, signal }, options = {}) {
  const docker = options.docker ?? dockerCall;
  const [exact, raw, legacyRaw, engineRaw] = await Promise.all([
    exactRegisterRows(docket, signal),
    docker([
      'ps',
      '-a',
      '--no-trunc',
      '--filter',
      'label=com.docket.e2e.managed=1',
      '--format',
      '{{.ID}}|{{.Names}}',
    ]),
    docker([
      'ps',
      '-a',
      '--no-trunc',
      '--filter',
      'label=com.docker.compose.project=docket-e2e',
      '--format',
      '{{.ID}}|{{.Names}}',
    ]),
    docker(['info', '--format', '{{.ID}}']),
  ]);
  if (!exact || !engineRaw || engineRaw.length > 200) return null;
  const engine = `eng_${createHash('sha256').update(engineRaw).digest('hex').slice(0, 32)}`;
  const lines = [
    ...new Set([raw, legacyRaw].flatMap((value) => value?.split(/\r?\n/).filter(Boolean) ?? [])),
  ];
  if (lines.length > 1000) return null;
  const owned = new Set(
    exact
      .filter(
        (row) =>
          row.kind === 'container' &&
          row.identity?.host === 'local' &&
          row.identity?.engine === engine,
      )
      .map((row) => row.identity.container_id),
  );
  let unmatched = 0;
  for (const line of lines) {
    const [id, name, ...extra] = line.split('|');
    if (!CONTAINER_ID.test(id ?? '') || !name || extra.length) return null;
    if (PROTECTED_CONTAINERS.has(name)) continue;
    if (!owned.has(id)) unmatched++;
  }
  return { complete: false, unmatched_count: unmatched };
}

export async function collect({ docket, state, signal }, options = {}) {
  const now = new Date().toISOString();
  const rows = [];
  for (const kind of KINDS) {
    let observation = null;
    try {
      observation = options.inventory
        ? await options.inventory(kind, { docket, signal })
        : kind === 'worktree'
          ? await inventoryWorktrees({ docket, signal })
          : kind === 'worker'
            ? await inventoryWorkers({ docket, signal })
            : kind === 'container'
              ? await inventoryContainers({ docket, signal })
              : null;
    } catch {
      /* incomplete */
    }
    const record = {
      kind,
      source: SOURCE[kind],
      observed_at: now,
      complete: observation?.complete === true,
      unmatched_count: Math.min(10000, Math.max(0, observation?.unmatched_count ?? 0)),
      next_actor: kind === 'worker' ? 'coordinator' : 'producer',
    };
    await docket.hostCoverage(record, { signal });
    rows.push(record);
  }
  return {
    records: [],
    state: {
      ...state,
      last_observed_at: now,
      held: rows.filter((r) => !r.complete || r.unmatched_count > 0).length,
    },
  };
}

export default { name, intervalMs, independent, local, enabled, collect };
