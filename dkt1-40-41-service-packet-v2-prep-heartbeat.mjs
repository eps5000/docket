import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const [id, run_id, note] of [
    ['DKT-1', 'run_01M8DNKW8E2W15YRMX2B77MCFZ', 'Same DKT-1 producer Live: DKT-3 corrected DKT-41 service-only packet v2 SHA295D3F09 independent PREP PASS, --no-build and RepoDigest preflight; a7 image absent, separate immutable pull GO and later full quiet START/RELEASE pending. DKT-41 installed HOLD, DKT-40 export NO-START; DKT-10/35 parked broker wake15:00Z.'],
    ['DKT-40', 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', 'Same DKT-40 claim Live; v11 independent PREP PASS only and expires on DKT-41 service install. DKT-3 export executable route v2 NO-GO; no f778 pull/backup/export/START. DKT-41 service packet v2 PREP PASS only, separate a7 pull/quiet gates pending.'],
    ['DKT-41', 'run_01M8GWX9TZV32ENWD3PD31XQEZ', 'Same DKT-41 claim Live: reviewed source main a7, installed proof plan PREP PASS; DKT-3 service-only v2 SHA295D3F09 independently PREP PASS after --no-build/RepoDigest correction. a7 image absent locally; separate immutable pull GO and full quiet START/RELEASE pending; installed check HOLD, no forced Sync.'],
  ]) {
    const r = await c.callTool({ name: 'heartbeat', arguments: { run_id, note } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(`${id}: ${JSON.stringify(o)}`);
    console.log(JSON.stringify({ id, lease_expires_at: o.lease_expires_at }));
  }
} finally { await c.close(); }
