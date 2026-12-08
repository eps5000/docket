import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const externalWake = {
  actor: 'DKT-1 producer/coordinator',
  event: 'External approved dedicated API broker identity/account-billing lease source and independent installed/Orca process-containment review receipt',
  due_at: '2026-11-28T03:00:00Z',
};
const childWake = { ...externalWake, source_item: 'DKT-35' };
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['DKT-35', 'Fake-only source is delivered at main de5d8e5. Await external approved broker identity and real account/billing-bound lease source plus independently reviewed Codex, Claude and Orca process containment; no real client action.', externalWake],
    ['DKT-10', 'Still blocked by DKT-34 and DKT-35 real startup; no four-client acceptance or independent checks. Await external broker and containment receipt, not the fake source delivery.', childWake],
    ['DKT-1', 'DKT-35 fake-only source delivered; DKT-34 startup, DKT-10 pilot and DKT-2 Release await external approved broker/lease source and independently reviewed four-surface containment.', childWake],
  ];
  for (const [id, park_reason, wake] of calls) {
    const r = await c.callTool({
      name: 'update_run_status',
      arguments: { id, coordinator: 'orca', park_reason, waiting_on: { orchestrator: true, wake } },
    });
    const o = r.structuredContent ?? r;
    console.log(JSON.stringify({ id, result: o }));
    if (r.isError || o.code) process.exit(2);
  }
} finally { await c.close(); }
