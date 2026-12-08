import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'declare_shared_changes', arguments: {
    id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', branch: 'eps5000/dkt-41-ci-freshness',
    changes: [
      { part: 'file:dkt-orca-audit-settings', change: 'change', note: 'Only server/src/domain/sync.ts CI snapshot freshness and exact-identity projection; no audit setting edit.' },
      { part: 'file:dkt-github-exact-ci', change: 'change', note: 'Only server/tests/unit/b62-github.test.ts and scoped WorkActivity.tsx CI age presentation if needed; no collector edit.' },
      { part: 'file:dkt-work-live-cards', change: 'change', note: 'Only web/src/components/kit/WorkActivity.tsx CI age presentation if needed; no activity model edit.' },
    ],
  } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ registered: o.registered, overlaps: o.overlaps, design_hold: o.design_hold, changes: o.declaration?.changes }));
} finally { await c.close(); }
