import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'PR #258 exact reviewed head 6eb9d04a3a663e9aa117dfd82aa881e38df8f7b7 passed hosted CI 46139426184, entered one normal Mergify queue at 11:31:20Z, and combined PR #259 head da0722f1dd541e8aa757ddbc0cc3acfb4f5af884 passed terminal Full (build/e2e/full-suite, run 46140290150). Mergify merged #258 to main at 11:39:33Z as 148ea904d094883bc9fd6fd42c17bfcc7a923dfe. Resulting-main CI 46140914668 and image 46140914656 are in progress. Installed service/helper remains prior c7adadb until DKT-3 sole-writer action-time host review; installed DKT-41 check TODO. DKT-40 packet main pin must be refreshed separately.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
