import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'heartbeat', arguments: { run_id: 'run_01M8DNKW8E2W15YRMX2B77MCFZ', note:
    'Same DKT-1 producer Live: DKT-41 freshness correction independently reviewed and source-delivered through PR #260/main a7 with resulting CI/image success; installed c7 service remains HOLD pending DKT-3 service-only reviewed host gate and natural exact card proof. DKT-40 v11 independently PREP PASS only and expires after service change, executable export route v2 NO-GO; no host START. DKT-10/35 approved broker/client still absent, same parked wakes15:00Z; DKT-13 unknown custody retained, Gameflow disabled.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ lease_expires_at: o.lease_expires_at }));
} finally { await c.close(); }
