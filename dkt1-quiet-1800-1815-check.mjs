import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const threshold = Date.parse('2026-11-28T18:25:00Z');
const expected = [
  ['DKT-1', 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS', 'active'],
  ['DKT-40', 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0', 'parked'],
  ['DKT-41', 'run_01M8HJMPERDE1FJ4MVYFB9TCW6', 'parked'],
  ['DKT-10', 'run_01M8FDM10JXDHBJMD0WXDWV5MW', 'parked'],
  ['DKT-35', 'run_01M8FV1RJW32485TSJ7YTRQ4WE', 'parked'],
];
const client = new Client({ name: 'codex-dkt1-quiet-preflight', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const digest = await call('get_digest', { project: 'DKT' });
  const rows = digest.runs?.rows ?? [];
  const own = rows.filter(row => row.producer === 'dkt-1-producer');
  if (digest.runs?.total !== 7 || own.some(row => !expected.some(([id]) => id === row.item_id))) {
    throw new Error(`Active run census changed: ${JSON.stringify({ total: digest.runs?.total, own })}`);
  }
  const observations = [];
  for (const [id, runId, kind] of expected) {
    const item = (await call('get_item', { id, view: 'full' })).item;
    const run = item.runs?.find(value => value.run_id === runId);
    if (item.lead?.run_id !== runId || !run) throw new Error(`${id} exact lead changed`);
    if (kind === 'active') {
      if (!['live', 'reported'].includes(run.run_state)) throw new Error(`${id} no longer active`);
    } else {
      if (run.run_state !== 'parked' || run.parked?.resume_ready !== false) throw new Error(`${id} no longer held`);
      const wake = run.parked.waiting_on?.wake;
      if (!wake?.actor || !wake.event || Date.parse(wake.due_at) <= threshold) throw new Error(`${id} wake unsafe`);
      const until = run.parked.waiting_on?.until;
      if (until && Date.parse(until) <= threshold) throw new Error(`${id} park deadline unsafe`);
    }
    observations.push({ id, run_id: runId, state: run.run_state, lease: run.lease_expires_at, wake_due: run.parked?.waiting_on?.wake?.due_at, park_until: run.parked?.waiting_on?.until, resume_ready: run.parked?.resume_ready });
  }
  const heartbeat = await call('heartbeat', {
    run_id: expected[0][1],
    note: 'Same DKT-1 producer verified five exact claims and named wakes for PREP-only proposed Docket quiet 2026-11-28T18:00:00Z-18:15:00Z, threshold18:25Z. DKT-40/41 remain parked through19:15Z, DKT-10/35 broker holds wake21:00Z, all resume_ready=false. Independently reviewed DKT-41 v3 packet PASS PREP only; no host START. DKT-1 renews lease beyond threshold and will issue only interval-specific no-write/no-wake/no-worker-direction ACK while all-scope GF/other custody remains separate NO-GO.',
  });
  if (Date.parse(heartbeat.lease_expires_at) <= threshold) throw new Error('DKT-1 renewed lease does not exceed threshold');
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), threshold: new Date(threshold).toISOString(), active_run_total: digest.runs.total, own_run_ids: own.map(row => row.run_id), dkt1_renewed_lease: heartbeat.lease_expires_at, observations }));
} finally {
  await client.close();
}
