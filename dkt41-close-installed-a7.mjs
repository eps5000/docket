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
  const before = (await call('get_item', { id: 'DKT-41', view: 'full' })).item;
  if (before.status !== 'progress' || before.lead?.run_id !== 'run_01M8HJMPERDE1FJ4MVYFB9TCW6' || before.lead?.run_state !== 'parked') throw new Error('DKT-41 exact parked claim changed');
  if (before.checklist.work.some(x => !['done', 'skipped'].includes(x.state))) throw new Error('Unsettled DKT-41 work step');
  if (before.checklist.checks.some(x => x.state !== 'pass')) throw new Error('Unsettled DKT-41 check');
  if (before.human_review.length || before.open_question) throw new Error('Open DKT-41 review or question');
  const result = await call('set_status', {
    id: 'DKT-41',
    status: 'done',
    expected_version: before.version,
    run_id: before.lead.run_id,
  });
  const after = (await call('get_item', { id: 'DKT-41', view: 'full' })).item;
  const epic = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  if (after.status !== 'done' || epic.status === 'done') throw new Error('Unexpected DKT-41 or Epic final state');
  console.log(JSON.stringify({ result, after: { status: after.status, lead: after.lead, version: after.version, closed_by: after.closed_by, runs: after.runs?.filter(x => x.run_id === before.lead.run_id) }, epic: { status: epic.status, lead: epic.lead } }));
} finally {
  await client.close();
}
