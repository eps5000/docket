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
  if (before.status !== 'progress' || before.lead?.run_id !== run?.run_id || run?.run_state !== 'parked' || run.parked?.waiting_on?.wake?.due_at !== '2026-11-28T20:00:00Z') throw new Error('DKT-40 exact self-park claim/wake changed');
  const update = await call('update_run_status', {
    id: 'DKT-40',
    coordinator: 'orca',
    current_action: 'Second quiet RELEASE19:43:30Z. New C Phase A actual PASS and Phase B source-invariance PASS; f778 export container created but NEVER STARTED/no archive at START+10 deadline. DKT-3 read-only root-cause and FULL route review pending for PREP-only proposed20:30-20:45/E20:55; no quiet ACK or host START.',
    park_reason: 'Same DKT-40 self-parked claim partial after second quiet: recovery/source invariance passed, one-shot f778 export NEVER STARTED/no archive at deadline. A/C/B assets retained. PREP-only proposed20:30-20:45/E20:55 needs full independently reviewed route, typed producer follow-up, exact custody/START; named DKT-3 wake moved to21:00 to avoid proposed threshold. No cleanup/forced export.',
    waiting_on: {
      items: ['DKT-3'],
      orchestrator: true,
      until: '2026-11-28T21:00:00Z',
      wake: {
        actor: 'DKT-3 run coordinator',
        event: 'Report fully reviewed deadline-correction route and exact new export START or blocker; retain A/C/B assets and export hold',
        due_at: '2026-11-28T21:00:00Z',
        source_item: 'DKT-3',
      },
    },
  });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  const current = after.runs?.find(x => x.run_id === run.run_id);
  if (after.lead?.run_id !== run.run_id || current?.run_state !== 'parked' || current.parked?.waiting_on?.wake?.due_at !== '2026-11-28T21:00:00Z' || current.parked?.resume_ready !== false) throw new Error('DKT-40 post-update custody mismatch');
  console.log(JSON.stringify({ update, status: after.status, lead: after.lead, parked: current.parked }));
} finally {
  await client.close();
}
