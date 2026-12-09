#!/usr/bin/env node
/** List managed e2e instances; remove an old exact instance after explicit stale confirmation. */
import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { promisify } from 'node:util';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const FULL_ID = /^[a-f0-9]{64}$/;
const PROJECT = /^docket-e2e-[a-z0-9-]{1,48}$/;
const MIN_AGE_MS = 6 * 60 * 60 * 1000;

function worktreeExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function dockerCall(args) {
  const { stdout } = await exec('docker', args, {
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout.trim();
}

function inspectManaged(row, { now, pathExists, minimumAgeMs }) {
  const labels = row?.Config?.Labels;
  const project = labels?.['com.docker.compose.project'];
  const worktree = labels?.['com.docket.e2e.worktree'];
  const started = Date.parse(labels?.['com.docket.e2e.started'] ?? '');
  const created = Date.parse(row?.Created ?? '');
  const volume = `${project}-data`;
  const expectedImage = `docket:e2e-${project?.slice('docket-e2e-'.length)}`;
  const identityValid =
    FULL_ID.test(row?.Id ?? '') &&
    PROJECT.test(project ?? '') &&
    row?.Name === `/${project}` &&
    row?.Config?.Image === expectedImage &&
    row?.Config?.Env?.includes('DOCKET_SEED=sample') &&
    labels?.['com.docket.e2e.managed'] === '1' &&
    labels?.['com.docker.compose.service'] === 'docket' &&
    /^req_[A-Za-z0-9_-]{12,}$|^request_[A-Za-z0-9_-]{8,}$/.test(
      labels?.['com.docket.e2e.request'] ?? '',
    ) &&
    !!worktree &&
    isAbsolute(worktree) &&
    Number.isFinite(started) &&
    Number.isFinite(created) &&
    Array.isArray(row?.Mounts) &&
    row.Mounts.some((mount) => mount?.Destination === '/data' && mount?.Name === volume);
  const reasons = [];
  if (!identityValid) reasons.push('identity_unverified');
  if (identityValid) {
    if (started > created || created - started > 10 * 60 * 1000) reasons.push('build_window');
    if (now.getTime() - started < minimumAgeMs) reasons.push('too_young');
    try {
      if (pathExists(worktree)) reasons.push('worktree_live');
    } catch {
      reasons.push('worktree_unknown');
    }
  }
  return {
    id: row?.Id,
    project: identityValid ? project : null,
    image: identityValid ? expectedImage : null,
    volume: identityValid ? volume : null,
    worktree: identityValid ? worktree : null,
    startedAt: identityValid ? new Date(started).toISOString() : null,
    reasons,
  };
}

export async function listManagedContainers({
  docker = dockerCall,
  now = new Date(),
  pathExists = worktreeExists,
  minimumAgeMs = MIN_AGE_MS,
} = {}) {
  if (minimumAgeMs < MIN_AGE_MS) throw new Error('minimum_age_too_short');
  const raw = await docker([
    'ps',
    '-a',
    '--no-trunc',
    '--filter',
    'label=com.docket.e2e.managed=1',
    '--format',
    '{{.ID}}',
  ]);
  const ids = raw ? raw.split(/\r?\n/).filter(Boolean) : [];
  if (ids.length > 1000 || ids.some((id) => !FULL_ID.test(id)))
    throw new Error('container_census_unknown');
  const managed = [];
  for (const id of ids) {
    const rows = JSON.parse(await docker(['inspect', '--type', 'container', id]));
    if (!Array.isArray(rows) || rows.length !== 1) {
      managed.push({ id, reasons: ['identity_unverified'] });
      continue;
    }
    const candidate = inspectManaged(rows[0], { now, pathExists, minimumAgeMs });
    managed.push(candidate.id === id ? candidate : { id, reasons: ['identity_unverified'] });
  }
  return managed;
}

export async function removeStaleContainer(id, options = {}) {
  if (!FULL_ID.test(id)) throw new Error('container_id_invalid');
  if (options.confirmedStale !== true) throw new Error('stale_confirmation_required');
  if ((options.minimumAgeMs ?? MIN_AGE_MS) < MIN_AGE_MS) throw new Error('minimum_age_too_short');
  const { docker = dockerCall, pathExists = worktreeExists } = options;
  const rows = JSON.parse(await docker(['inspect', '--type', 'container', id]));
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('container_identity_unknown');
  const stale = inspectManaged(rows[0], {
    now: options.now ?? new Date(),
    pathExists,
    minimumAgeMs: options.minimumAgeMs ?? MIN_AGE_MS,
  });
  if (stale.id !== id || stale.reasons.some((reason) => reason !== 'worktree_live'))
    throw new Error('container_not_proven_stale');
  const mounted = await docker([
    'ps',
    '-a',
    '--no-trunc',
    '--filter',
    `volume=${stale.volume}`,
    '--format',
    '{{.ID}}',
  ]);
  if (mounted.trim() !== id) throw new Error('volume_shared_or_unknown');
  await docker(['rm', '-f', id]);
  await docker(['volume', 'rm', stale.volume]);
  await docker(['image', 'rm', stale.image]);
  return stale;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const [action, id, confirmation] = process.argv.slice(2);
    if (action === 'list' && !id) {
      console.log(JSON.stringify(await listManagedContainers()));
    } else if (action === 'remove' && id && confirmation === '--confirm-stale') {
      console.log(JSON.stringify(await removeStaleContainer(id, { confirmedStale: true })));
    } else {
      throw new Error(
        'usage: node tools/docket-e2e-cleanup.mjs list | remove <full-container-id> --confirm-stale',
      );
    }
  } catch (error) {
    console.error(`E2E cleanup held: ${error?.message ?? 'unknown'}`);
    process.exitCode = 1;
  }
}
