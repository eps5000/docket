import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-10', 'DKT-35']) {
    const r = await c.callTool({ name: 'get_context', arguments: { id, budget: 'small' } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(JSON.stringify(o));
    const x = o.context;
    console.log(JSON.stringify({ id, status: x.item?.status, run: x.run?.run_id, lead: x.item?.lead,
      blockers: x.blockers, decisions: x.decisions, current_step: x.current_step,
      latest_notes: x.notes?.slice?.(-3), shared_overlap: x.shared?.overlapping, shared_leases: x.shared?.leases }));
  }
} finally { await c.close(); }
