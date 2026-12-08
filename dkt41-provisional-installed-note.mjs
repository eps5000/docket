import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'POST-RELEASE PROVISIONAL installed readback: DKT-3 reviewed helper-only install/released 12:36:45Z, installed service remains healthy c7adadb container 47e80ca..., installed host Sync helper gh.mjs SHA B14C20F6 and github.mjs SHA 263BD860 match exact main148 source (16/16 target, one PID by host writer). Read-only /api/work DKT-41 selects merged PR #258, stale=false, exact pr_head CI46139426184/attempt1/head6eb9d04 passed and main CI46140914668/attempt1/head148ea904 passed, Combined absent. Isolated headless browser shows exact /actions/runs/<id>/attempts/1 links, safe _blank noopener/noreferrer, zero nested anchors, DKT-1 Epic activity and keyboard Enter navigation PASS. Both workflow_runs.observed_at=12:35:21.017Z predates explicit RELEASE12:36:45Z; strict post-RELEASE natural rotation remains outstanding. Installed acceptance/check TODO; no forced sync or host action.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
