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
  for (const id of ['DKT-44', 'DKT-41', 'DKT-40', 'DKT-3', 'DKT-12', 'DKT-13', 'DKT-1']) {
    const o = await call('get_item', { id, view: 'full' });
    const i = o.item;
    console.log(JSON.stringify({ id, status: i.status, version: i.version, title: i.title, lead: i.lead, blocked_by: i.blocked_by, checklist: i.checklist, links: i.links, runs: i.runs?.map(r => ({ run_id: r.run_id, run_state: r.run_state, orchestrator: r.orchestrator, dispatch_observation: r.dispatch_observation })), notes: i.notes?.slice(-4) }));
  }
  const d = await call('get_digest', { project: 'DKT' });
  console.log(JSON.stringify({ digest: d }));
} finally { await c.close(); }
