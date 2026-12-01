/**
 * Backup (FR-005): a verified `docket backup now` before any change. The receipt
 * must be clean and every earlier backup must still be there afterwards.
 */
import { must } from './proc.mjs';
import { join } from 'node:path';

async function listBackups(sys, container) {
  const out = await must(sys, 'docker', ['exec', container, 'sh', '-c', 'ls -1 /data/backups'], {
    timeout: 30_000,
  });
  return out.split(/\s+/).filter((n) => n.endsWith('.tar.gz'));
}

/** Returns `{ archive, bytes, prior }`; throws with the reason to hold. */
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
  if (!st.includes(archive) || !/"last_error":\s*null/.test(st)) {
    throw new Error(`backup receipt not clean: ${st.trim().slice(0, 300)}`);
  }
  const bytes = Number(st.trim().split('\n').pop());
  const now = await listBackups(sys, cfg.container);
  const missing = prior.filter((n) => !now.includes(n));
  if (missing.length) throw new Error(`earlier backups no longer present: ${missing.join(', ')}`);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('backup archive is empty');
  return { archive, bytes, prior: prior.length };
}

/** Candidate CLI snapshots a read-only production mount into host scratch. */
export async function stageBackup(sys, cfg, { ref, hostDir }) {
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
