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
  const content_text = await readFile(new URL('./dkt40-actiontime-v7.md', import.meta.url), 'utf8');
  const d = await call('put_document', { item_id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', name: 'dkt40-actiontime-v7.md', kind: 'planning', content_text });
  console.log(JSON.stringify({ document_version_id: d.document_version_id, sha256: d.sha256 }));
  const note = await call('add_note', { id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', text: `PREP v7 ${d.document_version_id} SHA ${d.sha256} adds exact Orca terminal/session census and named Gameflow coordinator no-write/no-wake custody for eight retained idle GF-231 Codex automation sessions that DKT-12 found outside the worker list. Disabled Gameflow schedules alone do not satisfy this gate; no Gameflow terminal closure or mutation is authorized. v6 zero-prune backup-now and full run/wake/lease gates remain. DKT-1/40/41 source work is live, PR #258 may change the main pin, and START remains NO-GO. No host action taken.` });
  console.log(JSON.stringify({ note_at: note.event?.at ?? note.event?.created_at }));
} finally { await c.close(); }
