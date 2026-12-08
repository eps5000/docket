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
  const before = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  if (before.lead?.run_id !== 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0' || before.lead?.run_state !== 'parked') throw new Error('DKT-40 exact parked claim changed');
  const note = await call('add_note', { id: 'DKT-40', text: 'Independent Claude reviewer ctx_8032189bfb7c PASS PREP on exact typed DKT40 producer v17 dv_01M8HWER459X3YAEWT1S5Y23WA SHA 9677E6C935789AE45FAF7B61501E5F9915703256CA0B36072E57BA8B8079C665, cross-bound to independently FULL-PASSed DKT3 executable v11 SHA D37E26136FFDFE252B19ECA690B47813839D4A800CE08D67A065C5A3450B328C. Candidate20:25-20:45/E=actual START+30m strictly before21:00 named wakes is PREP. First A/second C actual Phase A PASS and second source-invariance PASS are historical; both export attempts produced NO started f778 container and NO archive. Same self-parked DKT40 run/wake21:00 retained; A/C/B assets retained. DKT1 producer gave conditional future-START custody ACK for DKT1/40/10/35 after20:11:46Z same-claim read and DKT1 lease21:10:33Z, subject to near-boundary recheck and root full-scope gate. No quiet START, Phase A/B GO, host action, export, cleanup or DKT1 Epic Done.' });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), note, lead: after.lead, status: after.status }));
} finally {
  await client.close();
}
