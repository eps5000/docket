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
  const content_text = await readFile(new URL('./dkt41-installed-ci-actiontime-v1.md', import.meta.url), 'utf8');
  const d = await call('put_document', { item_id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', name: 'dkt41-installed-ci-actiontime-v1.md', kind: 'planning', content_text });
  console.log(JSON.stringify({ document_version_id: d.document_version_id, sha256: d.sha256 }));
  const note = await call('add_note', { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: `SOURCE DELIVERED only: reviewed PR #258 exact 6eb9d04, combined #259 da0722f Full CI 46140290150 success, merged main 148ea904d094883bc9fd6fd42c17bfcc7a923dfe at 11:39:33Z with same parents/tree 0376fe58, resulting-main CI 46140914668 and image 46140914656 both success. Immutable image index sha256:9e05f3b15a7ddb3536572fa52c96c4d92ab1686c90d568f37c66ac3cd601df77, linux/amd64 sha256:e63ec46e6670eca3ef7851e3b08186995301792b274f26b2b019cd9de781bcb1. Host PREP v1 ${d.document_version_id} SHA ${d.sha256} requests DKT-3 sole-writer action-time review of installed service/helper gap. No install or host START; installed card proof and check remain TODO.` });
  console.log(JSON.stringify({ note_at: note.event?.at ?? note.event?.created_at }));
} finally { await c.close(); }
