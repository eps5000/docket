import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const name = 'dkt41-installed-a7-readback-v1.md';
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
  if (before.lead?.run_id !== 'run_01M8HJMPERDE1FJ4MVYFB9TCW6' || before.lead?.run_state !== 'parked') throw new Error('DKT-41 exact parked claim changed');
  const document = await call('put_document', { item_id: 'DKT-41', name, kind: 'packet_attachment', mime: 'text/markdown', content_text });
  if (document.sha256.toLowerCase() !== localSha) throw new Error('Document hash mismatch');
  await call('add_note', { id: 'DKT-41', text: `Post-RELEASE producer a7 installed readback ${document.document_version_id} SHA ${document.sha256}, typed packet_attachment/text-markdown, separates relayed DKT-3 host/2 natural Sync receipts from producer current #260 API and isolated headless Work/Epic/item keyboard observations. At18:15:58Z the exact passed PR-head46148058743/main46149580492 snapshot remained visible >19m old, last-observed labels and safe attempt1 links; Combined Unknown. Independent installed verdict pending, so all installed checks remain TODO and same DKT-41 claim parked. DKT-40 v11 installed c7 pin stale, export NO-START; no forced Sync or Epic Done.` });
  const after = (await call('get_item', { id: 'DKT-41', view: 'full' })).item;
  console.log(JSON.stringify({ name, kind: 'packet_attachment', mime: 'text/markdown', size: document.size, local_sha256: localSha, document_version_id: document.document_version_id, document_sha256: document.sha256, claim: after.lead }));
} finally {
  await client.close();
}
