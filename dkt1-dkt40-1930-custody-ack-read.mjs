import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
const expected = {
  'DKT-1': { run: 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS', state: 'live' },
  'DKT-40': { run: 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0', state: 'parked', wake: '2026-11-28T20:00:00Z', until: '2026-11-28T20:00:00Z' },
  'DKT-10': { run: 'run_01M8FDM10JXDHBJMD0WXDWV5MW', state: 'parked', wake: '2026-11-28T21:00:00Z' },
  'DKT-35': { run: 'run_01M8FV1RJW32485TSJ7YTRQ4WE', state: 'parked', wake: '2026-11-28T21:00:00Z' },
};
try {
  const d1 = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  if (d1.lead?.run_id !== expected['DKT-1'].run || !['live', 'reported'].includes(d1.lead?.run_state)) throw new Error('DKT-1 exact active claim changed');
  await call('heartbeat', {
    run_id: d1.lead.run_id,
    note: 'Same DKT-1 producer ctx_c6b64e4cdab9 renewing before PREP-only candidate DKT-40 quiet19:30-19:45Z/E19:55Z. First Phase A actual recovery PASS and explicit RELEASE19:09:38Z; Phase B NEVER STARTED after CLI parser correction/missed early verdict. Protected A recovery retained; typed producer v15 SHA4C72BDF0 cross-binds independently PREP-PASS DKT-3 route v7 SHA EBCFE48C, NEW suffix C recovery, with separate v15 review pending. No new quiet/Phase A/B START. I will honor exact future-START no-Docket-write/no-wake/no-worker-direction custody for DKT1/40/10/35 if claims/wakes remain clear; no host action, forced Sync or Epic Done.',
  });
  const rows = {};
  for (const [id, spec] of Object.entries(expected)) {
    const item = (await call('get_item', { id, view: 'full' })).item;
    const run = item.runs?.find(x => x.run_id === spec.run);
    if (item.status !== 'progress' || item.lead?.run_id !== spec.run || item.lead?.run_state !== spec.state || !run) throw new Error(`${id} exact claim/status changed`);
    if (spec.state === 'live' && Date.parse(run.lease_expires_at) <= Date.parse('2026-11-28T19:55:00Z')) throw new Error('DKT-1 lease below E');
    if (spec.state === 'parked' && (run.parked?.resume_ready !== false || run.parked?.waiting_on?.wake?.due_at !== spec.wake || (spec.until && run.parked?.waiting_on?.until !== spec.until))) throw new Error(`${id} park/wake drift`);
    rows[id] = { status: item.status, run_id: run.run_id, run_state: run.run_state, lease_expires_at: run.lease_expires_at, resume_ready: run.parked?.resume_ready ?? null, until: run.parked?.waiting_on?.until ?? null, wake_due_at: run.parked?.waiting_on?.wake?.due_at ?? null };
  }
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), interval: ['2026-11-28T19:30:00Z', '2026-11-28T19:45:00Z'], E: '2026-11-28T19:55:00Z', rows }));
} finally {
  await client.close();
}
