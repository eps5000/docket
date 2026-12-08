/** Host-only coordinator helper: node tools/docket-producer-replace.mjs DKT-1 new-producer */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const epic = process.argv[2];
const producer = process.argv[3];
if (
  !/^[A-Z]{2,5}-\d+$/.test(epic ?? '') ||
  !producer ||
  producer.length > 40 ||
  process.argv.length !== 4
) {
  process.stderr.write('Usage: node tools/docket-producer-replace.mjs EPIC-ID NEW-PRODUCER\n');
  process.exitCode = 2;
} else {
  const base = process.env.DOCKET_BASE_URL ?? 'http://127.0.0.1:7420';
  const target = new URL(base);
  if (
    target.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
    target.username ||
    target.password ||
    target.pathname !== '/' ||
    target.search ||
    target.hash
  ) {
    process.stderr.write('producer_replace_requires_local_docket\n');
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
      const response = await fetch(new URL('/agent/producer-replace', target), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-docket-host-capability': key,
        },
        body: JSON.stringify({ epic, producer }),
      });
      const result = await response.json();
      if (!response.ok) {
        process.stderr.write(
          `${result?.error?.code ?? 'producer_replace_refused'}: ${result?.error?.message ?? 'Docket refused replacement'}\n`,
        );
        process.exitCode = 1;
      } else {
        process.stdout.write(
          `${result.epic}: ${result.old_producer} -> ${result.producer}${result.replayed ? ' (already recorded)' : ''}\n`,
        );
      }
    } catch {
      process.stderr.write('producer_replace_unavailable\n');
      process.exitCode = 1;
    }
  }
}
