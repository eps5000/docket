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
  const name = 'dkt40-actiontime-v17.md';
  const content_text = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
  const localSha = createHash('sha256').update(content_text).digest('hex');
  const document = await call('put_document', { item_id: 'DKT-40', name, kind: 'planning', mime: 'text/markdown', content_text });
  if (document.sha256.toLowerCase() !== localSha) throw new Error('Docket/local SHA mismatch');
  await call('add_note', { id: 'DKT-40', text: `Producer v17 ${document.document_version_id} SHA ${document.sha256} cross-binds FULL independently PREP-PASSed DKT-3 executable v11 SHA D37E26136FFDFE252B19ECA690B47813839D4A800CE08D67A065C5A3450B328C and second-quiet actual receipt SHA 62089A994D10B179D09602AC7DD8A8793AD5D10C23ECDC4F76BF3D3B70D33CE2. First A and second C actual Phase A passed, second Phase B source invariance passed but f778 B export was CREATED/NEVER STARTED and no archive exists; A/C/B remain retained. New D/E resources absent per host route, subject to action-time recheck. v17 requires its own independent exact-byte review. Candidate20:25-20:45/E=actual START+30m PREP only; same DKT40 self-park/wake21:00Z, DKT1/3 live claims require leases > actual E. No inherited custody ACK, Phase A/B GO, host/export START, cleanup or Epic Done.` });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ name, kind: 'planning', mime: 'text/markdown', size: document.size, document_version_id: document.document_version_id, sha256: document.sha256, local_sha256: localSha, lead: after.lead }));
} finally {
  await client.close();
}
