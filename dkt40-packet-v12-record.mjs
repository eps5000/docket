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
  const name = 'dkt40-actiontime-v12.md';
  const content_text = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
  const localSha = createHash('sha256').update(content_text).digest('hex');
  const document = await call('put_document', { item_id: 'DKT-40', name, kind: 'planning', mime: 'text/markdown', content_text });
  if (document.sha256.toLowerCase() !== localSha) throw new Error('Docket/local SHA mismatch');
  await call('add_note', { id: 'DKT-40', text: `Producer PREP-only planning v12 ${document.document_version_id} SHA ${document.sha256} re-pins actual a7 7420/main148 Sync, separately absent f778 export image, DKT-41 same-claim Done v27 after independent installed PASS, and exact DKT-3 executable route v5 SHA6D0E1090 with independent PREP PASS. v11 installed-c7 premise is stale. v12 requires its own independent exact-byte producer review; no f778 pull GO, quiet/Phase A/B START, backup/scratch/export, forced Sync or Epic Done. Same DKT-40 claim remains parked to19:15Z.` });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ name, kind: 'planning', mime: 'text/markdown', size: document.size, document_version_id: document.document_version_id, sha256: document.sha256, local_sha256: localSha, lead: after.lead }));
} finally {
  await client.close();
}
