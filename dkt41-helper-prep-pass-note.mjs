import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'DKT-3 sole host writer staged a helper-only Stop/Install/Start packet because installed c7 server already accepts workflow_runs/ci_by_pr and main148 changed only Sync gh.mjs/github.mjs plus test. Independent exact-byte reviewer PASSed packet v2 SHA 6F0850211A6340A5CC0B07061E68E922D8CA3FBEB252C913E499BE912EF3AC86 for PREP only. Current 7420 service remains c7; full 13-run and retained GF-session action-time census, writer/wake ACKs, protected rollback and exact bounded START are pending. No pull, install, host change or installed card proof from this PREP verdict; check TODO.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
