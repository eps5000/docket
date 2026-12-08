import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'update_run_status', arguments: {
    id: 'DKT-34', coordinator: 'orca', park_minutes: 60,
    park_reason: 'PR #233 containment source delivered on main f27908d with exact CI, combined Full and resulting-main CI/image proof. The remaining real startup step waits on DKT-35 task-only broker identity/lease and independently reviewed installed/Orca process containment; no client invocation or DKT-10 acceptance.',
    waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 producer/coordinator', event: 'DKT-35 approved broker lease and independently reviewed four-surface launcher handoff', due_at: '2026-11-28T02:00:00Z', source_item: 'DKT-35' } },
  }});
  const out = r.structuredContent ?? r;
  console.log(JSON.stringify(out));
  if (r.isError || out.code) process.exitCode = 2;
} finally { await c.close(); }
