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
    current_action: 'Second DKT-40 quiet explicit START19:30:40Z/RELEASE19:43:30Z. New suffix-C Phase A ACTUAL recovery PASS; Phase B source-invariance PASS, but f778 export container created/NEVER started/no archive after UTC/local deadline guard. Same Sync/Relay healthy; A/C/B assets retained. DKT-3 read-only root cause and FULL newly reviewed route pending. No export START or cleanup.',
    park_reason: 'Same DKT-40 self-parked claim partial after second quiet. New C Phase A actual PASS and Phase B source-invariance PASS do not prove export: f778 container was created but NEVER started after UTC/local deadline guard, no archive. A/C/B assets retained, same helpers healthy. Await DKT-3 full independently reviewed corrected route, typed producer follow-up and new exact quiet/GO or blocker. No forced export/cleanup.',
    waiting_on: {
      items: ['DKT-3'],
      orchestrator: true,
      until: '2026-11-28T20:00:00Z',
      wake: {
        actor: 'DKT-3 run coordinator',
        event: 'Report reviewed UTC/local deadline route and next export window or exact blocker; retain A/C/B assets and export hold',
        due_at: '2026-11-28T20:00:00Z',
        source_item: 'DKT-3',
      },
    },
  });
  await call('add_note', { id: 'DKT-40', text: 'Coordinator explicit second quiet START19:30:40Z/RELEASE19:43:30Z. Relayed DKT-3/root outcome: NEW suffix-C Phase A actual independent recovery PASS; Phase B source-invariance PASS after 150-second metadata soak, but f778 export container was created and NEVER STARTED due UTC/local deadline guard; NO export archive, no export/installed acceptance. Same installed Relay/Sync restarted healthy. Protected A/C backups/restores and B scratch/export container are retained, with no cleanup. DKT-40 remains Progress on same self-parked run/wake20:00Z. DKT-3 read-only root cause and FULL independently reviewed corrected executable route must precede typed producer follow-up and any new quiet/GO. No forced export, retry, host action or Epic Done.' });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ status: after.status, lead: after.lead, parked: after.runs?.find(x => x.run_id === run.run_id)?.parked }));
} finally {
  await client.close();
}
