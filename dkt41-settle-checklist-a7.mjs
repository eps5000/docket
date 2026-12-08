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
const id = 'DKT-41';
const run = 'run_01M8HJMPERDE1FJ4MVYFB9TCW6';
try {
  const before = (await call('get_item', { id, view: 'full' })).item;
  if (before.status !== 'progress' || before.lead?.run_id !== run || before.lead?.run_state !== 'parked') throw new Error('DKT-41 exact parked claim or status changed');
  const work = before.checklist.work;
  const steps = [
    ['P3C', 'done', 'PR #249 installed a7 work-card activity projection and independent installed readback; DKT-1 current state is time-varying and now Live/Reviewing work after 18:28Z heartbeat.'],
    ['P3D', 'done', 'PR #249 plus #258/#260 delivered exact safe CI links and aged snapshot retention; installed #260 Work/Epic/item keyboard and Unknown fallback independently PASS.'],
    ['P3E', 'skipped', 'Conditional migration not needed: existing workflow snapshot persistence and PR #260 bounded retention supply observed IDs; no schema or DKT-36 shared-path change.'],
    ['P3F', 'done', 'Focused synthetic tests, independent source/privacy/accessibility reviews, PR #249/#258/#260 CI, queue and resulting-main delivery passed; exact #260 head 5275020/main a7.'],
    ['P3G', 'done', 'Typed installed producer readback dv_01M8HP03N6X4J6RW4HZKDX78DD SHA6D396A11 and plan v2 SHA87DEB8A8 independently PASS installed; DKT-38 Done and DKT-1 same run verified.'],
  ];
  for (const [suffix, state, note] of steps) {
    const step = work.find(x => x.id.endsWith(suffix));
    if (!step) throw new Error(`Missing step ${suffix}`);
    await call('update_step', { id, step_id: step.id, state, note });
  }
  const checks = [
    ['YQ5', 'Installed a7 Work/Epic/item uses the shared activity projection; DKT-1 same run was Live/Reviewing work at18:28Z after heartbeat, parked DKT-41 Waiting. Independent installed review PASS on SHA6D396A11; source tests cover stale and explicit waits.'],
    ['YQ6', 'Installed selected #260 exact PR-head46148058743/head5275020 and main46149580492/a7 attempt1 passed links remained visible >15m old after two natural Sync cycles; Combined Unknown, PR checks separate. Keyboard Enter/focus and safe external targets independently PASS.'],
    ['YQ7', 'PR #249 focused synthetic active/stale/parked, pending/failed/main-awaiting, unsafe-link tests passed; installed a7 Work/Epic/item had clear primary item link, no nested anchors, visible focus and Enter exact external target; independent installed PASS.'],
    ['YQ8', 'Independent exact-head #249 source/privacy/accessibility PASS, merged6a6086e; #258 collector source PASS; #260 head5275020 source/privacy/behavior/accessibility PASS, PR CI46148058743, combined Full46148813233, resulting-main CI46149580492 and image46149580560 passed; a7 installed reviewed separately.'],
    ['YQ9', 'Independent installed PASS on producer readback dv_01M8HP03N6X4J6RW4HZKDX78DD SHA6D396A11 and plan v2 SHA87DEB8A8. Auth API verified DKT-1 same active run after18:28Z heartbeat, DKT-38 Done with finished run; Epic activity labels vary with fresh evidence.'],
  ];
  for (const [suffix, evidence] of checks) {
    const check = before.checklist.checks.find(x => x.id.endsWith(suffix));
    if (!check) throw new Error(`Missing check ${suffix}`);
    await call('update_check', { id, check_id: check.id, state: 'pass', evidence, provenance: 'observed' });
  }
  await call('add_note', { id, text: 'DKT-41 checklist settled after independent installed PASS on exact producer readback SHA6D396A11/plan v2 SHA87DEB8A8. At18:28:30Z /api/work showed DKT-1 same-run Lead Live/Reviewing work and DKT-41 parked Waiting; independent reviewer at18:19Z saw DKT-1 Last reported/Recent activity reported. This is a fresh-evidence projection, not a fixed Live assertion. DKT-38 Done/finished run verified. /api/sync/orca-audit at18:28:15Z had 137 configured targets, stale=false/error-null; P/E split is time-varying. DKT-40 export remains NO-START, Epic DKT-1 remains Progress.' });
  const after = (await call('get_item', { id, view: 'full' })).item;
  console.log(JSON.stringify({ id, status: after.status, lead: after.lead, work: after.checklist.work.map(x => [x.id, x.state]), checks: after.checklist.checks.map(x => [x.id, x.state]), human_review: after.human_review?.length ?? 0, version: after.version }));
} finally {
  await client.close();
}
