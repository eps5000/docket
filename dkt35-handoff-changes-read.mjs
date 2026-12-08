import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-35', 'DKT-1']) {
    const response = await c.callTool({ name: 'get_changes', arguments: { item_id: id, limit: 20 } });
    const out = response.structuredContent ?? response;
    if (response.isError || out.code) throw new Error(`${id}: ${JSON.stringify(out)}`);
    console.log(JSON.stringify({ id, at: new Date().toISOString(), changes: out }));
  }
} finally { await c.close(); }
