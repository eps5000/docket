import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-1', 'DKT-10', 'DKT-34', 'DKT-35']) {
    const r = await c.callTool({ name: 'get_item', arguments: { id, view: 'full' } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(JSON.stringify(o));
    const i = o.item;
    console.log(JSON.stringify({ id, status: i.status, version: i.version, lead: i.lead, blocked_by: i.blocked_by, resume: i.resume, checks: i.checklist?.checks?.map(x => ({ id: x.id, state: x.state, text: x.text })) }));
  }
} finally { await c.close(); }
