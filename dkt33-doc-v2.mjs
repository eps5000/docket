import { readFile } from 'node:fs/promises';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const run_id = 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const content_text = await readFile(new URL('./dkt33-broker-route-2026-11-27.md', import.meta.url), 'utf8');
  const r = await c.callTool({ name: 'put_document', arguments: { item_id: 'DKT-33', run_id, name: 'dkt33-broker-route-2026-11-27.md', kind: 'planning', content_text } });
  const out = r.structuredContent ?? r;
  console.log('put_document', JSON.stringify(out));
  if (r.isError || out.code) process.exit(2);
  const note = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-33', run_id, text: `Coordinator independent read-only review of v1 ${'dv_01M8FQ33Y3YP36NVZ51RWHEYPH'} found an inherited-environment privacy/behavior gap: a broker key in the agent environment can reach tool/shell descendants. Typed v2 ${out.document_version_id} (SHA ${out.sha256}) explicitly requires short-lived least-privilege account/billing-bound leases, revocation on STOP/drift, Codex native shell-environment filtering with separate least-privilege identity, Claude no-shell tool policy or STOP, fake descendant inheritance regression, and separate Orca startup proof. This is a source/design correction only; real credentials and clients remain held pending exact-version review.` } });
  console.log('add_note', JSON.stringify(note.structuredContent ?? note));
} finally { await c.close(); }
