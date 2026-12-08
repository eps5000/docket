import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const tools = await c.listTools();
  const list = tools.tools.find(tool => tool.name === 'list_projects');
  const response = await c.callTool({ name: 'list_projects', arguments: {} });
  const out = response.structuredContent ?? response;
  if (response.isError || out.code) throw new Error(`list_projects: ${JSON.stringify(out)}`);
  console.log(JSON.stringify({ at: new Date().toISOString(), schema: list?.inputSchema, projects: out }));
} finally { await c.close(); }
