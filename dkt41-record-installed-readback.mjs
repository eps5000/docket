import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: {
    id: 'DKT-41',
    text: 'Installed c7adadb read-only 7420 probe via isolated headless Chromium: DKT-1 Epic card shows reported lead/recent activity and separate workflow status; DKT-41 Work row shows Ready, PR #249, safe PR-checks link, and PR run/Combined/Main as Unknown. Epic primary link received keyboard focus and Enter opened DKT-1; zero nested anchors; external links use GitHub HTTPS and noopener/noreferrer. DKT-38 item displays Done with no active lead. Current /api/work DKT-41 GitHub workflow_runs is empty, so exact PR-head/combined/resulting-main run links are unproven on installed data despite prior CI receipts; the installed acceptance check remains TODO pending source-of-truth run ingestion or a separately reviewed readback. No service/helper or host write occurred.'
  } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ type: o.event?.type, at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
