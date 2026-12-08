import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'update_run_status', arguments: { id: 'DKT-34', coordinator: 'orca', resume: true, current_action: 'DKT-32 pinned-main rotations verified; requeueing reviewed PR #233 after fresh exact-head/source gates, then checking combined and resulting-main. Real clients/credentials remain STOP.' } });
  console.log(JSON.stringify(r.structuredContent ?? r));
} finally { await c.close(); }
