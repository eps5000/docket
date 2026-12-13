import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { hostCapabilityPath } from '../docket.mjs';
import { sweepBoxes } from './boxes.mjs';

/** One bounded sweep. The host inventory decides ownership; the provider list only observes. */
export async function runBoxCleanup(config) {
  const root = (config.baseUrl || 'http://127.0.0.1:7420').replace(/\/+$/, '');
  if (!/^http:\/\/(127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(root))
    throw new Error('Box cleanup requires loopback Docket');
  const capability =
    config.hostCapability ||
    (await readFile(config.capabilityFile || hostCapabilityPath(), 'utf8')).trim();
  const fetchImpl = config.fetchImpl || fetch;
  const headers = { 'x-docket-host-capability': capability, accept: 'application/json' };
  const inventory = await fetchImpl(`${root}/agent/boxes/cleanup`, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!inventory.ok) throw new Error(`Box cleanup inventory refused (${inventory.status})`);
  const { providers, records } = await inventory.json();
  if (!Array.isArray(providers) || !Array.isArray(records))
    throw new Error('Invalid box cleanup inventory');
  const result = await sweepBoxes({
    providers,
    records,
    command: config.command,
    clock: config.clock,
  });
  const byName = new Map(records.map((record) => [record.box_name, record]));
  for (const [event, names] of [
    ['deleted', result.deleted],
    ['failed', result.failed],
  ]) {
    for (const name of names) {
      const record = byName.get(name);
      if (!record || record.state !== 'ended') throw new Error('Box cleanup ownership changed');
      const now = config.clock?.now?.() ?? Date.now();
      const hours =
        Math.max(0, now - Date.parse(record.box_observed_at || record.created_at)) / 3_600_000;
      const response = await fetchImpl(`${root}/agent/boxes/cleanup`, {
        method: 'POST',
        redirect: 'error',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: randomUUID(),
          dispatch_id: record.dispatch_id,
          provider: record.provider,
          box_name: name,
          event,
          ...(event === 'deleted' ? { box_hours: hours } : {}),
          observed_at: new Date(now).toISOString(),
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`Box cleanup report refused (${response.status})`);
    }
  }
  return result;
}
