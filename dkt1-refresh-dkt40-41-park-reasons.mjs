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
  const expected = {
    'DKT-41': 'run_01M8HJMPERDE1FJ4MVYFB9TCW6',
    'DKT-40': 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0',
  };
  for (const [id, runId] of Object.entries(expected)) {
    const item = (await call('get_item', { id, view: 'full' })).item;
    const run = item.runs?.find(value => value.run_id === runId);
    if (item.lead?.run_id !== runId || run?.run_state !== 'parked' || run.parked?.waiting_on?.until !== '2026-11-28T19:15:00Z') {
      throw new Error(`${id} claim/park changed; refusing update`);
    }
    const parkReason = id === 'DKT-41'
      ? 'Same DKT-41 claim stays parked. DKT-3 new live sole host writer ctx_2896a48866f5 found the prior service packet v2 stale on writer and a7 image facts and returned action-time START NO-GO at17:38Z. Corrected v3, independent exact-delta PREP, full current roster/writer/wake/lease/recovery and bounded quiet START are still missing. Installed 7420 remains c7; no installed acceptance.'
      : 'Same DKT-40 claim stays parked. One-shot export route v2 is NO-GO; v11 PREP pins installed c7 and must be re-pinned and independently reviewed after any DKT-41 a7 service install. No backup-now, scratch restore, export image pull, Phase A/B START or export has occurred.';
    const wakeEvent = id === 'DKT-41'
      ? 'DKT-3 corrected reviewed v3 service packet plus fresh all-scope action-time START or NO-GO; absent that, keep installed proof HOLD'
      : 'After actual reviewed DKT-41 service install/readback, re-pin DKT-40 packet and obtain fresh independent export Phase A/B action-time START or NO-GO';
    const result = await call('update_run_status', {
      id,
      coordinator: 'orca',
      park_reason: parkReason,
      waiting_on: {
        items: id === 'DKT-41' ? ['DKT-3'] : ['DKT-3', 'DKT-41'],
        orchestrator: true,
        until: '2026-11-28T19:15:00Z',
        wake: { actor: 'DKT-3 run coordinator', event: wakeEvent, due_at: '2026-11-28T19:15:00Z', source_item: 'DKT-3' },
      },
    });
    const after = (await call('get_item', { id, view: 'full' })).item;
    const current = after.runs?.find(value => value.run_id === runId);
    console.log(JSON.stringify({ id, result, run_id: current?.run_id, state: current?.run_state, until: current?.parked?.waiting_on?.until, reason: current?.parked?.reason }));
  }
} finally {
  await client.close();
}
