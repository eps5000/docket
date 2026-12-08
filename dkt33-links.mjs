import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['link_items', { from: 'DKT-34', to: 'DKT-10', type: 'blocks', satisfied_when: 'done' }],
    ['unlink_items', { link_id: 'lnk_01M8FJGCRADZ3JJ5N08QQ73BAV' }],
    ['link_items', { from: 'DKT-34', to: 'DKT-33', type: 'relates' }],
    ['add_note', { id: 'DKT-33', text: 'Owner Docket question q_01M8FPGGKTMETE4RHPXBRKZMZP was answered in owner UI at 23:52:44Z: dedicated task-only API credentials. This selects a route, not a broker identity or credential. Corrected dependency graph: DKT-34 now directly blocks DKT-10 until real startup is Done; DKT-33 retains its DKT-10 block while the broker path is shaped, and DKT-34 relates to DKT-33 rather than blocking the Exploration that supplies its material auth choice. No DKT-10 check or real client action is inferred.' }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(name, JSON.stringify(out));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
