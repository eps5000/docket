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
  const wait = run?.parked?.waiting_on;
  if (before.status !== 'progress' || before.lead?.run_id !== run?.run_id || run?.run_state !== 'parked' || run.parked?.resume_ready !== false || run.coordinator_park != null || wait?.until !== '2026-11-28T21:00:00Z' || wait?.wake?.due_at !== '2026-11-28T21:00:00Z' || wait?.wake?.source_item !== 'DKT-3') throw new Error('DKT-40 exact self-park claim/wake changed');
  const waiting_on = { items: wait.items, orchestrator: wait.orchestrator, until: wait.until, wake: { actor: wait.wake.actor, event: wait.wake.event, due_at: wait.wake.due_at, source_item: wait.wake.source_item } };
  const update = await call('update_run_status', {
    id: 'DKT-40', coordinator: 'orca',
    current_action: 'Third DKT40 quiet explicit START20:25:10Z/RELEASE20:34:02Z. DKT3 reports independent ACTUAL suffix-D-only Phase A recovery PASS and original Relay/Sync recovered healthy. Task-only E was never created; Phase B SKIPPED, f778 export never started, no archive. DKT3 preparing read-only root cause and FULL separately reviewed route before any new producer packet/quiet.',
    park_reason: 'SAME DKT40 self-parked partial claim after third quiet: D-only actual recovery PASS, E absent, Phase B SKIPPED/no f778 start or export archive; A/C/B/D assets retained. Await DKT3 exact frozen actual receipt, FULL corrected executable route and independent review, then fresh typed producer/custody/START or exact blocker. Named DKT3 wake21:00 retained; no cleanup/forced export.',
    waiting_on,
  });
  await call('add_note', { id: 'DKT-40', text: 'Coordinator explicit third quiet START20:25:10Z/RELEASE20:34:02Z. Relayed DKT3 independent ACTUAL suffix-D-only Phase A recovery PASS and same original Sync/Relay recovered healthy. Phase B SKIPPED: E scratch/prep never created, f778 export never started, NO export archive or installed acceptance. Protected A/C/B/D task assets retained; no cleanup, reuse or forced export. DKT40 remains Progress on SAME self-parked run with resume_ready=false and named DKT3 wake21:00Z. A new attempt requires DKT3 full corrected executable route and independent FULL review, new typed producer packet/review, fresh all-scope custody and separate exact START/Phase B GO. DKT1 Epic stays Progress; real-client gates remain separate.' });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  const current = after.runs?.find(x => x.run_id === run.run_id);
  if (after.status !== 'progress' || after.lead?.run_id !== run.run_id || current?.run_state !== 'parked' || current.parked?.resume_ready !== false || current.coordinator_park != null || JSON.stringify(current.parked?.waiting_on) !== JSON.stringify(wait)) throw new Error('DKT-40 post-update custody mismatch');
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), update, status: after.status, lead: after.lead, parked: current.parked, coordinator_park: current.coordinator_park ?? null }));
} finally { await client.close(); }
