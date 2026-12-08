import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const runId = 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS';
const dispatchId = 'ctx_78fb0c5c743e';
const wakeAt = '2026-11-28T23:30:00Z';
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const before = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  if (before.status !== 'progress' || before.lead?.run_id !== runId || !['live', 'reported'].includes(before.lead.run_state)) {
    throw new Error('DKT-1 exact lead/status changed; refusing park');
  }
  const workResponse = await fetch(`${base}/api/work`);
  if (!workResponse.ok) throw new Error(`work HTTP ${workResponse.status}`);
  const work = await workResponse.json();
  const byId = Object.fromEntries((work.items ?? []).map(item => [item.id, item]));
  if (byId['DKT-40']?.status !== 'done' || byId['DKT-2']?.status !== 'ready' || byId['DKT-10']?.status !== 'progress' || byId['DKT-35']?.status !== 'progress') {
    throw new Error('Remaining item statuses changed; refusing park');
  }
  const observation = await call('update_run_status', {
    id: 'DKT-1', coordinator: 'orca',
    dispatch_observation: { claimed_run: runId, dispatch_id: dispatchId, state: 'live' },
  });
  const heartbeat = await call('heartbeat', {
    run_id: runId,
    note: 'SAME DKT-1 producer run on verified current Orca Codex Dispatch ctx_78fb0c5c743e. DKT-40 is Done v6 on its original run after independently verified single I-scratch export and five work/five checks settlement; DKT-2 remains Ready, DKT-10/35 remain Progress and parked with no approved real broker identity/billing lease/containment or four-client proof. DKT-1 Epic remains Progress, 7 of 11 children Done. Park this lead on coordinator review of DKT-2 release and DKT-35 broker gate, with named wake23:30Z; no real-client action, Gameflow, Docker cleanup or Epic Done.',
  });
  const park = await call('park_run', {
    run_id: runId,
    reason: 'DKT-40 one-shot export is independently accepted and Done. DKT-1 remains Progress because DKT-2 release/owner pilot acceptance and DKT-10/35 approved real broker lease, containment and four-client proof are open. Retained Docker assets require separate disposition.',
    waiting_on: {
      orchestrator: true,
      wake: {
        actor: 'DKT-1 coordinator',
        event: 'Review DKT-2 release and DKT-35 approved broker lease/containment for DKT-10/35; record decision or renew hold',
        due_at: wakeAt,
        source_item: 'DKT-2',
      },
    },
    exit: {
      outcome: 'partial',
      left: [
        { text: 'DKT-2 release and owner pilot acceptance', why: 'Combined journey remains Ready despite DKT-40 Done.', needs: 'Fresh DKT-2 acceptance and owner gate review.', item: 'DKT-2' },
        { text: 'DKT-10/35 real-client proof', why: 'No approved broker identity or billing lease and no four-client result.', needs: 'Approved task-only broker lease, containment and independently reviewed client evidence.', item: 'DKT-10' },
      ],
    },
  });
  const agentsResponse = await fetch(`${base}/api/agents`);
  if (!agentsResponse.ok) throw new Error(`agents HTTP ${agentsResponse.status}`);
  const row = (await agentsResponse.json()).rows.find(value => value.run_id === runId);
  if (row?.item_id !== 'DKT-1' || row.run_state !== 'parked' || row.lead_parked?.resume_ready !== false || row.lead_parked?.waiting_on?.wake?.due_at !== wakeAt) {
    throw new Error(`Park readback mismatch: ${JSON.stringify(row)}`);
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), run_id: runId, dispatch_id: dispatchId,
    observation_event: observation.event?.id ?? null, heartbeat_event: heartbeat.event?.id ?? null,
    park, readback: { run_id: row.run_id, state: row.run_state, ready: row.lead_parked.resume_ready,
      waiting_on: row.lead_parked.waiting_on, reason: row.lead_parked.reason, coordinator_park: row.coordinator_park },
    statuses: Object.fromEntries(['DKT-2', 'DKT-10', 'DKT-35', 'DKT-40'].map(id => [id, byId[id]?.status])) }));
} finally {
  await client.close();
}
