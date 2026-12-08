import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-1', run_id: 'run_01M8DNKW8E2W15YRMX2B77MCFZ',
    text: 'Same DKT-1 producer remains reported/Live, not parked. DKT-41 service-only packet v2 SHA295D3F09 independently PREP PASS, but immutable a7 image remains absent locally; coordinator holds separate digest-only PULL GO pending DKT-3 sole Docker writer/process/worker census. Named bounded next event is DKT-3 exact pull GO/NO-GO and local RepoDigest receipt, or 2026-11-28T14:10:00Z checkpoint, whichever first, for DKT-1/40/41 lease/custody and any later exact quiet interval ACK. No pull/quiet START/installed DKT-41 PASS or DKT-40 export inferred. DKT-10/35 same parked broker wakes15:00Z; DKT-13 unknown custody retained, Gameflow disabled.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
