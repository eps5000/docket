import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-33', 'DKT-34', 'DKT-10']) {
    const r = await c.callTool({ name: 'get_item', arguments: { id, view: 'full' } });
    const i = (r.structuredContent ?? r).item;
    console.log(JSON.stringify({ id, status: i?.status, version: i?.version, links: i?.links, lead: i?.lead, checklist: i?.checklist, open_question: i?.open_question, decisions: i?.decisions }));
  }
  const r = await c.callTool({ name: 'get_context', arguments: { id: 'DKT-33', budget: 'small' } });
  const x = (r.structuredContent ?? r).context;
  console.log(JSON.stringify({ context_keys: Object.keys(x ?? {}), shared: x?.shared, claim: x?.claim, workflow: x?.workflow, project: x?.project }));
} finally { await c.close(); }
