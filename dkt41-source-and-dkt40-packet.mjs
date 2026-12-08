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
  const d41 = await call('add_note', { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'Source correction on registered branch eps5000/dkt-41-ci-ingest-fix: bounded GitHub REST .github/workflows/ci.yml identity, exact repository/run URL, unique commit-to-PR association for merged PR with empty pull_requests, and 24-hour merged-PR lookback plus CI request reserve/rotation. Read-only local collector against GitHub found PR #249 exact PR-head run 46120160669 and resulting-main run 46121565220, both passed, without a combined link. Focused tests 40 passed/5 skipped, full workspace typecheck and lint passed. This is local source proof only; changed-head review, hosted CI, queue, resulting-main, install and installed card readback remain required. Installed DKT-41 acceptance stays TODO.' });
  console.log(JSON.stringify({ d41_note_at: d41.event?.at ?? d41.event?.created_at }));
  const content_text = await readFile(new URL('./dkt40-actiontime-v5.md', import.meta.url), 'utf8');
  const d40 = await call('put_document', { item_id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', name: 'dkt40-actiontime-v5.md', kind: 'planning', content_text });
  console.log(JSON.stringify({ d40_document_version_id: d40.document_version_id, sha256: d40.sha256 }));
  const note = await call('add_note', { id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', text: `PREP v5 ${d40.document_version_id} (SHA ${d40.sha256}) corrects the stale DKT-44 overflow reason. Read-only 11:07Z preflight saw current audit 133 targets P12/E121, more=false, stale=false; 7420 installed c7adadb and 7421 occupied/healthy; /data has 759,790,350,336 available bytes and 291,906,857 data bytes, but this is not an action-time Docker VM/scratch quota or recovery verdict. Immutable export image absent locally; no protected backup/scratch restore, actual all-custodian no-write/no-wake ACKs, independent Phase A/B START, or export. DKT-3 is sole possible host writer after its DKT-12 window closed; no host work authorized by this packet.` });
  console.log(JSON.stringify({ d40_note_at: note.event?.at ?? note.event?.created_at }));
} finally {
  await c.close();
}
