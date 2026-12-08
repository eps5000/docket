import { readFile } from 'node:fs/promises';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const r = await c.callTool({ name, arguments: args });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(`${name}: ${JSON.stringify(o)}`);
  return o;
}
try {
  const content_text = await readFile(new URL('./dkt40-actiontime-v10.md', import.meta.url), 'utf8');
  const d = await call('put_document', { item_id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', name: 'dkt40-actiontime-v10.md', kind: 'planning', content_text });
  console.log(JSON.stringify({ document_version_id: d.document_version_id, sha256: d.sha256 }));
  const note = await call('add_note', { id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', text: `PREP v10 ${d.document_version_id} SHA ${d.sha256} corrects DKT-41 status after CI links expired at the server 15-minute TTL: repository main148/new image index9e05; installed 7420 service still healthy c7adadb; installed host Sync helper now main148 16/16/one PID; distinct reviewed DKT-40 export image f778 absent locally. Previous helper quiet ACKs/START are spent; DKT-40 requires independent v10 delta review and new separate Phase A/B action-time gates. Current audit133/more=false/stale=false at12:39:10Z. DKT-10/35 broker checkpoints due13:00Z must be explicitly held/rebounded if a later export quiet intersects. No backup, pull, export or DKT-40 START.` });
  console.log(JSON.stringify({ note_at: note.event?.at ?? note.event?.created_at }));
} finally { await c.close(); }
