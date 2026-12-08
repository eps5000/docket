import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: {
    id: 'DKT-1',
    text: 'DKT-44 Done v5 handoff verified: PR #256 reviewed head 40fa1ec passed exact-head CI 46125940311, one queue and combined Full 46127824318; merged main c7adadb passed resulting-main CI 46128467831 and image 46128467834. Independently reviewed installed c7adadb service plus 16-file helper; one v2 verifier invocation at SHA 7CAC73F7 observed natural full-roster rotations at 10:34:27Z and 10:39:50Z, each 132 eligible (P12/E120), more=false, zero stale warnings/overflow; protected resources retained. DKT-41 installed card proof, DKT-40 current read-only export and DKT-12 scoped supervisor remain separate action-time gates; DKT-13 unknown custody remains held, Gameflow disabled, DKT-35/10 approved broker and real-client checks unresolved.'
  } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ event_id: o.event?.id, event_type: o.event?.type, at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
