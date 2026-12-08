import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'STRICT INSTALLED GATE WAIT after explicit helper quiet RELEASE12:36:45Z: current c7 service + main148 helper healthy, exact #258 PR-head/main API/card links and headless safe keyboard proof pass, but both workflow_runs.observed_at remain12:35:21.017Z pre-RELEASE. DKT-3 read-only helper state/log at12:40Z shows 198 PR candidates, 18 requests per ~75-85s cycle and next_ci_offset15; natural #258 revisit may take ~30-40 cycles. Next actor is installed GitHub Sync natural rotation; DKT-1 producer will recheck exact #258 observed_at and UI after it advances, with bounded check at13:00Z alongside DKT-10/35 broker wake review. No forced ingest, source edit, host action or installed PASS. DKT-40 v9 PREP PASS remains separate NO-START.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
