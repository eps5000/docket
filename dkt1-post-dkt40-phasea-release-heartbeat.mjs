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
  if (item.status !== 'progress' || item.lead?.run_id !== 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS') throw new Error('DKT-1 exact lead changed');
  const heartbeat = await call('heartbeat', {
    run_id: item.lead.run_id,
    note: 'Same DKT-1 producer ctx_c6b64e4cdab9 resumed after coordinator explicit DKT-40 Phase A quiet START19:00:10Z/RELEASE19:09:38Z. I made no Docket writes/heartbeats/wakes or worker direction during quiet. DKT-3/root relay independent actual Phase A protected backup/isolated a7 restore PASS and same Sync/Relay task recovery healthy; Phase B export was SKIPPED/NO-GO due backup CLI stdout parser correction and missed early verdict window. DKT-40 stays partial on same self-parked claim/wake20:00; f778 one-action pull spent, task recovery resources retained. Next Phase B route/new quiet needs independent review. No forced export, cleanup, real-client pilot or Epic Done.',
  });
  const after = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  console.log(JSON.stringify({ lease_expires_at: heartbeat.lease_expires_at, lead: after.lead, status: after.status }));
} finally {
  await client.close();
}
