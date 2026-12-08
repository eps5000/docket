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
    current_action: 'After second quiet RELEASE19:43:30Z, A/C actual Phase A recovery and second source-invariance passed, but f778 export never started/no archive. FULL executable v11 SHA D37E2613 and typed producer v17 dv_01M8HWER459X3YAEWT1S5Y23WA SHA 9677E6C9 independently PREP PASS. Candidate20:25-20:45/E=actual START+30m strictly before21:00 waits on fresh full-scope custody, backup/resource gates and explicit coordinator Phase A START. No host START or export.',
    park_reason: 'SAME DKT-40 self-parked partial claim: first A and second C recovery passed; second Phase B source-invariance passed but f778 B container created/NEVER STARTED, no archive. A/C/B assets retained. Reviewed executable v11 and typed v17 are PREP only; await exact fresh all-scope custody and explicit Phase A START or blocker, then separate Phase B GO and installed export proof. Existing named DKT-3 wake21:00 retained; no cleanup/forced export.',
    waiting_on,
  });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  const current = after.runs?.find(x => x.run_id === run.run_id);
  if (after.status !== 'progress' || after.lead?.run_id !== run.run_id || current?.run_state !== 'parked' || current.parked?.resume_ready !== false || current.coordinator_park != null || JSON.stringify(current.parked?.waiting_on) !== JSON.stringify(wait)) throw new Error('DKT-40 post-update custody mismatch');
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), update, status: after.status, lead: after.lead, run_state: current.run_state, parked: current.parked, coordinator_park: current.coordinator_park ?? null }));
} finally { await client.close(); }
