import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'get_context', arguments: { id: 'DKT-41', budget: 'medium' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  const x = o.context;
  console.log(JSON.stringify({ id: x.item?.id, status: x.item?.status, branch: x.shared?.declaration?.branch,
    changes: x.shared?.declaration?.changes?.map(p => p.part), overlaps: x.shared?.overlapping,
    leases: x.shared?.leases, radar: x.shared?.radar, truncated: x.shared?.truncated }));
} finally { await c.close(); }
