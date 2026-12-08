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
  for (const [id, runId, reason, event, items] of [
    ['DKT-41', 'run_01M8HJMPERDE1FJ4MVYFB9TCW6',
      'Same DKT-41 claim stays parked after DKT-3 service-only quiet START18:00:04Z/explicit RELEASE18:08:38Z. DKT-3 reports installed a7 service HEALTHY PROVISIONAL; installed acceptance remains HOLD until two post-RELEASE natural Sync cycles, current PR #260 exact aged-passed API/Work/Epic keyboard proof and independent installed verdict. Typed proof v2 dv_01M8HMDFW2SQ8W3XVA792Y4WVX is frozen. No forced Sync or installed PASS.',
      'DKT-3 installed a7 readback plus DKT-41 current PR #260 natural two-cycle API/UI/keyboard independent installed verdict or NO-GO', ['DKT-3']],
    ['DKT-40', 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0',
      'Same DKT-40 claim stays parked. DKT-3 reports a7 service HEALTHY PROVISIONAL after explicit DKT-41 quiet RELEASE18:08:38Z; v11 export PREP installed-c7 pin is now stale. Re-pin actual installed service/helper and obtain independent delta and separate Phase A/B action-time review only after DKT-41 installed verdict. Export route v2 NO-GO; no backup, scratch restore, export pull or START.',
      'After independent DKT-41 installed verdict, re-pin DKT-40 packet to actual service/helper and obtain separate export Phase A/B action-time START or NO-GO', ['DKT-3', 'DKT-41']],
  ]) {
    const item = (await call('get_item', { id, view: 'full' })).item;
    const run = item.runs?.find(value => value.run_id === runId);
    if (item.lead?.run_id !== runId || run?.run_state !== 'parked' || run.parked?.waiting_on?.until !== '2026-11-28T19:15:00Z') {
      throw new Error(`${id} exact parked claim changed`);
    }
    await call('update_run_status', {
      id, coordinator: 'orca', park_reason: reason,
      waiting_on: { items, orchestrator: true, until: '2026-11-28T19:15:00Z', wake: { actor: 'DKT-3 run coordinator', event, due_at: '2026-11-28T19:15:00Z', source_item: 'DKT-3' } },
    });
    const after = (await call('get_item', { id, view: 'full' })).item;
    const current = after.runs?.find(value => value.run_id === runId);
    console.log(JSON.stringify({ id, run_id: current?.run_id, state: current?.run_state, resume_ready: current?.parked?.resume_ready, until: current?.parked?.waiting_on?.until, reason: current?.parked?.reason }));
  }
} finally {
  await client.close();
}
