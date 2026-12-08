import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
const name = 'dkt40-installed-acceptance-v1.md';
const content_text = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
const localSha = createHash('sha256').update(content_text).digest('hex');
async function readRun() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows.find(row => row.run_id === runId);
}
const before = await readRun();
if (before?.item_id !== 'DKT-40' || before.run_state !== 'parked' || before.lead_parked?.resume_ready !== false || before.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('DKT40 exact same self-park changed');
const priorWait = JSON.stringify(before.lead_parked.waiting_on);
const cardBefore = (await (await fetch('http://127.0.0.1:7420/api/items/DKT-40')).json()).item;
if (cardBefore.status !== 'progress' || cardBefore.lead?.run_id !== runId || cardBefore.checklist?.work?.find(x => x.id === 'wst_01M8G9KBF3Q9CQ6YYCBEJTHW7K')?.state !== 'current' || cardBefore.checklist?.checks?.find(x => x.id === 'chk_01M8G9KBFGWKK85KX223HKGP1Q')?.state !== 'todo') throw new Error('DKT40 final checklist changed before packet');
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
  if (document.sha256.toLowerCase() !== localSha) throw new Error('Docket/local acceptance packet SHA mismatch');
  await call('add_note', { id: 'DKT-40', text: `Producer installed acceptance packet v1 ${document.document_version_id} SHA ${document.sha256} (${Buffer.byteLength(content_text, 'utf8')}B) freezes final work wst_01M8G9KBF3Q9CQ6YYCBEJTHW7K CURRENT/check chk_01M8G9KBFGWKK85KX223HKGP1Q TODO, exact ACTUAL receipt dv_01M8J588VD7CEGVAQ33Q7TYE1H SHA7A3091C5 and distinct installed readback dv_01M8J5GVQP345B0A54VQ90CDJ7 SHA07EB61E9 independently INSTALLED PASS ctx_93a6fe04a6ee. It requires its OWN independent exact-byte producer review before DKT2 receipt note, checklist mutation or same-claim Done. DKT40 stays Progress/partial on SAME parked run ready=false/wake23:30; all A/C/B/D/F/H/I retained, E/G absent; no cleanup or second export.` });
  await call('update_run_status', { id: 'DKT-40', coordinator: 'orca',
    current_action: `SAME DKT40 Progress/partial self-park after fifth ACTUAL Phase A/B and separate INSTALLED readback PASS. Frozen ACTUAL receipt dv_01M8J588VD7CEGVAQ33Q7TYE1H SHA7A3091C5 and installed readback dv_01M8J5GVQP345B0A54VQ90CDJ7 SHA07EB61E9; one retained I archive6,153,987B SHA53029929, verified source-window metadata/zero-missing, a7/dev/helpers healthy. Producer installed acceptance packet ${document.document_version_id} SHA${document.sha256} FROZEN but independent exact-byte review PENDING. Final work wst_...W7K CURRENT, check chk_...GP1Q TODO and DKT2 receipt note pending; no DKT40 Done, cleanup or second export.`,
    park_reason: 'SAME DKT40 self-parked Progress/partial claim ready=false/wake23:30 retained. H/I ACTUAL and distinct INSTALLED PASS are evidence, not automatic checklist/Done. A/C/B/D/F/H/I assets retained, E/G absent. Await independent producer acceptance packet verdict, DKT2 receipt note, exact final step/check and same-claim Done gate or blocker; no new claim/resume, old-worker direction, cleanup, retry or second export.'
  });
  const after = await readRun();
  const cardAfter = (await (await fetch('http://127.0.0.1:7420/api/items/DKT-40')).json()).item;
  if (after?.run_id !== runId || after.run_state !== 'parked' || after.lead_parked?.resume_ready !== false || JSON.stringify(after.lead_parked.waiting_on) !== priorWait || cardAfter.status !== 'progress' || cardAfter.checklist.work.find(x => x.id === 'wst_01M8G9KBF3Q9CQ6YYCBEJTHW7K')?.state !== 'current' || cardAfter.checklist.checks.find(x => x.id === 'chk_01M8G9KBFGWKK85KX223HKGP1Q')?.state !== 'todo') throw new Error('DKT40 post-packet state drift');
  console.log(JSON.stringify({ at: new Date().toISOString(), path: new URL(`./${name}`, import.meta.url).pathname, bytes: Buffer.byteLength(content_text, 'utf8'), document_version_id: document.document_version_id, sha256: document.sha256, local_sha256: localSha, run_id: after.run_id, state: after.run_state, ready: after.lead_parked.resume_ready, wake: after.lead_parked.waiting_on.wake.due_at, final_step: 'current', final_check: 'todo' }));
} finally {
  await client.close();
}
