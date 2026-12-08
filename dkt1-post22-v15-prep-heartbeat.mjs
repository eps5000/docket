import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS';
const parkedId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
async function rows() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows;
}
const before = await rows();
const lead = before.find(row => row.run_id === runId);
const parked = before.find(row => row.run_id === parkedId);
if (lead?.item_id !== 'DKT-1' || !['live', 'reported'].includes(lead.run_state)) throw new Error('DKT-1 exact active lead changed');
if (parked?.item_id !== 'DKT-40' || parked.run_state !== 'parked' || parked.lead_parked?.resume_ready !== false || parked.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('DKT-40 exact rehold changed');
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const response = await client.callTool({ name: 'heartbeat', arguments: { run_id: runId, note: 'Same DKT-1 producer Dispatch ctx_9fe9567b60a0 post22 coordination. DKT40 exact self-park run_01M8HJMPFY0BJ78RQ6VZA6FTB0 became ready at due22 wake and was coordinator-only re-held without run_id in Docket cursor19236 at22:01:47Z to named DKT3 wake23:30; read-only /api/agents confirms same parked run ready=false, Progress/partial/no export. DKT3 v15 SHA95FB424F FULL PREP PASS; root requested narrow v16 status rebind and independent delta review before final typed fifth packet. Candidate22:20-22:45/E=actual START+35m is PREP only; no future-START custody ACK, quiet/host/Phase A/B GO, forced Sync, cleanup, real-client proof or Epic Done.' } });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`heartbeat: ${JSON.stringify(result)}`);
  const after = (await rows()).find(row => row.run_id === runId);
  if (!['live', 'reported'].includes(after?.run_state)) throw new Error('DKT-1 no longer active after heartbeat');
  console.log(JSON.stringify({ at: new Date().toISOString(), run_id: after.run_id, run_state: after.run_state, lease_expires_at: result.lease_expires_at ?? after.lease_expires_at }));
} finally {
  await client.close();
}
