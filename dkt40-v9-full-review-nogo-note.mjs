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
  if (before.status !== 'progress' || before.lead?.run_id !== run?.run_id || run?.run_state !== 'parked' || run.parked?.waiting_on?.wake?.due_at !== '2026-11-28T21:00:00Z') throw new Error('DKT-40 exact self-park changed');
  await call('add_note', { id: 'DKT-40', text: 'Independent FULL review ctx_0c5c07365301 returned NO-GO on DKT-3 third-attempt executable v9 SHA8E2EE6524675191E5753734890707A6C51FA5363F799934C884539763B07ACE0: a created/unstarted Docker container could vacuously pass ExitCode0/StartedAt year0001 proof, and GO-to-first-source-capture timing lacked slack against actual prior pace. DKT-3 is correcting both in v10 for a NEW FULL independent review. No typed third-attempt producer packet frozen, no candidate20:30-20:45/E20:55 custody ACK, no host START/export/cleanup. Same DKT-40 self-parked claim/wake21:00 retained; A/C/B recovery and unstarted export assets remain protected.' });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ status: after.status, lead: after.lead, wake: after.runs?.find(x => x.run_id === run.run_id)?.parked?.waiting_on?.wake?.due_at }));
} finally {
  await client.close();
}
