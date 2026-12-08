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
  const content_text = await readFile(new URL('./dkt41-installed-freshness-proof-v1.md', import.meta.url), 'utf8');
  const d = await call('put_document', { item_id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', name: 'dkt41-installed-freshness-proof-v1.md', kind: 'planning', content_text });
  console.log(JSON.stringify({ document_version_id: d.document_version_id, sha256: d.sha256 }));
  const n = await call('add_note', { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: `Producer installed proof plan ${d.document_version_id} SHA ${d.sha256} binds reviewed PR #260/main a7 source, immutable a7 image, installed c7 service/main148 helper gap, DKT-3 sole-writer independent host gate, and exact post-RELEASE natural two-cycle #258 API/UI/keyboard/last-observed acceptance. This is a readback plan only, not install START or installed PASS. DKT-40 v11 PREP PASS but expires on service change and export route v2 NO-GO; DKT-13 unknown custody retained, Gameflow disabled.` });
  console.log(JSON.stringify({ note_at: n.event?.at ?? n.event?.created_at }));
} finally { await c.close(); }
