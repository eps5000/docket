import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const [id, run_id, note] of [
    ['DKT-1', 'run_01M8DNKW8E2W15YRMX2B77MCFZ', 'Same DKT-1 producer active; DKT-41 source delivered main148, installed proof pending DKT-3 host review; DKT-40 PREP v8 separate NO-START.'],
    ['DKT-40', 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', 'Same DKT-40 claim active; PREP v8 pin revised main148/service c7/export f778, independent host review pending; no START.'],
    ['DKT-41', 'run_01M8GWX9TZV32ENWD3PD31XQEZ', 'Same DKT-41 claim active; reviewed PR/queue/resulting-main source delivered, installed service/helper and card proof pending.'],
  ]) {
    const r = await c.callTool({ name: 'heartbeat', arguments: { run_id, note } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(`${id}: ${JSON.stringify(o)}`);
    console.log(JSON.stringify({ id, lease_expires_at: o.lease_expires_at }));
  }
} finally { await c.close(); }
