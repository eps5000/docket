import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-41', 'DKT-40']) {
    const r = await c.callTool({ name: 'get_context', arguments: { id, budget: 'medium' } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(JSON.stringify(o));
    console.log(JSON.stringify({ id, context: o.context }));
  }
} finally { await c.close(); }
