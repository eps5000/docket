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
  if (item.status !== 'progress' || item.lead?.run_id !== 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS') throw new Error('DKT-1 exact same lead changed');
  const heartbeat = await call('heartbeat', {
    run_id: item.lead.run_id,
    note: 'Same DKT-1 producer ctx_c6b64e4cdab9 keeping Epic Progress after second DKT-40 quiet RELEASE19:43:30Z. NEW C Phase A actual PASS and Phase B source-invariance/SKIP PASS, but f778 export container created/NEVER STARTED/no archive at hard cutoff; A/C/B retained, DKT40 same self-park wake21:00. Independent FULL executable v9 NO-GO on vacuous unstarted-container proof and insufficient GO-to-first-capture timing; DKT-3 correcting v10 for new FULL review. PREP-only proposed20:30-20:45/E20:55 has NO producer quiet ACK or START. No typed third-attempt packet freeze, host action, forced Sync, cleanup, real-client pilot or Epic Done.',
  });
  const after = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), lease_expires_at: heartbeat.lease_expires_at, lead: after.lead, status: after.status }));
} finally {
  await client.close();
}
