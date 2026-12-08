import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-35', 'DKT-10']) {
    const r = await c.callTool({ name: 'get_item', arguments: { id, view: 'summary' } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(JSON.stringify(o));
    const i = o.item;
    console.log(JSON.stringify({ id, status: i?.status, lead_state: i?.lead?.run_state,
      item_keys: Object.keys(i ?? {}), lead_keys: Object.keys(i?.lead ?? {}),
      waiting_on: i?.waiting_on, park_reason: i?.park_reason }));
  }
} finally { await c.close(); }
