import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ',
    text: 'Independent Claude exact-head changed-source review PASS at 5275020387bafb9acecb5b1c1bc731949bf2cd9b / base148ea904 across four registered paths; no blocking SOURCE/PRIVACY/BEHAVIOR/a11y findings, with 200-snapshot cap and aged-status/text/test caveats disclosed in PR body. Fresh remote main and Docket overlap/lease/radar gate clear; pushed only reviewed head and opened PR #260, OPEN/MERGEABLE, exact four paths. Hosted PR CI plan run46148058743 in progress at13:07Z; no queue or combined/main proof yet. Installed DKT-41 check remains HOLD/Unknown until new source installs and stable exact card links are observed. No forced Sync or host action; DKT-40 separate PREP/NO-START.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
