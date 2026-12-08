import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ',
    text: 'PR #260 exact independently reviewed head 5275020387bafb9acecb5b1c1bc731949bf2cd9b / base148ea904 passed hosted PR CI 46148058743: 14 SUCCESS, expected PR full-suite SKIPPED, Mergify prequeue NEUTRAL, no pending/failure. Fresh OPEN/MERGEABLE, only four registered paths, Docket overlap/lease/radar clear; issued exactly one normal @mergifyio queue comment at13:16:25Z, issuecomment-7239818209. Queue admission, combined draft Full, merge and resulting-main CI/image remain unknown. Installed DKT-41 acceptance HOLD until reviewed new service install and stable exact card links; DKT-40 separate PREP/NO-START.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
