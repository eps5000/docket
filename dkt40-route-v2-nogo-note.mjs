import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ',
    text: 'DKT-40 v10 planning packet SHA4482E643 independently PREP PASS, but DKT-3 executable host route v2 SHA0E216D7B received independent NO-GO with eight bounded corrections. DKT-3 sole host writer owns route revision and will rebind after PR #260 resulting-main pin; no image pull, backup, volume/container action, export or quiet START has occurred. Parked lead leases are suspended: revised v11 must require reported/open/needs_input leases beyond quiet end+10m and parked coordinator_park/producer_hold_until/held part leases/child restart and resume-ready transitions beyond that bound, plus exact named no-write/no-wake ACKs. Same DKT-40 claim stays active, export NO-START.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
