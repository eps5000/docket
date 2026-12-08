import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const leadRun = 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS';
const parkedRun = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
const dispatchId = 'ctx_9fe9567b60a0';
const agentsResponse = await fetch('http://127.0.0.1:7420/api/agents');
if (!agentsResponse.ok) throw new Error(`agents HTTP ${agentsResponse.status}`);
const agents = (await agentsResponse.json()).rows;
const lead = agents.find(row => row.run_id === leadRun);
const parked = agents.find(row => row.run_id === parkedRun);
if (lead?.item_id !== 'DKT-1' || lead.run_state !== 'live') throw new Error('Exact DKT-1 lead is not live');
if (parked?.item_id !== 'DKT-40' || parked.run_state !== 'parked' || parked.lead_parked?.resume_ready !== false) throw new Error('Exact DKT-40 run is not safely parked');
if (parked.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T22:00:00Z') throw new Error('DKT-40 wake changed');

const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const observation = await call('update_run_status', {
    id: 'DKT-1',
    coordinator: 'orca',
    dispatch_observation: { claimed_run: leadRun, dispatch_id: dispatchId, state: 'live' },
  });
  const heartbeat = await call('heartbeat', {
    run_id: leadRun,
    note: 'Same DKT-1 producer run rebound to verified Orca Codex Dispatch ctx_9fe9567b60a0 in exact dkt-1-producer worktree. DKT-41 Done; DKT-40 same self-parked partial run remains resume_ready=false with named DKT-3 wake22:00 after fourth F recovery PASS/Phase B SKIPPED/no export. DKT-3 v14 FULL NO-GO and v15 pending; no typed fifth packet, new quiet ACK or host START. DKT-10/35 real-client scope remains parked without approved broker. Monitor post22 wake by read-only /api/agents and get_changes, avoiding get_item on parked implementer run or old-worker direction. Epic Progress, no forced Sync, cleanup or Done claim.',
  });
  const after = (await (await fetch('http://127.0.0.1:7420/api/agents')).json()).rows.find(row => row.run_id === leadRun);
  console.log(JSON.stringify({ observation_event: observation.event?.id ?? null, heartbeat_event: heartbeat.event?.id ?? null, lease_expires_at: heartbeat.lease_expires_at ?? after?.lease_expires_at ?? null, lead_run: after?.run_id, lead_state: after?.run_state, parked_run: parked.run_id, parked_resume_ready: parked.lead_parked.resume_ready, parked_wake: parked.lead_parked.waiting_on.wake.due_at }));
} finally {
  await client.close();
}
