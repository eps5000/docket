/**
 * Backup (FR-005): a verified `docket backup now` before any change. The receipt
 * must be clean; earlier backups may disappear only under the service's
 * configured retention policy.
 */
import { must } from './proc.mjs';
import { join } from 'node:path';
import * as path from 'node:path';

async function listBackups(sys, container) {
  const out = await must(sys, 'docker', ['exec', container, 'sh', '-c', 'ls -1 /data/backups'], {
    timeout: 30_000,
  });
  return out.split(/\s+/).filter((n) => n.endsWith('.tar.gz'));
}

// Run the same name parser and local-time cutoff as server/src/jobs/backup.ts in
// the container, so a host in another timezone cannot misclassify an archive.
export const RETENTION_CHECK = `
const [daysRaw, nowRaw, ...names] = process.argv.slice(1);
const days = Number(daysRaw);
const now = Date.parse(nowRaw);
if (!Number.isInteger(days) || days < 1 || !Number.isFinite(now)) process.exit(1);
const cutoff = now - days * 86_400_000;
const expired = [];
for (const name of names) {
  const match = /^(?:docket|tasklite)-(\\d{8})-(\\d{4}|\\d{6})(?:-(\\d+))?\\.tar\\.gz$/.exec(name);
  if (!match) continue;
  const date = match[1], time = match[2];
  const taken = new Date(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1,
    Number(date.slice(6, 8)), Number(time.slice(0, 2)), Number(time.slice(2, 4)),
    time.length === 6 ? Number(time.slice(4, 6)) : 0);
  if (taken.getTime() < cutoff) expired.push(name);
}
process.stdout.write(JSON.stringify(expired));`;

/** Returns the archive, bytes and prior-backup counts; throws with the reason to hold. */
export async function takeBackup(sys, cfg) {
  const prior = await listBackups(sys, cfg.container);
  const r = await sys.run('docker', ['exec', cfg.container, 'docket', 'backup', 'now'], {
    timeout: 300_000,
  });
  const m = r.stdout.match(/Backup written and verified: (\S+)/);
  if (r.code !== 0 || !m)
    throw new Error(`backup failed: ${(r.stdout + r.stderr).trim().slice(-300)}`);
  const archive = m[1].split('/').pop();
  if (!/^[\w.-]+\.tar\.gz$/.test(archive)) throw new Error(`unexpected backup name ${archive}`);
  const daysMatch = r.stdout.match(/^Kept (\d+) days in \/data\/backups\.$/m);
  const keepDays = daysMatch ? Number(daysMatch[1]) : NaN;
  if (!Number.isSafeInteger(keepDays) || keepDays < 1)
    throw new Error('backup retention policy is not confirmed');
  const st = await must(
    sys,
    'docker',
    [
      'exec',
      cfg.container,
      'sh',
      '-c',
      `cat /data/backups/status.json; echo; stat -c %s /data/backups/${archive}`,
    ],
    { timeout: 30_000 },
  );
  const receiptLines = st.trim().split('\n');
  const bytes = Number(receiptLines.pop());
  let status;
  try {
    status = JSON.parse(receiptLines.join('\n'));
  } catch {
    throw new Error('backup receipt is invalid');
  }
  if (
    status?.volume?.last_archive !== archive ||
    status.volume.last_error !== null ||
    !Number.isFinite(Date.parse(status.volume.last_success_at))
  ) {
    throw new Error(`backup receipt not clean: ${st.trim().slice(0, 300)}`);
  }
  const now = await listBackups(sys, cfg.container);
  const missing = prior.filter((n) => !now.includes(n));
  if (missing.length) {
    const expired = JSON.parse(
      await must(
        sys,
        'docker',
        [
          'exec',
          cfg.container,
          'node',
          '-e',
          RETENTION_CHECK,
          '--',
          String(keepDays),
          status.volume.last_success_at,
          ...missing,
        ],
        { timeout: 30_000 },
      ),
    );
    if (!Array.isArray(expired) || missing.some((name) => !expired.includes(name)))
      throw new Error(`earlier backups no longer present: ${missing.join(', ')}`);
  }
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('backup archive is empty');
  return {
    archive,
    bytes,
    prior: prior.length,
    kept: prior.length - missing.length,
    pruned: missing.length,
  };
}

/** Candidate CLI snapshots a read-only production mount into host scratch. */
export async function verifyStageSource(sys, cfg) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(cfg.volume))
    throw new Error('production source must be a named Docker volume, never a socket or pipe path');
  const raw = await must(sys, 'docker', [
    'volume',
    'inspect',
    cfg.volume,
    '--format',
    '{{json .}}',
  ]);
  let volume;
  try {
    volume = JSON.parse(raw);
  } catch {
    throw new Error('production Docker volume inspection is invalid');
  }
  const mountpoint = volume?.Mountpoint;
  const p = sys.platform === 'win32' ? path.win32 : path.posix;
  if (
    volume?.Name !== cfg.volume ||
    volume?.Driver !== 'local' ||
    (volume?.Options && Object.keys(volume.Options).length > 0) ||
    typeof mountpoint !== 'string' ||
    !p.isAbsolute(mountpoint) ||
    /(?:^|[/\\])[^/\\]*\.sock(?:$|[/\\])|(?:^|[/\\])pipe(?:[/\\]|$)/i.test(mountpoint)
  ) {
    throw new Error('production source is not an ordinary named Docker volume');
  }
  const mounts = JSON.parse(
    await must(sys, 'docker', ['inspect', cfg.container, '--format', '{{json .Mounts}}']),
  );
  if (
    !Array.isArray(mounts) ||
    !mounts.some((m) => m.Type === 'volume' && m.Name === cfg.volume && m.Destination === '/data')
  )
    throw new Error('production container does not use the verified named data volume');
  const overlap = (a, b) => {
    const rel = p.relative(a, b);
    return !rel || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
  };
  const scratchRoot = sys.realpath(cfg.stateDir);
  if (overlap(scratchRoot, mountpoint) || overlap(mountpoint, scratchRoot))
    throw new Error('stage scratch overlaps the production volume mountpoint');
  return { mountpoint };
}

export async function stageBackup(sys, cfg, { ref, hostDir, mountpoint }) {
  const p = sys.platform === 'win32' ? path.win32 : path.posix;
  const scratch = sys.realpath(hostDir);
  const rel = p.relative(p.resolve(mountpoint), p.resolve(scratch));
  if (!rel || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel)))
    throw new Error('stage scratch overlaps the production volume mountpoint');
  const args = [
    'run',
    '--rm',
    '--pull',
    'never',
    '--network',
    'none',
    '--read-only',
    '--user',
    'root',
    '-v',
    `${cfg.volume}:/data:ro`,
    '-v',
    `${hostDir}:/out`,
    '--entrypoint',
    'docket',
    ref,
    'backup',
    'now',
    '--stage',
    '--out',
    '/out',
  ];
  const r = await sys.run('docker', args, { timeout: 300_000 });
  const m = r.stdout.match(/Stage backup written and verified: \/out\/(\S+\.tar\.gz)/);
  if (r.code !== 0 || !m)
    throw new Error(`stage backup failed: ${(r.stdout + r.stderr).trim().slice(-300)}`);
  const archive = m[1];
  if (!/^[\w.-]+\.tar\.gz$/.test(archive)) throw new Error('unexpected stage backup name');
  const bytes = sys.statFile(join(hostDir, archive)).size;
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('stage backup archive is empty');
  return { archive, bytes, hostDir, source: 'candidate image over read-only production volume' };
}
