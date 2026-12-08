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
  const run = before.runs?.find(x => x.run_id === 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0');
  if (before.status !== 'progress' || before.lead?.run_id !== run?.run_id || run?.run_state !== 'parked' || run.parked?.waiting_on?.wake?.due_at !== '2026-11-28T20:00:00Z') throw new Error('DKT-40 exact parked claim/wake changed');
  await call('update_run_status', {
    id: 'DKT-40',
    coordinator: 'orca',
    current_action: 'Explicit Phase A quiet START19:00:10Z/RELEASE19:09:38Z. DKT-3 reports independent actual protected backup and isolated a7 scratch restore PASS, same Sync/Relay restart healthy. Phase B export never STARTED after backup CLI stdout parser correction/missed early verdict window. Next separately reviewed Phase B route and new quiet/START or exact NO-GO pending; no cleanup.',
    park_reason: 'Same DKT-40 self-parked claim retained after independently verified Phase A recovery PASS. Phase B was SKIPPED/NO-GO, not an export; backup CLI stdout parser correction delayed early verdict. Protected task backup/restore retained; f778 one-action pull spent. Await reviewed corrected Phase B route, fresh all-scope custody/quiet and separate START or exact blocker. No forced export or cleanup.',
    waiting_on: {
      items: ['DKT-3'],
      orchestrator: true,
      until: '2026-11-28T20:00:00Z',
      wake: {
        actor: 'DKT-3 run coordinator',
        event: 'Report independently reviewed corrected Phase B route/new quiet START or exact blocker after actual Phase A PASS; retain recovery and export hold meanwhile',
        due_at: '2026-11-28T20:00:00Z',
        source_item: 'DKT-3',
      },
    },
  });
  await call('add_note', { id: 'DKT-40', text: 'Coordinator explicit Phase A quiet START19:00:10Z/RELEASE19:09:38Z. Relayed DKT-3 independent ACTUAL recovery PASS: exactly one fresh supported backup, protected copy 7,717,555B SHA prefix3C5D34F2, isolated a7 scratch restore once/exit0, 517 items/18,222 events/380 documents/4,135,316B with exact aggregate hashes; same Relay/Sync tasks restarted healthy with cursor continuity and complete audit137. Phase B export NEVER STARTED because backup CLI stdout parser correction missed the early verdict window; no archive/export acceptance. Protected task backup/restore retained and f778 one-action pull spent. Same DKT-40 self-parked run/wake20:00Z; corrected Phase B route, independent review and a NEW quiet/START are pending. No cleanup, forced export or Epic Done.' });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ status: after.status, lead: after.lead, parked: after.runs?.find(x => x.run_id === run.run_id)?.parked }));
} finally {
  await client.close();
}
