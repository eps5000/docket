import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const [run_id, item] of [
    ['run_01M8FQ4RSP9N0GCGR2H3JRSPHK', 'DKT-33'],
    ['run_01M8FJMBM6EDDZGVYCXXE2XBFW', 'DKT-34'],
  ]) {
    const r = await c.callTool({
      name: 'park_run',
      arguments: {
        run_id,
        reason: `${item} source/design work stopped for proposed DKT-32 v6 Docket 7420 quiet interval. Independent source/design review passed; source delivery and real client gates remain separate. No Docket write or wake until explicit RELEASE.`,
        waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 producer/coordinator', event: 'Explicit Docket 7420 quiet RELEASE and fresh source gate', due_at: '2026-11-28T01:05:00Z' } },
      },
    });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify({ item, out }));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
