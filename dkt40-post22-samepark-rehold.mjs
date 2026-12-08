import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
const routeSha = '95FB424F8FBE95019C45FA40A2B9D7B852FFE0A7E3CBCA8B0FF603C1B9B6D328';
const newWake = '2026-11-28T23:30:00Z';
async function readRun() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows.find(row => row.run_id === runId);
}
const before = await readRun();
if (before?.item_id !== 'DKT-40' || before.run_state !== 'parked' || before.lead_parked?.resume_ready !== true) throw new Error('DKT-40 exact due parked run changed');
if (before.lead_parked?.waiting_on?.until !== '2026-11-28T22:00:00Z' || before.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T22:00:00Z') throw new Error('DKT-40 due wake changed');
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const response = await client.callTool({ name: 'update_run_status', arguments: {
    id: 'DKT-40', coordinator: 'orca',
    current_action: `SAME self-parked DKT40 Progress/partial run after due22:00 wake; read-only /api/agents showed resume_ready=true with no new DKT40 item event, no get_item/delivery or worker direction. Fourth F protected backup/isolated restore independently ACTUAL PASS; operator top-level RestartCount readback mistake stopped G prep, Phase B SKIPPED, f778 never started/no export archive. DKT3 FULL fifth executable v15 SHA ${routeSha} independently PASS PREP ctx_9897c8a495f8. Concrete candidate22:20-22:45Z/E=actual START+35m nominal22:55Z is PREP only; typed fifth packet and separate review, all-scope custody/host gates, explicit Phase A START and separate Phase B GO remain pending.`,
    park_reason: 'SAME DKT40 self-parked Progress/partial claim retained, no export or Done. Protected A/C/B/D/F retained; E/G absent and H/I reserved only. Coordinator-only DKT3 wake23:30 is later than proposed E nominal22:55. Wait for reviewed typed fifth producer packet, exact all-scope custody and DKT3 separately authorized Phase A/B verdict or blocker. No claim resume/release, old-worker direction, forced Sync, cleanup or host START.',
    waiting_on: { orchestrator: true, until: newWake, wake: { actor: 'DKT-3 run coordinator', event: 'Report separately authorized fifth-attempt Phase A/B verdict or exact blocker after reviewed v15/typed producer gates; retain A/C/B/D/F and no export inference', due_at: newWake, source_item: 'DKT-3' } },
  } });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`update_run_status: ${JSON.stringify(result)}`);
  const after = await readRun();
  if (after?.item_id !== 'DKT-40' || after.run_state !== 'parked' || after.lead_parked?.resume_ready !== false || after.lead_parked?.waiting_on?.until !== newWake || after.lead_parked?.waiting_on?.wake?.due_at !== newWake) throw new Error(`post-rehold drift: ${JSON.stringify(after)}`);
  console.log(JSON.stringify({ at: new Date().toISOString(), run_id: after.run_id, run_state: after.run_state, resume_ready: after.lead_parked.resume_ready, waiting_on: after.lead_parked.waiting_on, update_event: result.event?.id ?? null, doing: after.doing }));
} finally {
  await client.close();
}
