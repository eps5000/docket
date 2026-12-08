import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const name = 'dkt41-installed-freshness-proof-v2.md';
const content_text = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
const localSha = createHash('sha256').update(content_text).digest('hex');
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const before = (await call('get_item', { id: 'DKT-41', view: 'full' })).item;
  if (before.lead?.run_id !== 'run_01M8HJMPERDE1FJ4MVYFB9TCW6' || before.lead?.run_state !== 'parked') {
    throw new Error('DKT-41 exact parked lead changed');
  }
  const document = await call('put_document', { item_id: 'DKT-41', name, kind: 'planning', mime: 'text/markdown', content_text });
  if (document.sha256.toLowerCase() !== localSha) throw new Error('Document hash mismatch');
  await call('add_note', { id: 'DKT-41', text: `Producer installed proof plan v2 ${document.document_version_id} SHA ${document.sha256} is a typed planning attachment, not an installed verdict. Current 17:46Z /api/work selects PR #260, head 5275020/PR CI 46148058743, main a7/resulting CI 46149580492; Combined Unknown, older #258 historical only. Natural Sync and aged-passed links plus Work/Epic keyboard proof require separately reviewed installed readback after actual DKT-3 service START/RELEASE. DKT-41 same claim stays parked to19:15Z; no host action or forced Sync.` });
  const after = (await call('get_item', { id: 'DKT-41', view: 'full' })).item;
  console.log(JSON.stringify({ name, kind: 'planning', mime: 'text/markdown', local_sha256: localSha, document_version_id: document.document_version_id, document_sha256: document.sha256, size: document.size, claim: after.lead }));
} finally {
  await client.close();
}
