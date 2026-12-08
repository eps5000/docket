import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const run_id = 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['update_step', { id: 'DKT-33', run_id, step_id: 'wst_01M8FQ33ZMN82MWM2FH5BGDX60', state: 'done' }],
    ['update_step', { id: 'DKT-33', run_id, step_id: 'wst_01M8FQ33ZMN82MWM2FH5BGDX61', state: 'current' }],
    ['park_run', { run_id, reason: 'Typed DKT-33 owner-selected broker route and exact missing capability are recorded; independent coordinator official-client/privacy review of document dv_01M8FQ33Y3YP36NVZ51RWHEYPH remains before closing Exploration with a technical blocker. No client or credential action.', waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 coordinator', event: 'Independent DKT-33 broker-route document verdict', due_at: '2026-11-28T00:45:00Z', source_item: 'DKT-33' } } }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(name, JSON.stringify(out));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
