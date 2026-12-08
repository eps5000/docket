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
    note: 'Same DKT-1 producer ctx_c6b64e4cdab9 resumes after coordinator explicit second DKT-40 quiet START19:30:40Z/RELEASE19:43:30Z. I made no Docket writes/heartbeats/wakes, worker direction or 7420 HTTP/API requests during the active source baseline. DKT-3/root report new suffix-C Phase A ACTUAL recovery PASS and Phase B source-invariance PASS, but export container was created and NEVER STARTED after a UTC/local deadline guard; NO export archive or acceptance. Same Relay/Sync restarted healthy; A/C/B task assets retained. DKT-40 same self-parked claim/wake20:00 remains partial; next route and new quiet require independent review. No forced export, cleanup, real-client pilot or Epic Done.',
  });
  const after = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  console.log(JSON.stringify({ lease_expires_at: heartbeat.lease_expires_at, lead: after.lead, status: after.status }));
} finally {
  await client.close();
}
