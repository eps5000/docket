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
    note: 'DKT-1 same-run producer ctx_c6b64e4cdab9 active after DKT-41 independent installed PASS on readback SHA6D396A11/plan SHA87DEB8A8. Settling DKT-41 exact checklist and same-claim item verdict, then DKT-40 typed producer v12 against independently PREP-PASS a7 executable route SHA ECCB688E. Current DKT-1 activity and audit readback are time varying; DKT-40 export/f778 pull NO-START, DKT-10/35 broker/client wakes21:00Z, no forced Sync, host action or Epic Done.',
  });
  console.log(JSON.stringify({ lease_expires_at: heartbeat.lease_expires_at }));
} finally {
  await client.close();
}
