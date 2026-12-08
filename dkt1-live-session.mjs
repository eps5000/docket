import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const r = await c.callTool({ name, arguments: args });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(`${name}: ${JSON.stringify(o)}`);
  return o;
}
try {
  const item = (await call('get_item', { id: 'DKT-1', view: 'full' })).item;
  console.log(JSON.stringify({ phase: 'before', id: item.id, status: item.status, version: item.version, lead: item.lead, runs: item.runs?.map(r => ({ run_id: r.run_id, state: r.state, run_state: r.run_state, orchestrator: r.orchestrator, dispatch_observation: r.dispatch_observation })) }));
  if (!JSON.stringify(item).includes('run_01M8DNKW8E2W15YRMX2B77MCFZ')) throw new Error('Expected DKT-1 run absent');
  const observation = await call('update_run_status', { id: 'DKT-1', coordinator: 'orca', dispatch_observation: { claimed_run: 'run_01M8DNKW8E2W15YRMX2B77MCFZ', dispatch_id: 'ctx_4ff84af7c5b5', state: 'live' } });
  console.log(JSON.stringify({ phase: 'observation', result: observation }));
  const heartbeat = await call('heartbeat', { run_id: 'run_01M8DNKW8E2W15YRMX2B77MCFZ', note: 'Resumed same DKT-1 producer run after verified live Orca dispatch; recording DKT-44 handoff and advancing DKT-41/40 gates.' });
  console.log(JSON.stringify({ phase: 'heartbeat', result: heartbeat }));
} finally {
  await c.close();
}
