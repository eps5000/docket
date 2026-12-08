import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-1', run_id: 'run_01M8DNKW8E2W15YRMX2B77MCFZ',
    text: 'Same DKT-1 producer remains reported/Live, not parked. DKT-41 source delivered main a7 and producer installed proof plan dv_01M8H5P0G14J0VB6QG0HH6WXG5 independently PREP PASS; next actor DKT-3 sole host writer for exact service-only a7 install/rollback packet and independent action-time gates. Bounded external checkpoint is packet PASS/NO-GO event or 2026-11-28T14:00:00Z, whichever first, for DKT-1/40/41 lease/custody review. DKT-40 v11 PREP PASS only, executable route v2 NO-GO and export NO-START. DKT-10/35 same parked real broker/client wakes15:00Z; DKT-13 unknown custody retained, Gameflow disabled.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
