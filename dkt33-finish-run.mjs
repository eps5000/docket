import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'finish_run', arguments: {
    run_id: 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK', result: 'finished',
    summary: 'DKT-33 Exploration Done with owner-selected dedicated API credentials, independently reviewed no-copy design, and exact missing broker/startup capability pinned as DKT-35. DKT-10 remains directly blocked by DKT-35 and DKT-34; no real client acceptance inferred.',
    exit: { outcome: 'complete' },
  }});
  const out = r.structuredContent ?? r;
  console.log(JSON.stringify(out));
  if (r.isError || out.code) process.exitCode = 2;
} finally { await c.close(); }
