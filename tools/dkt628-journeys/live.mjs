import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { withJourney, journeys } from './journeys.mjs';

const [id, rawPort, run_id] = process.argv.slice(2);
assert(
  journeys.some((j) => j.id === id) && /^run_[A-Z0-9]+$/.test(run_id),
  'Expected J1–J5, a free local port and a new child run ID',
);
const port = Number(rawPort);
const { observe } = await import('./' + id + '.mjs');
const trace = join(mkdtempSync(join(tmpdir(), 'journey-628-')), id + '.jsonl');
console.log(trace);

// Synchronous because the resource must be recorded before fixture traffic.
// Only the work record uses the default control channel.
function heartbeat(payload) {
  const script = `
 (async()=>{
   const c=await require('/workspaces/_producer/docket-mcp.cjs')({clientName:'dkt-628-journeys'});
   try {
     const r=await c.call('heartbeat',JSON.parse(process.argv[1]));
     console.log(JSON.stringify(r.structuredContent??r));
   } finally {await c.close()}
 })()`;
  const result = JSON.parse(
    execFileSync(process.execPath, ['-e', script, JSON.stringify({ run_id, ...payload })], {
      encoding: 'utf8',
    }),
  );
  assert(result.run_state && !result.code, JSON.stringify(result));
  return result;
}
let resource_id, volume, name;
function record(event) {
  appendFileSync(trace, JSON.stringify(event) + '\n', { mode: 0o600 });
  if (event.name) name = event.name;
  if (event.volume) {
    volume = event.volume;
    resource_id = heartbeat({
      resources_started: [
        { kind: 'container', label: name, locator: { container: name, port, host: hostname() } },
      ],
      note: 'Fresh anonymous volume ' + volume,
    }).resources[0].id;
  }
}
try {
  await withJourney(id, port, observe, record);
} finally {
  if (resource_id) {
    for (const [kind, key] of [
      ['container', name],
      ['volume', volume],
    ]) {
      const found = execFileSync(
        'docker',
        [kind, 'ls', ...(kind === 'container' ? ['-a'] : []), '--filter', 'name=' + key, '-q'],
        { encoding: 'utf8' },
      );
      assert(!found.trim(), 'Check cleanup of ' + key);
    }
    heartbeat({
      resources_released: [{ resource_id, note: 'Checked container and anonymous volume absent' }],
    });
  }
}
