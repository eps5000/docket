import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'update_run_status', arguments: {
    id: 'DKT-33', coordinator: 'orca', park_reason: 'Owner-selected broker route and exact missing capability are recorded; independent coordinator review of typed document dv_01M8FQ33Y3YP36NVZ51RWHEYPH remains before closing Exploration. No client or credential action.',
    waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 coordinator', event: 'Independent broker-route document review verdict', due_at: '2026-11-28T00:45:00Z' } },
  } });
  console.log(JSON.stringify(r.structuredContent ?? r));
} finally { await c.close(); }
