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
  const d40 = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  if (d40.status !== 'progress' || d40.lead?.run_id !== 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0' || d40.lead?.run_state !== 'parked') throw new Error('DKT-40 claim changed');
  const update = await call('update_run_status', {
    id: 'DKT-40',
    coordinator: 'orca',
    park_reason: 'Same self-parked DKT-40 claim retained for independently reviewed producer v14 after DKT-41 Done and spent f778 one-action pull; Phase A/B needs fresh all-scope quiet/custody, action-time recovery/privacy and separate START or exact NO-GO. No export START.',
    waiting_on: {
      items: ['DKT-3'],
      orchestrator: true,
      until: '2026-11-28T20:00:00Z',
      wake: {
        actor: 'DKT-3 run coordinator',
        event: 'Report actual independently reviewed Phase A/B verdict or exact blocker after v14 producer review; absent START keep export held',
        due_at: '2026-11-28T20:00:00Z',
        source_item: 'DKT-3',
      },
    },
    current_action: 'DKT-41 Done; route v5 PREP PASS; producer v14 corrected citation and exact spent f778 pull receipt await independent review. DKT-40 export Phase A/B NO-START.',
  });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  if (after.lead?.run_id !== d40.lead.run_id || after.lead?.run_state !== 'parked') throw new Error('DKT-40 claim changed after park renewal');
  const live = {};
  for (const [id, run] of [['DKT-1', 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS'], ['DKT-3', 'run_01M8HKHGWXKYB753AFDEAV2A0N']]) {
    const item = (await call('get_item', { id, view: 'full' })).item;
    const leadRun = item.runs?.find(x => x.run_id === run);
    live[id] = { lead: item.lead, lease_expires_at: leadRun?.lease_expires_at };
  }
  console.log(JSON.stringify({ update, after: { lead: after.lead, parked: after.runs?.find(x => x.run_id === d40.lead.run_id)?.parked }, live, limitation: 'Docket rejected park_minutes because the retained DKT-40 run parked itself; only named wake/until changed.' }));
} finally {
  await client.close();
}
