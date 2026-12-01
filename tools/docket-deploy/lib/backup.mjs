/**
 * Backup (FR-005): a verified `docket backup now` before any change. The receipt
 * must be clean and every earlier backup must still be there afterwards.
 */
import { must } from './proc.mjs';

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
  return { archive, bytes, prior: prior.length };
}

/** Stage uses only an existing, verified backup no more than ten minutes old. */
export async function recentBackup(sys, cfg) {
  const receipt = await must(
    sys,
    'docker',
    ['exec', cfg.container, 'sh', '-c', 'cat /data/backups/status.json'],
    { timeout: 30_000 },
  );
  let volume;
  try {
    volume = JSON.parse(receipt).volume;
  } catch {
    throw new Error('production backup receipt is invalid');
  }
  const archive = volume?.last_archive;
  const at = volume?.last_success_at;
  const age = sys.now() - Date.parse(at);
  if (
    volume?.last_error !== null ||
    !/^[\w.-]+\.tar\.gz$/.test(archive ?? '') ||
    !Number.isFinite(age) ||
    age < 0 ||
    age > 10 * 60_000
  ) {
    throw new Error('no clean production backup from the last 10 minutes; stage held');
  }
  const archives = await listBackups(sys, cfg.container);
  if (!archives.includes(archive)) throw new Error('recent production backup archive is missing');
  const bytes = Number(
    (
      await must(
        sys,
        'docker',
        ['exec', cfg.container, 'sh', '-c', `stat -c %s /data/backups/${archive}`],
        { timeout: 30_000 },
      )
    ).trim(),
  );
  if (!Number.isSafeInteger(bytes) || bytes <= 0)
    throw new Error('recent production backup archive is empty');
  return { archive, bytes, prior: archives.length - 1, at, reused: true };
}
