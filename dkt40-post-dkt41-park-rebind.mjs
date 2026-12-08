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
  const d41 = (await call('get_item', { id: 'DKT-41', view: 'full' })).item;
  if (d40.status !== 'progress' || d40.lead?.run_id !== 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0' || d40.lead?.run_state !== 'parked' || d41.status !== 'done') throw new Error('DKT-40/41 claim or status changed');
  const update = await call('update_run_status', {
    id: 'DKT-40',
    coordinator: 'orca',
    current_action: 'DKT-41 same-claim Done18:29:27Z. DKT-3 executable route v5 SHA6D0E1090 independent PREP PASS; DKT-1 typed producer v13 SHA ADEF7F34 corrected the DKT-41 plan-v2 SHA and awaits independent narrow review. Separate f778 one-action pull GO issued, but no pull result relayed; Phase A/B and export NO-START.',
    park_reason: 'Same DKT-40 claim remains parked after DKT-41 Done. v11 c7 service pin and v12 transposed SHA are superseded. DKT-1 typed v13 independent review, f778 post-pull identity/recovery and future action-time custody/quiet gates remain open; no Phase A/B or export START.',
    waiting_on: {
      items: ['DKT-3'],
      orchestrator: true,
      until: '2026-11-28T19:15:00Z',
      wake: {
        actor: 'DKT-3 run coordinator',
        event: 'After independent typed v13 narrow-delta review and f778 post-pull proof, decide Phase A/B action-time START or NO-GO',
        due_at: '2026-11-28T19:15:00Z',
        source_item: 'DKT-3',
      },
    },
  });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ update, lead: after.lead, parked: after.runs?.find(x => x.run_id === d40.lead.run_id)?.parked }));
} finally {
  await client.close();
}
