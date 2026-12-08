import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-1', 'DKT-10', 'DKT-33', 'DKT-34']) {
    const r = await c.callTool({ name: 'get_item', arguments: { id, view: 'standard', fields: ['id', 'status', 'version', 'lead', 'blocked_by', 'unblocks', 'links', 'checklist', 'runs'] } });
    const out = r.structuredContent ?? r;
    const i = out.item ?? out;
    console.log(JSON.stringify({ code: out.code, message: out.message, id: i?.id, status: i?.status, version: i?.version, lead: i?.lead, blocked_by: i?.blocked_by, links: i?.links, runs: i?.runs?.map((run) => ({ run_id: run.run_id, run_state: run.run_state, parked: run.parked, orchestrator: run.orchestrator })) }));
  }
} finally { await c.close(); }
