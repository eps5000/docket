import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const [id, run_id, note] of [
    ['DKT-1', 'run_01M8DNKW8E2W15YRMX2B77MCFZ', 'Same DKT-1 producer active after explicit helper quiet RELEASE12:36:45Z; DKT-41 installed card provisional, natural post-RELEASE exact CI observation pending; DKT-40 v9 separate PREP.'],
    ['DKT-40', 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', 'Same DKT-40 active claim after helper quiet RELEASE; PREP v9 independently delta-reviewed, export Phase A/B separate NO-START.'],
  ]) {
    const r = await c.callTool({ name: 'heartbeat', arguments: { run_id, note } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(`${id}: ${JSON.stringify(o)}`);
    console.log(JSON.stringify({ id, lease_expires_at: o.lease_expires_at }));
  }
} finally { await c.close(); }
