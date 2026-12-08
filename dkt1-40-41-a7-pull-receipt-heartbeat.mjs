import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const [id, run_id, note] of [
    ['DKT-1', 'run_01M8DNKW8E2W15YRMX2B77MCFZ', 'Same DKT-1 producer Live: DKT-3 separately authorized a7 immutable digest pull completed exactly once, local RepoDigest/index/platform/OCI a7 verified; c7 service/dev healthy, no backup/stop/install. DKT-41 installed HOLD pending full action-time census and explicit quiet START; DKT-40 export NO-START. DKT-10/35 same parked broker wakes15:00Z.'],
    ['DKT-40', 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', 'Same DKT-40 claim Live; v11 PREP PASS only and will expire after DKT-41 a7 service install. DKT-3 a7 service image pull receipt is distinct from f778 export image; no f778 pull, backup, export or DKT-40 START.'],
    ['DKT-41', 'run_01M8GWX9TZV32ENWD3PD31XQEZ', 'Same DKT-41 claim Live; service-only packet v2 PREP PASS, a7 immutable image pull once/exit0 with matching local RepoDigest/index/platform/OCI. c7 service/dev healthy; full action-time roster/writer/lease/wake/recovery and exact quiet START/RELEASE pending. Installed check HOLD, no forced Sync.'],
  ]) {
    const r = await c.callTool({ name: 'heartbeat', arguments: { run_id, note } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(`${id}: ${JSON.stringify(o)}`);
    console.log(JSON.stringify({ id, lease_expires_at: o.lease_expires_at }));
  }
} finally { await c.close(); }
