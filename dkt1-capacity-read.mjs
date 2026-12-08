import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'get_digest', arguments: { project: 'DKT' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  const d = o;
  console.log(JSON.stringify({ cursor: d.cursor, runs: d.runs?.rows?.filter(x => ['DKT-1','DKT-3','DKT-12','DKT-40','DKT-41'].includes(x.item_id)).map(x => ({ item_id: x.item_id, state: x.state, run_id: x.run_id })), inventory: { queued: d.resource_inventory?.queued, active: d.resource_inventory?.active, parked: d.resource_inventory?.parked, global_limit: d.resource_inventory?.global_limit, global_active: d.resource_inventory?.global_active, per_epic_limit: d.resource_inventory?.per_epic_limit, rows: d.resource_inventory?.rows?.rows?.filter(x => ['DKT-1','DKT-3','DKT-12','DKT-40','DKT-41'].includes(x.item_id)).map(x => ({ item_id: x.item_id, state: x.state, epic: x.epic, stale: x.stale, terminal_state: x.terminal_state })) } }));
} finally { await c.close(); }
