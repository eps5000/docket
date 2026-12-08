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
  if (item.status !== 'progress' || item.lead?.run_id !== 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS') throw new Error('DKT-1 Epic exact lead changed');
  await call('add_note', { id: 'DKT-1', run_id: item.lead.run_id, text: 'Same-run producer status at18:34Z: DKT-41 closed Done v27 at18:29:27Z on its original parked claim after all five checks Pass and independent a7 installed readback PASS (SHA6D396A11); selected #260 aged passed PR/main links and Combined Unknown proven. DKT-40 remains the same parked Progress run with 19:15Z named wake; typed producer v12 dv_01M8HPY5F63BP3PS6C14S60NYJ SHA263404CE cross-binds independently PREP-PASS DKT-3 route v5 SHA6D0E1090, actual a7 7420/main148 Sync and separate absent f778 export image, but v12 independent review and f778 pull/Phase A/B START are still open. DKT-10/35 real broker/client claims parked to21:00Z without approved broker/billing/containment evidence; DKT-34 and DKT-2 are Ready, not accepted. DKT-1 Epic stays Progress; no host action, forced Sync, real-client pilot or Epic Done.' });
  const after = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  console.log(JSON.stringify({ status: after.status, lead: after.lead }));
} finally {
  await client.close();
}
