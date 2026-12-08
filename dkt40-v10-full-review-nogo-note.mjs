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
  if (before.status !== 'progress' || before.lead?.run_id !== run?.run_id || run?.run_state !== 'parked' || run.parked?.waiting_on?.wake?.due_at !== '2026-11-28T21:00:00Z') throw new Error('DKT-40 same self-park changed');
  await call('add_note', { id: 'DKT-40', text: 'Independent FULL review ctx_c97f64e04141 returned NO-GO on DKT-3 third-attempt executable v10 SHA B13D4C522A0EB7FF73565D8C4C6162EB3C1A012B6BBFFBCC9B7E0A39251D6895: PowerShell ConvertFrom-Json can coerce <=7-digit Docker ISO timestamps to local DateTime and strip offset, and E scratch-prep-to-actual-verdict timing remains too tight. DKT-3 is designing a different v11 with preserved timestamp strings and realistic interval, tentatively20:25-20:45/E20:55 but NOT final. No typed third-attempt packet froze or attached, no interval custody ACK, no host/Phase A/B/export START. Same DKT40 self-parked run/wake21:00 and protected A/C/B assets retained; DKT1 Epic remains Progress.' });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ status: after.status, lead: after.lead, wake: after.runs?.find(x => x.run_id === run.run_id)?.parked?.waiting_on?.wake?.due_at }));
} finally {
  await client.close();
}
