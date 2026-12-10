/** Host-only coordinator recovery: node tools/docket-lead-release.mjs DKT-226 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const id = process.argv[2];
const reason = process.argv[3] ?? 'Host coordinator verified stale standalone lead.';
if (
  !/^[A-Z]{2,5}-\d+$/.test(id ?? '') ||
  !reason.trim() ||
  reason.length > 500 ||
  process.argv.length > 4
) {
  process.stderr.write('Usage: node tools/docket-lead-release.mjs ITEM-ID [REASON]\n');
  process.exitCode = 2;
} else {
  const target = new URL(process.env.DOCKET_BASE_URL ?? 'http://127.0.0.1:7420');
  if (
    target.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
    target.username ||
    target.password ||
    target.pathname !== '/' ||
    target.search ||
    target.hash
  ) {
    process.stderr.write('lead_release_requires_local_docket\n');
    process.exitCode = 2;
  } else {
    const keyFile =
      process.env.DOCKET_SYNC_HOST_KEY_FILE ??
      (process.env.DOCKET_SYNC_HOME
        ? join(process.env.DOCKET_SYNC_HOME, 'host-capability')
        : process.env.LOCALAPPDATA
          ? join(process.env.LOCALAPPDATA, 'docket-sync', 'host-capability')
          : null);
    try {
      if (!keyFile) throw new Error('host_capability_absent');
      const key = (await readFile(keyFile, 'utf8')).trim();
      if (key.length < 32) throw new Error('host_capability_invalid');
      const response = await fetch(new URL('/agent/standalone-lead-release', target), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-docket-host-capability': key,
        },
        body: JSON.stringify({ id, reason }),
      });
      const result = await response.json();
      if (!response.ok) {
        process.stderr.write(
          `${result?.error?.code ?? 'lead_release_refused'}: ${result?.error?.message ?? 'Docket refused release'}\n`,
        );
        process.exitCode = 1;
      } else {
        process.stdout.write(
          `${result.id}: released ${result.released_run_id}; re-claim the ticket\n`,
        );
      }
    } catch {
      process.stderr.write('lead_release_unavailable\n');
      process.exitCode = 1;
    }
  }
}
