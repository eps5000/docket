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
  const content_text = await readFile(new URL('./dkt40-actiontime-v6.md', import.meta.url), 'utf8');
  const d = await call('put_document', { item_id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', name: 'dkt40-actiontime-v6.md', kind: 'planning', content_text });
  console.log(JSON.stringify({ document_version_id: d.document_version_id, sha256: d.sha256 }));
  const note = await call('add_note', { id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', text: `PREP v6 ${d.document_version_id} SHA ${d.sha256} adds DKT-3 independent review's two hard gates: zero-prune backup-now proof in /data/backups and configured DOCKET_BACKUP_EXTRA_DIR, and full action-time held/paused/open-run custody with actual named no-write/no-wake ACKs, no quiet-window future wake, overdue wakes held, all leases beyond quiet end +10m, DKT-12 and Gameflow automations disabled. DKT-3 preliminary census found 13 open runs, 29 complete Orca pages/2863 workers and 15 live/unsettled entries; START remains NO-GO. No host action taken.` });
  console.log(JSON.stringify({ note_at: note.event?.at ?? note.event?.created_at }));
} finally { await c.close(); }
