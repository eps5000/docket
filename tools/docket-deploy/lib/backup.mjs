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
export async function takeBackup(sys, cfg, { stageOnly = false } = {}) {
  const prior = await listBackups(sys, cfg.container);
  const r = await sys.run(
    'docker',
    ['exec', cfg.container, 'docket', 'backup', 'now', ...(stageOnly ? ['--stage'] : [])],
    {
      timeout: 300_000,
    },
  );
  const m = r.stdout.match(/(?:Stage backup|Backup) written and verified: (\S+)/);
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
      stageOnly
        ? `stat -c %s /data/backups/${archive}`
        : `cat /data/backups/status.json; echo; stat -c %s /data/backups/${archive}`,
    ],
    { timeout: 30_000 },
  );
  if (!stageOnly && (!st.includes(archive) || !/"last_error":\s*null/.test(st))) {
    throw new Error(`backup receipt not clean: ${st.trim().slice(0, 300)}`);
  }
  const bytes = Number(st.trim().split('\n').pop());
  const now = await listBackups(sys, cfg.container);
  const missing = prior.filter((n) => !now.includes(n));
  if (missing.length) throw new Error(`earlier backups no longer present: ${missing.join(', ')}`);
  if (stageOnly && (prior.includes(archive) || now.length !== prior.length + 1))
    throw new Error('stage backup did not add exactly one new archive');
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('backup archive is empty');
  return { archive, bytes, prior: prior.length, stageOnly };
}
