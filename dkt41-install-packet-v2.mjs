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
  const content_text = await readFile(new URL('./dkt41-installed-ci-actiontime-v2.md', import.meta.url), 'utf8');
  const d = await call('put_document', { item_id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', name: 'dkt41-installed-ci-actiontime-v2.md', kind: 'planning', content_text });
  console.log(JSON.stringify({ document_version_id: d.document_version_id, sha256: d.sha256 }));
  const note = await call('add_note', { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: `Host PREP v2 ${d.document_version_id} SHA ${d.sha256} corrects v1's stale current-card PR identity: installed /api/work DKT-41 now selects merged PR #258 with workflow_runs=[] on c7adadb service/helper. Read-only new collector probe finds current #258 PR-head run 46139426184 at 6eb9d04 and resulting-main run 46140914668 at 148ea904, both passed; historical #249 has distinct 46120160669/46121565220 and is not the current Work card. Combined stays Unknown. Source delivery remains proven; DKT-3 independent packet review and action-time install gates remain, no host START. Installed card proof and check TODO.` });
  console.log(JSON.stringify({ note_at: note.event?.at ?? note.event?.created_at }));
} finally { await c.close(); }
