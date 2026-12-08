import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'get_context', arguments: { id: 'DKT-34', budget: 'medium' } });
  const x = (r.structuredContent ?? r).context;
  console.log(JSON.stringify({ item: { id: x?.item?.id, status: x?.item?.status, version: x?.item?.version }, shared: x?.shared }));
  const q = await c.callTool({ name: 'get_item', arguments: { id: 'DKT-34', view: 'standard', fields: ['id','status','version','lead','runs'] } });
  const i = (q.structuredContent ?? q).item;
  console.log(JSON.stringify({ id: i?.id, status: i?.status, version: i?.version, lead: i?.lead }));
} finally { await c.close(); }
