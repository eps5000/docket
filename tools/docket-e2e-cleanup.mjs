#!/usr/bin/env node
/** List and remove only old labelled disposable e2e instances whose worktree is gone. */
import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { promisify } from 'node:util';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const FULL_ID = /^[a-f0-9]{64}$/;
const PROJECT = /^docket-e2e-[a-z0-9-]{1,48}$/;
const PROTECTED = new Set(['docket-data', 'tasklite-data', 'docket-dev-data']);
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

function inspectStale(row, { now, pathExists, minimumAgeMs }) {
  const labels = row?.Config?.Labels;
  const project = labels?.['com.docker.compose.project'];
  const worktree = labels?.['com.docket.e2e.worktree'];
  const started = Date.parse(labels?.['com.docket.e2e.started'] ?? '');
  const created = Date.parse(row?.Created ?? '');
  const volume = `${project}-data`;
  if (
    !FULL_ID.test(row?.Id ?? '') ||
    !PROJECT.test(project ?? '') ||
    row?.Name !== `/${project}` ||
    row?.Config?.Image !== 'docket:e2e' ||
    !row?.Config?.Env?.includes('DOCKET_SEED=sample') ||
    labels?.['com.docket.e2e.managed'] !== '1' ||
    labels?.['com.docker.compose.service'] !== 'docket' ||
    !/^req_[A-Za-z0-9_-]{12,}$|^request_[A-Za-z0-9_-]{8,}$/.test(
      labels?.['com.docket.e2e.request'] ?? '',
    ) ||
    !worktree ||
    !isAbsolute(worktree) ||
    !Number.isFinite(started) ||
    !Number.isFinite(created) ||
    started > created ||
    created - started > 10 * 60 * 1000 ||
    now.getTime() - started < minimumAgeMs ||
    pathExists(worktree) ||
    PROTECTED.has(volume) ||
    !Array.isArray(row?.Mounts) ||
    !row.Mounts.some((mount) => mount?.Destination === '/data' && mount?.Name === volume)
  )
    return null;
  return { id: row.Id, project, volume, worktree, startedAt: new Date(started).toISOString() };
}

export async function listStaleContainers({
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
  const stale = [];
  for (const id of ids) {
    const rows = JSON.parse(await docker(['inspect', '--type', 'container', id]));
    if (!Array.isArray(rows) || rows.length !== 1) continue;
    const candidate = inspectStale(rows[0], { now, pathExists, minimumAgeMs });
    if (candidate?.id === id) stale.push(candidate);
  }
  return stale;
}

export async function removeStaleContainer(id, options = {}) {
  if (!FULL_ID.test(id)) throw new Error('container_id_invalid');
  if ((options.minimumAgeMs ?? MIN_AGE_MS) < MIN_AGE_MS) throw new Error('minimum_age_too_short');
  const { docker = dockerCall, pathExists = worktreeExists } = options;
  const rows = JSON.parse(await docker(['inspect', '--type', 'container', id]));
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('container_identity_unknown');
  const labels = rows[0]?.Config?.Labels;
  const worktree = labels?.['com.docket.e2e.worktree'];
  if (worktree && pathExists(worktree)) throw new Error('worktree_still_exists');
  const stale = inspectStale(rows[0], {
    now: options.now ?? new Date(),
    pathExists,
    minimumAgeMs: options.minimumAgeMs ?? MIN_AGE_MS,
  });
  if (!stale || stale.id !== id) throw new Error('container_not_proven_stale');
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
  return stale;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const [action, id] = process.argv.slice(2);
    if (action === 'list' && !id) {
      console.log(JSON.stringify(await listStaleContainers()));
    } else if (action === 'remove' && id) {
      console.log(JSON.stringify(await removeStaleContainer(id)));
    } else {
      throw new Error('usage: node tools/docket-e2e-cleanup.mjs list | remove <full-container-id>');
    }
  } catch (error) {
    console.error(`E2E cleanup held: ${error?.message ?? 'unknown'}`);
    process.exitCode = 1;
  }
}
