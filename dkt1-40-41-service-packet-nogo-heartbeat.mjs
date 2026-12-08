import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const [id, run_id, note] of [
    ['DKT-1', 'run_01M8DNKW8E2W15YRMX2B77MCFZ', 'Same DKT-1 producer Live after named DKT-41 service packet v1 NO-GO wake: Compose build context needs --no-build on both reviewed up commands plus preflight local RepoDigest checks. DKT-3 sole writer correcting for independent delta review; no host action/START. DKT-41 installed HOLD, DKT-40 export NO-START; DKT-10/35 real broker parked wakes15:00Z.'],
    ['DKT-40', 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', 'Same DKT-40 claim Live; v11 PREP PASS only, executable export route v2 NO-GO. DKT-41 service packet v1 NO-GO and no host action; v11 expires on any later service install, then re-pin/re-review. No pull/backup/export/START.'],
    ['DKT-41', 'run_01M8GWX9TZV32ENWD3PD31XQEZ', 'Same DKT-41 claim Live; source delivered main a7, producer installed proof plan PREP PASS. DKT-3 service-only packet v1 independently NO-GO on Compose build fallback; correcting --no-build and local RepoDigest preflight. Installed check HOLD, no host START or forced Sync.'],
  ]) {
    const r = await c.callTool({ name: 'heartbeat', arguments: { run_id, note } });
    const o = r.structuredContent ?? r;
    if (r.isError || o.code) throw new Error(`${id}: ${JSON.stringify(o)}`);
    console.log(JSON.stringify({ id, lease_expires_at: o.lease_expires_at }));
  }
} finally { await c.close(); }
