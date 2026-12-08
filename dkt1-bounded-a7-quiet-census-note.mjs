import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-1', run_id: 'run_01M8DNKW8E2W15YRMX2B77MCFZ',
    text: 'Same DKT-1 producer remains reported/Live, not parked. DKT-3 a7 digest-only pull once/exit0 and local RepoDigest/platform/OCI receipt is complete, but service install quiet has NO START. Named bounded next actor is DKT-3 sole host writer/coordinator for exact full current Docket/GF retained-session roster, writer/wake/lease/recovery verdict and proposed <=15m interval; wake this producer on that packet/NO-GO or by 2026-11-28T14:15:00Z, whichever first, for same DKT-1/40/41 custody/lease review and any interval-specific ACK. DKT-41 installed HOLD, DKT-40 v11 PREP/export NO-START; DKT-10/35 same parked broker wakes15:00Z.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
