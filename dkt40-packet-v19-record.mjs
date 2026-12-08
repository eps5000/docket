import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
const name = 'dkt40-actiontime-v19.md';
const expectedRouteSha = '82F56E34A29A7BE20648FE9D093E4170DDED478ED82E08F08DF6932072890463';
const content_text = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
const localSha = createHash('sha256').update(content_text).digest('hex');
const routeSha = createHash('sha256').update(await readFile('C:/Users/erics/AppData/Local/Temp/dkt40-executable-route-a7-v16.md')).digest('hex').toUpperCase();
if (routeSha !== expectedRouteSha) throw new Error('Reviewed v16 route bytes changed');
async function readRun() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows.find(row => row.run_id === runId);
}
const before = await readRun();
if (before?.item_id !== 'DKT-40' || before.run_state !== 'parked' || before.lead_parked?.resume_ready !== false || before.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('DKT-40 exact same park changed before attachment');
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const document = await call('put_document', { item_id: 'DKT-40', name, kind: 'planning', mime: 'text/markdown', content_text });
  if (document.sha256.toLowerCase() !== localSha) throw new Error('Docket/local packet SHA mismatch');
  await call('add_note', { id: 'DKT-40', text: `Producer fifth-attempt typed v19 ${document.document_version_id} SHA ${document.sha256} freezes PREP cross-bind to independently FULL-PASSed v15 executable SHA95FB424F and independently delta-PASSed DKT3 executable v16 SHA ${expectedRouteSha}; fourth actual receipt SHA C54F0277. SAME DKT40 run remained parked at due22 resume_ready=true; coordinator-only update without run_id cursor19236 at22:01:47Z re-held SAME claim to named DKT3 wake23:30/resume_ready=false. Candidate22:20-22:45/E=actual START+35m nominal22:55 is PREP; DKT10/35 due21 scopes require fresh custody. v19 needs its OWN independent exact-byte review. No fifth quiet ACK/START, host/export action, cleanup, DKT40 Done or DKT1 Epic Done.` });
  const after = await readRun();
  if (after?.item_id !== 'DKT-40' || after.run_state !== 'parked' || after.lead_parked?.resume_ready !== false || after.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('DKT-40 same park drifted after attachment');
  console.log(JSON.stringify({ at: new Date().toISOString(), path: new URL(`./${name}`, import.meta.url).pathname, bytes: Buffer.byteLength(content_text, 'utf8'), document_version_id: document.document_version_id, sha256: document.sha256, local_sha256: localSha, run_id: after.run_id, run_state: after.run_state, resume_ready: after.lead_parked.resume_ready, wake: after.lead_parked.waiting_on.wake.due_at }));
} finally {
  await client.close();
}
