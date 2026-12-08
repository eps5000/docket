import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
const name = 'dkt40-fifth-installed-one-shot-readback-20261128.md';
const expectedSha = '07EB61E97CEB57570BBDFB2F0AD191EA99E76F2869FA54C40F370CD2A832AA82';
const content_text = await readFile(`C:/Users/erics/AppData/Local/Temp/${name}`, 'utf8');
if (createHash('sha256').update(content_text).digest('hex').toUpperCase() !== expectedSha) throw new Error('Frozen installed readback SHA drift');
async function readRun() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows.find(row => row.run_id === runId);
}
const before = await readRun();
if (before?.item_id !== 'DKT-40' || before.run_state !== 'parked' || before.lead_parked?.resume_ready !== false || before.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('DKT40 exact self-park changed');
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
  if (document.sha256.toUpperCase() !== expectedSha) throw new Error('Docket/local installed readback SHA mismatch');
  await call('add_note', { id: 'DKT-40', text: `Distinct post-RELEASE installed one-shot readback ${document.document_version_id} SHA ${expectedSha} (5,199B, C:\\Users\\erics\\AppData\\Local\\Temp\\${name}) received independent INSTALLED PASS ctx_93a6fe04a6ee. In-memory stream rehashed retained I archive 6,153,987B SHA5302992933A85F06EDF3B4B293BE5787FE57AA0CFBC6593472BDF87D6D8C5; verifier 48 tables/27,157 rows/385 docs/zero missing, three byte-identical export-window source metadata captures, exact f778 RO mounts/privacy and healthy a7/dev/original Relay/Sync/audit137. Natural post-RELEASE event/document advances are expected and not compared to frozen export snapshot. DKT40 remains Progress/partial SAME parked run ready=false/wake23:30 until separate producer acceptance packet review, DKT2 receipt link and final work/check settlement; no Done, cleanup or second export.` });
  await call('update_run_status', { id: 'DKT-40', coordinator: 'orca',
    current_action: `SAME DKT40 Progress/partial self-park after fifth quiet RELEASE22:37:59Z. Frozen ACTUAL receipt dv_01M8J588VD7CEGVAQ33Q7TYE1H SHA7A3091C5: H/I Phase A ACTUAL PASS ctx_211ce0c91272; one I scratch archive6,153,987B SHA53029929 Phase B ACTUAL PASS ctx_dcb53c83345e. Distinct frozen installed readback ${document.document_version_id} SHA${expectedSha} independently INSTALLED PASS ctx_93a6fe04a6ee; exact archive stream, aggregate/zero-missing, three equal export-window metadata captures, a7/dev/original helpers/audit healthy. DKT40 final checklist step/check, DKT2 receipt link and separate producer acceptance packet review remain pending; no Done, cleanup or second export.`,
    park_reason: 'SAME DKT40 self-parked Progress/partial claim retained ready=false/wake23:30. Independent ACTUAL Phase A/B and separate INSTALLED readback PASS are evidence for the final producer checklist decision, not automatic Done. A/C/B/D/F/H/I assets retained, E/G absent. Await reviewed producer acceptance packet, DKT2 receipt link, final work/check and same-claim Done gate or exact blocker; no new claim/resume, old-worker direction, cleanup, retry or second export.'
  });
  const after = await readRun();
  if (after?.run_id !== runId || after.run_state !== 'parked' || after.lead_parked?.resume_ready !== false || JSON.stringify(after.lead_parked.waiting_on) !== priorWait) throw new Error('DKT40 post-installed-readback same-park drift');
  console.log(JSON.stringify({ at: new Date().toISOString(), document_version_id: document.document_version_id, sha256: document.sha256, bytes: Buffer.byteLength(content_text, 'utf8'), run_id: after.run_id, state: after.run_state, ready: after.lead_parked.resume_ready, wake: after.lead_parked.waiting_on.wake.due_at }));
} finally {
  await client.close();
}
