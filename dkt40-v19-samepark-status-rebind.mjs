import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
async function readRun() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows.find(row => row.run_id === runId);
}
const before = await readRun();
if (before?.item_id !== 'DKT-40' || before.run_state !== 'parked' || before.lead_parked?.resume_ready !== false || before.lead_parked?.waiting_on?.until !== '2026-11-28T23:30:00Z' || before.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('Exact DKT40 parked run/wait changed');
const priorWait = JSON.stringify(before.lead_parked.waiting_on);
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const response = await client.callTool({ name: 'update_run_status', arguments: {
    id: 'DKT-40', coordinator: 'orca',
    current_action: 'SAME DKT40 Progress/partial self-park after due22 wake and coordinator-only rehold cursor19236 to named DKT3 wake23:30, ready=false. Two post-park updates were typed v19 document cursor19284 and producer note cursor19285 only; run.activity cursor19290 flagged status stale, with no run resume, old-worker direction or DKT40 export action. DKT3 executable v16 SHA82F56E34 independently PREP PASS ctx_de5fde87d6e3 (Phase A body byte-identical to FULL-PASS v15); DKT1 typed fifth v19 dv_01M8J39WA4XTTRXY0CW1GVXA85 SHA9C312F59 independently PREP PASS ctx_c51dfd873b46. Fourth F protected backup/isolated restore actual PASS; G absent, Phase B SKIPPED, no export archive. Candidate22:20-22:45/E=actual START+35m nominal22:55 PREP only; fresh full-scope custody/host gates, interval ACKs and separate Phase A START/Phase B GO pending.',
    park_reason: 'SAME DKT40 self-parked Progress/partial claim retained with protected A/C/B/D/F, E/G unused and H/I absent. Reviewed v16/v19 are PREP only; no export or Done. Coordinator-only waiting_on.until and named DKT3 wake23:30 remain unchanged after due22 rehold. Await exact all-scope custody/host gate and separately authorized DKT3 Phase A/B verdict or blocker; no new claim, old-worker direction, forced Sync, cleanup or host START.',
  } });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`update_run_status: ${JSON.stringify(result)}`);
  const after = await readRun();
  if (after?.run_id !== runId || after.run_state !== 'parked' || after.lead_parked?.resume_ready !== false || JSON.stringify(after.lead_parked.waiting_on) !== priorWait) throw new Error(`post-rebind same-park drift ${JSON.stringify(after)}`);
  console.log(JSON.stringify({ at: new Date().toISOString(), run_id: after.run_id, run_state: after.run_state, resume_ready: after.lead_parked.resume_ready, waiting_on: after.lead_parked.waiting_on, update_event: result.event?.id ?? null, doing: after.doing }));
} finally {
  await client.close();
}
