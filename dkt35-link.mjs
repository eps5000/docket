import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const args of [
    { from: 'DKT-33', to: 'DKT-35', type: 'relates', run_id: 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK' },
    { from: 'DKT-35', to: 'DKT-34', type: 'relates', run_id: 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK' },
    { from: 'DKT-35', to: 'DKT-10', type: 'blocks', satisfied_when: 'done', run_id: 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK' },
  ]) {
    const r = await c.callTool({ name: 'link_items', arguments: args });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify(out));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
