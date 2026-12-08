import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const leadId = 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS';
const parkedId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
async function readRows() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows;
}
const before = await readRows();
const lead = before.find(row => row.run_id === leadId);
const parked = before.find(row => row.run_id === parkedId);
if (lead?.item_id !== 'DKT-1' || !['live', 'reported'].includes(lead.run_state)) throw new Error('Exact DKT1 lead changed');
if (parked?.item_id !== 'DKT-40' || parked.run_state !== 'parked' || parked.lead_parked?.resume_ready !== false || parked.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('Exact DKT40 self-park changed');
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const response = await client.callTool({ name: 'heartbeat', arguments: { run_id: leadId, note: 'SAME DKT1 producer ctx_9fe9567b60a0 after explicit fifth DKT40 Phase A/B quiet START22:20:20Z/RELEASE22:37:59Z. I made NO Docket writes/heartbeats/wakes, worker direction or 7420/source reads during quiet. Root relays independent ACTUAL H restore plus task-only I prep Phase A PASS and one f778 I scratch archive 6,153,987B SHA5302992933A85F06EDF3B4B293BE5787FE57AA0CFBC6593472BDF87D6D8C5D41 with independent ACTUAL Phase B archive/source-invariance/privacy PASS; same original Relay/Sync and a7/dev recovered healthy. DKT40 remains Progress/partial on SAME parked run ready=false/wake23:30 pending frozen exact actual receipt, separate installed one-shot readback, independent acceptance and checklist. A/C/B/D/F/H and I assets retained, E/G absent. No cleanup, second export, DKT40 Done, real-client proof or Epic Done.' } });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`heartbeat: ${JSON.stringify(result)}`);
  const after = (await readRows()).find(row => row.run_id === leadId);
  if (!['live', 'reported'].includes(after?.run_state)) throw new Error('DKT1 lead no longer active after heartbeat');
  console.log(JSON.stringify({ at: new Date().toISOString(), run_id: after.run_id, run_state: after.run_state, lease_expires_at: result.lease_expires_at ?? after.lease_expires_at }));
} finally {
  await client.close();
}
