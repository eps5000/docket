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
  const item = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  if (item.status !== 'progress' || item.lead?.run_id !== 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS') throw new Error('DKT-1 exact same lead changed');
  const heartbeat = await call('heartbeat', {
    run_id: item.lead.run_id,
    note: 'Same DKT-1 producer ctx_c6b64e4cdab9 bounded handoff after fourth DKT40 quiet explicit RELEASE21:27:45Z. Exact frozen actual receipt SHA C54F0277BA876C7F3950EADAAD38BCD36D5AA40B952B88057666CE5FC11603BD is locally verified/bound: protected prebackup checks and one F backup/isolated a7 restore independent ACTUAL PASS ctx_a7a4c009b268; operator State.RestartCount null vs top-level0 caused STOP/missed G+5:45, Phase B SKIPPED, G absent, f778 never started/no archive. Same original Relay/Sync healthy, protected A/C/B/D/F retained E/G unused. DKT40 SAME self-parked partial run/resume_ready=false/named DKT3 wake22:00; current_action/park_reason re-bound to truthful receipt at21:37:39. DKT3 fifth route v14 is DRAFT/no SHA or FULL review; no typed fifth packet/interval ACK/host START. DKT10/35 real-client claims remain parked with due21 wakes and no approved broker. Epic remains Progress; no cleanup, forced Sync, real-client proof or Done.',
  });
  const after = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), lease_expires_at: heartbeat.lease_expires_at, lead: after.lead, status: after.status }));
} finally {
  await client.close();
}
