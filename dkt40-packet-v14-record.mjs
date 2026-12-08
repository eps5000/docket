import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const before = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  if (before.lead?.run_id !== 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0' || before.lead?.run_state !== 'parked') throw new Error('DKT-40 exact parked claim changed');
  const name = 'dkt40-actiontime-v14.md';
  const content_text = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
  const localSha = createHash('sha256').update(content_text).digest('hex');
  const document = await call('put_document', { item_id: 'DKT-40', name, kind: 'planning', mime: 'text/markdown', content_text });
  if (document.sha256.toLowerCase() !== localSha) throw new Error('Docket/local SHA mismatch');
  await call('add_note', { id: 'DKT-40', text: `Producer planning v14 ${document.document_version_id} SHA ${document.sha256} supersedes v13 SHA ADEF7F34 before independent review. Correct DKT-41 plan-v2 SHA is EAD1, not v12 EADB; DKT-3's separate one-action f778 pull PASS18:36Z was spent and locally verified, and same DKT-40 self-parked named wake/waiting_on.until extended exactly20:00Z after Docket refused park_minutes. Route v5 SHA6D0E1090 remains historical PREP PASS but its absence/19:15 wake observations drifted and require DKT-3 executable rebind plus independent review before Phase A. Producer v14 also awaits its own independent exact-byte review. No Phase A/B/export START.` });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ name, kind: 'planning', mime: 'text/markdown', size: document.size, document_version_id: document.document_version_id, sha256: document.sha256, local_sha256: localSha, lead: after.lead }));
} finally {
  await client.close();
}
