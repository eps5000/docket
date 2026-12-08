import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
const name = 'dkt40-fifth-actual-export-receipt-20261128.md';
const receiptSha = '7A3091C58A5F98D3F0B7CF014C4EC4F3126190148746368CAFB49E6879A4DC75';
const archiveSha = '5302992933A85F06EDF3B4B293BE5787FE57AA0CFBC6593472BDF87D6D8C5D41';
const content_text = await readFile(`C:/Users/erics/AppData/Local/Temp/${name}`, 'utf8');
if (createHash('sha256').update(content_text).digest('hex').toUpperCase() !== receiptSha) throw new Error('Frozen fifth actual receipt SHA drift');
async function readRun() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows.find(row => row.run_id === runId);
}
const before = await readRun();
if (before?.item_id !== 'DKT-40' || before.run_state !== 'parked' || before.lead_parked?.resume_ready !== false || before.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('DKT40 exact same self-park changed');
const priorWait = JSON.stringify(before.lead_parked.waiting_on);
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const document = await call('put_document', { item_id: 'DKT-40', name, kind: 'packet_attachment', mime: 'text/markdown', content_text });
  if (document.sha256.toUpperCase() !== receiptSha) throw new Error('Docket/local fifth actual receipt SHA mismatch');
  await call('add_note', { id: 'DKT-40', text: `Fifth quiet explicit START22:20:20Z/Phase B GO22:27:25Z/RELEASE22:37:59Z: DKT3 frozen ACTUAL receipt ${document.document_version_id} SHA ${receiptSha} (local path C:\\Users\\erics\\AppData\\Local\\Temp\\${name}). Independent ACTUAL H protected backup/isolated restore plus task-only I prep recovery/privacy/writer PASS ctx_211ce0c91272; independent ACTUAL Phase B archive/source-invariance/privacy/resource PASS ctx_dcb53c83345e after one f778 export. One 6,153,987B archive SHA ${archiveSha} retained ONLY in I scratch; same original Relay/Sync restarted healthy and a7/dev healthy. DKT40 SAME run remains Progress/partial self-parked ready=false/wake23:30; A/C/B/D/F/H/I retained, E/G absent. Separate installed one-shot readback, independent acceptance, current checklist step/check and DKT2 link remain; no cleanup, second export or Done.` });
  await call('update_run_status', { id: 'DKT-40', coordinator: 'orca',
    current_action: `SAME DKT40 Progress/partial self-park after fifth quiet explicit RELEASE22:37:59Z. Frozen ACTUAL receipt ${document.document_version_id} SHA${receiptSha}; H protected backup/isolated restore plus task-only I prep independently ACTUAL PASS ctx_211ce0c91272. ONE f778 I scratch export archive 6,153,987B SHA${archiveSha}, verifier exit0 and unchanged source metadata independently ACTUAL Phase B PASS ctx_dcb53c83345e; original Relay/Sync and a7/dev healthy. Separate installed one-shot readback, independent acceptance, last checklist step/check and DKT2 receipt link still pending. No DKT40 Done, cleanup or second export.`,
    park_reason: 'SAME DKT40 self-parked Progress/partial claim retained, ready=false/named DKT3 wake23:30. Fifth H/I Phase A/B actual PASS produced one retained I scratch archive, not installed acceptance. A/C/B/D/F/H/I assets retained; E/G absent. Await separately reviewed installed one-shot readback and exact checklist/Done verdict or blocker; no new claim/resume, old-worker direction, cleanup, retry, second export or Epic Done.'
  });
  const after = await readRun();
  if (after?.run_id !== runId || after.run_state !== 'parked' || after.lead_parked?.resume_ready !== false || JSON.stringify(after.lead_parked.waiting_on) !== priorWait) throw new Error('DKT40 post-record same-park drift');
  console.log(JSON.stringify({ at: new Date().toISOString(), document_version_id: document.document_version_id, sha256: document.sha256, bytes: Buffer.byteLength(content_text, 'utf8'), run_id: after.run_id, state: after.run_state, ready: after.lead_parked.resume_ready, wake: after.lead_parked.waiting_on.wake.due_at }));
} finally {
  await client.close();
}
