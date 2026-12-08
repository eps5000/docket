import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const result = await client.listTools();
  console.log(JSON.stringify(result.tools.filter(tool => ['add_note', 'update_step', 'update_check', 'set_status'].includes(tool.name)).map(tool => ({ name: tool.name, schema: tool.inputSchema }))));
} finally {
  await client.close();
}
