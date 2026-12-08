import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const listing = await client.listTools();
  console.log(JSON.stringify({ tool_names: listing.tools.filter(tool => /^(get_context|get_run|get_changes|get_document|list_runs|list_documents)$/.test(tool.name)).map(tool => ({ name: tool.name, schema: tool.inputSchema })) }));
  const response = await client.callTool({ name: 'get_context', arguments: { id: 'DKT-40', budget: 'large' } });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`get_context: ${JSON.stringify(result)}`);
  console.log(JSON.stringify({ context: result }));
} finally {
  await client.close();
}
