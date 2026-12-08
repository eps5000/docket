import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS';
const dispatchId = 'ctx_c6b64e4cdab9';
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const before = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  if (before.lead?.run_id !== runId) throw new Error('DKT-1 lead changed; refusing rebind');
  const observation = await call('update_run_status', {
    id: 'DKT-1',
    coordinator: 'orca',
    dispatch_observation: { claimed_run: runId, dispatch_id: dispatchId, state: 'live' },
  });
  const heartbeat = await call('heartbeat', {
    run_id: runId,
    note: 'Same DKT-1 producer run rebound to verified live Orca Codex Dispatch ctx_c6b64e4cdab9 in exact dkt-1-producer worktree; SYSTEM Personal Pro route at 6% weekly. DKT-3 host writer ctx_2896a48866f5 has current service START NO-GO at17:38Z pending corrected reviewed action-time packet, all-scope writer/wake/lease/recovery/quiet ACKs and current a7 image facts. DKT-41 installed acceptance HOLD; DKT-40 v11 PREP PASS but executable export route v2 NO-GO, both parked to19:15Z. DKT-10/35 real broker/client parked to21:00Z. No host START, quiet ACK, export or forced Sync.',
  });
  const after = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  const run = after.runs?.find(value => value.run_id === runId);
  console.log(JSON.stringify({
    observation_event: observation.event?.id ?? null,
    heartbeat_event: heartbeat.event?.id ?? null,
    lease_expires_at: heartbeat.lease_expires_at ?? null,
    lead: after.lead,
    run,
  }));
} finally {
  await client.close();
}
