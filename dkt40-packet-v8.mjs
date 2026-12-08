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
  const content_text = await readFile(new URL('./dkt40-actiontime-v8.md', import.meta.url), 'utf8');
  const d = await call('put_document', { item_id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', name: 'dkt40-actiontime-v8.md', kind: 'planning', content_text });
  console.log(JSON.stringify({ document_version_id: d.document_version_id, sha256: d.sha256 }));
  const note = await call('add_note', { id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', text: `PREP v8 ${d.document_version_id} SHA ${d.sha256} distinguishes DKT-40 export source/image f778 from new repository main 148ea904 (CI 46140914668, image 46140914656, index 9e05f3) and current installed 7420 service/Sync helper c7adadb. Requires exact action-time source/Compose/resolved image/service/helper pin and independent re-review after any DKT-41 install or drift. v7 zero-prune, full 13-run/wake/lease, GF terminal/session custody and separate Phase A/B gates remain. Earliest 12:30-12:45Z is PREP target only, no START, backup, pull or export.` });
  console.log(JSON.stringify({ note_at: note.event?.at ?? note.event?.created_at }));
} finally { await c.close(); }
