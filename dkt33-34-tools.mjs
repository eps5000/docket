import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const { tools } = await c.listTools();
  for (const t of tools.filter((t) => ['update_step','release_lead','set_status','finish_run'].includes(t.name))) {
    console.log(JSON.stringify({ name: t.name, description: t.description?.slice(0,600), inputSchema: t.inputSchema }));
  }
} finally { await c.close(); }
