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
  const item = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  if (item.lead?.run_id !== 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS') throw new Error('DKT-1 lead changed');
  const heartbeat = await call('heartbeat', {
    run_id: item.lead.run_id,
    note: 'Same DKT-1 producer ctx_c6b64e4cdab9 resumes after coordinator explicit DKT-41 service-only quiet START18:00:04Z and RELEASE18:08:38Z. DKT-3 reports a7 service HEALTHY PROVISIONAL, not installed DKT-41 PASS. Typed DKT-41 current-PR#260 proof plan v2 dv_01M8HMDFW2SQ8W3XVA792Y4WVX SHA87deb8a8 is frozen; natural two Sync cycles, exact API/Work/Epic keyboard links and independent installed review pending. DKT-40 export remains NO-START and v11 must re-pin actual installed service/helper after DKT-41 proof. DKT-10/35 real broker/client parked21:00Z; Gameflow held. No forced Sync, host action or Epic Done.',
  });
  const after = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  console.log(JSON.stringify({ lease_expires_at: heartbeat.lease_expires_at, lead: after.lead, run: after.runs?.find(value => value.run_id === item.lead.run_id) && { run_id: item.lead.run_id, orchestrator: after.runs.find(value => value.run_id === item.lead.run_id).orchestrator } }));
} finally {
  await client.close();
}
