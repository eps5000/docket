import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const runId = 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
const stepId = 'wst_01M8G9KBF3Q9CQ6YYCBEJTHW7K';
const checkId = 'chk_01M8G9KBFGWKK85KX223HKGP1Q';
const expectedDocs = {
  'dkt40-fifth-actual-export-receipt-20261128.md': ['dv_01M8J588VD7CEGVAQ33Q7TYE1H', '7a3091c58a5f98d3f0b7cf014c4ec4f3126190148746368cafb49e6879a4dc75'],
  'dkt40-fifth-installed-one-shot-readback-20261128.md': ['dv_01M8J5GVQP345B0A54VQ90CDJ7', '07eb61e97ceb57570bbdfb2f0ad191ea99e76f2869fa54c40f370cd2a832aa82'],
  'dkt40-installed-acceptance-v1.md': ['dv_01M8J5MZ9D5S44W8R50S0YT14H', '2916d47f8febff1a91035c108dbb9367df67292a454859b1205800b64e9c4581'],
};
async function ownerRead(id) {
  const response = await fetch(`http://127.0.0.1:7420/api/items/${id}`);
  if (!response.ok) throw new Error(`${id} owner-read HTTP ${response.status}`);
  return (await response.json()).item;
}
async function readRun() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  return (await response.json()).rows.find(row => row.run_id === runId);
}
function assertOpenState(item, run) {
  if (item.status !== 'progress' || item.lead?.run_id !== runId || item.lead?.run_state !== 'parked') throw new Error('DKT40 exact same parked claim/status changed');
  if (run?.run_id !== runId || run.run_state !== 'parked' || run.lead_parked?.resume_ready !== false || run.lead_parked?.waiting_on?.wake?.due_at !== '2026-11-28T23:30:00Z') throw new Error('DKT40 exact same parked run/wake changed');
  if (Object.values(item.human_review).some(value => value !== 0) || item.open_question || item.packets?.length || item.unread_owner_notes?.length) throw new Error('DKT40 owner gate or packet changed');
  if (!item.links.relates.some(link => link.id === 'DKT-2' && link.link_id === 'lnk_01M8G9JPNGVE1AJDFF2QR3AJ3F')) throw new Error('DKT2 relation changed');
  for (const [name, [version, sha]] of Object.entries(expectedDocs)) {
    const actual = item.documents.find(doc => doc.name === name)?.latest;
    if (actual?.document_version_id !== version || actual.sha256 !== sha) throw new Error(`DKT40 evidence document changed: ${name}`);
  }
}
const before = await ownerRead('DKT-40');
const beforeRun = await readRun();
const dkt2Before = await ownerRead('DKT-2');
assertOpenState(before, beforeRun);
if (dkt2Before.status !== 'ready' || before.checklist.work.length !== 5 || before.checklist.checks.length !== 5 || before.checklist.work.filter(step => step.state === 'done').length !== 4 || before.checklist.checks.filter(check => check.state === 'pass').length !== 4 || before.checklist.work.find(step => step.id === stepId)?.state !== 'current' || before.checklist.checks.find(check => check.id === checkId)?.state !== 'todo') throw new Error('DKT40/DKT2 final gate drift');

const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  await call('add_note', { id: 'DKT-2', idempotency_key: 'dkt40-fifth-installed-acceptance-dkt2-note-v1', text: 'DKT-40 one-shot installed export receipt for this separate release check: frozen ACTUAL DKT-40 document dv_01M8J588VD7CEGVAQ33Q7TYE1H SHA7A3091C58A5F98D3F0B7CF014C4EC4F3126190148746368CAFB49E6879A4DC75 and distinct installed readback dv_01M8J5GVQP345B0A54VQ90CDJ7 SHA07EB61E97CEB57570BBDFB2F0AD191EA99E76F2869FA54C40F370CD2A832AA82, independently INSTALLED PASS ctx_93a6fe04a6ee. One 6,153,987B archive SHA5302992933A85F06EDF3B4B293BE5787FE57AA0CFBC6593472BDF87D6D8C5 remains in I scratch; export-window metadata unchanged, zero missing, a7/dev/helpers healthy. DKT-40 final checklist/Done gate follows separately; DKT-2 remains Ready, with its own owner release gates. No cleanup, second export or forced Sync.' });
  console.log(JSON.stringify({ stage: 'dkt2_note_added', at: new Date().toISOString() }));
  const dkt2AfterNote = await ownerRead('DKT-2');
  if (dkt2AfterNote.status !== 'ready') throw new Error('DKT2 status changed after receipt note');
  await call('update_step', { id: 'DKT-40', step_id: stepId, state: 'done', idempotency_key: 'dkt40-fifth-installed-acceptance-step-v1', note: 'Fifth reviewed one-shot installed export succeeded after exact source/host gates; ACTUAL receipt dv_01M8J588VD7CEGVAQ33Q7TYE1H SHA7A3091C5 and distinct installed readback dv_01M8J5GVQP345B0A54VQ90CDJ7 SHA07EB61E9 independently INSTALLED PASS ctx_93a6fe04a6ee. Three export-window metadata captures byte-equal; one retained I archive exact SHA53029929, zero missing, a7/dev/helpers healthy. DKT2 receipt note linked through existing relation; no DKT2 release or cleanup.' });
  console.log(JSON.stringify({ stage: 'final_work_step_done', at: new Date().toISOString() }));
  await call('update_check', { id: 'DKT-40', check_id: checkId, state: 'pass', provenance: 'observed', idempotency_key: 'dkt40-fifth-installed-acceptance-check-v1', evidence: 'Independent installed PASS ctx_93a6fe04a6ee on readback dv_01M8J5GVQP345B0A54VQ90CDJ7 SHA07EB61E9: one retained I archive 6,153,987B SHA53029929; verifier 517 items/19340 events/385 docs/zero missing, exact hashes; three byte-equal DB/WAL/SHM+SecretStore metadata captures across export; a7 7420/dev7421 and original Relay/Sync healthy. Frozen ACTUAL receipt dv_01M8J588VD7CEGVAQ33Q7TYE1H; natural post-RELEASE events/docs excluded from snapshot equality.' });
  console.log(JSON.stringify({ stage: 'final_check_pass', at: new Date().toISOString() }));
  const ready = await ownerRead('DKT-40');
  const readyRun = await readRun();
  assertOpenState(ready, readyRun);
  if (ready.checklist.work.some(step => step.state !== 'done') || ready.checklist.checks.some(check => check.state !== 'pass')) throw new Error('DKT40 checklist still open before Done');
  const result = await call('set_status', { id: 'DKT-40', status: 'done', expected_version: ready.version, run_id: runId, idempotency_key: 'dkt40-fifth-installed-acceptance-done-v1', reason: 'All five work steps Done and five checks Pass after distinct independent INSTALLED one-shot readback PASS ctx_93a6fe04a6ee; exact ACTUAL and readback receipts linked to DKT-2. No cleanup or release inference.' });
  console.log(JSON.stringify({ stage: 'dkt40_done_gate_accepted', at: new Date().toISOString(), result }));
  const [final40, final2, epic] = await Promise.all([ownerRead('DKT-40'), ownerRead('DKT-2'), fetch('http://127.0.0.1:7420/api/work').then(response => response.json())]);
  const finalRun = final40.runs?.find(run => run.run_id === runId);
  if (final40.status !== 'done' || final40.checklist.work.some(step => step.state !== 'done') || final40.checklist.checks.some(check => check.state !== 'pass') || !finalRun || final2.status !== 'ready' || epic.epics.find(item => item.id === 'DKT-1')?.status !== 'progress') throw new Error('Post-Done DKT40/DKT2/Epic state mismatch');
  console.log(JSON.stringify({ stage: 'verified', at: new Date().toISOString(), dkt40: { status: final40.status, version: final40.version, closed_by: final40.closed_by, run_id: finalRun.run_id, run_state: finalRun.run_state, work: final40.checklist.work.map(step => [step.id, step.state]), checks: final40.checklist.checks.map(check => [check.id, check.state]) }, dkt2: { status: final2.status, version: final2.version }, dkt1_epic_status: epic.epics.find(item => item.id === 'DKT-1')?.status }));
} finally {
  await client.close();
}
