import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'PR #258 exact 6eb9d04a3a663e9aa117dfd82aa881e38df8f7b7/base c7adadb: independent SOURCE/PRIVACY/BEHAVIOR PASS, GitHub CI run 46139426184 terminal success (14 SUCCESS, 1 SKIPPED full-suite, 1 NEUTRAL queue check; no pending/failure), all four e2e shards passed. Fresh Docket parts show only DKT-41 in-flight on registered gh collector/test paths, no leases or DKT-12/40 overlap; global active 3/4 and DKT-1 children 2/2. Main remains c7adadb, PR CLEAN/MERGEABLE and exact three files. One normal @mergifyio queue request at https://github.com/eps5000/docket/pull/258#issuecomment-7238605410 (11:31:12Z); queue acceptance, combined Full, merge, resulting-main and installed proof remain pending. No host action.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
