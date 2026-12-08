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
try {
  const dkt41 = (await call('get_item', { id: 'DKT-41', view: 'full' })).item;
  const run = dkt41.runs?.find(value => value.run_id === 'run_01M8HJMPERDE1FJ4MVYFB9TCW6');
  if (dkt41.lead?.run_id !== run?.run_id || run.run_state !== 'parked' || run.parked?.waiting_on?.until !== '2026-11-28T19:15:00Z') {
    throw new Error('DKT-41 exact claim or park changed');
  }
  await call('update_run_status', {
    id: 'DKT-41',
    coordinator: 'orca',
    park_reason: 'Same DKT-41 claim remains parked to19:15Z. Corrected a7 service packet v3 independently PASS PREP at17:42Z, but actual service START remains NO-GO until DKT-3 obtains fresh all-scope writer/wake/lease/recovery and bounded quiet ACKs for a concrete interval. Installed 7420 c7 acceptance HOLD; no forced Sync or host action.',
  });
  const heartbeat = await call('heartbeat', {
    run_id: 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS',
    note: 'Same DKT-1 producer Dispatch ctx_c6b64e4cdab9 coordinating. DKT-41 corrected service packet v3 independently PASS PREP, START still NO-GO; no concrete quiet interval or all-scope custody ACK. Fresh Docket readback 17:43Z: DKT-40/41 same parked runs through19:15Z, DKT-10/35 same broker-held runs with named wakes21:00Z, all resume_ready=false; DKT-3 new host writer active. DKT-40 v11 export PREP expires after any service install and route v2 remains NO-GO. No installed acceptance, backup, export, quiet ACK, forced Sync or host write.',
  });
  const after = (await call('get_item', { id: 'DKT-41', view: 'full' })).item;
  const parked = after.runs?.find(value => value.run_id === run.run_id);
  console.log(JSON.stringify({ dkt1_lease_expires_at: heartbeat.lease_expires_at, dkt41_state: parked?.run_state, dkt41_until: parked?.parked?.waiting_on?.until, dkt41_reason: parked?.parked?.reason }));
} finally {
  await client.close();
}
