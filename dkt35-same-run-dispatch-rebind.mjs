import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const dkt35Run = 'run_01M8FV1RJW32485TSJ7YTRQ4WE';
const dkt1Run = 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS';
const newDispatch = 'ctx_f58943dd8c95';
const oldDispatch = 'ctx_e0ae07e1002d';
const dkt1OldDispatch = 'ctx_78fb0c5c743e';
const wakeAt = '2026-11-29T00:15:00Z';
const c = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
async function call(name, args) {
  const response = await c.callTool({ name, arguments: args });
  const out = response.structuredContent ?? response;
  if (response.isError || out.code) throw new Error(`${name}: ${JSON.stringify(out)}`);
  return out;
}
async function item(id) {
  const response = await fetch(`${base}/api/items/${id}`);
  if (!response.ok) throw new Error(`${id} HTTP ${response.status}`);
  return (await response.json()).item;
}
try {
  const [before35, before1] = await Promise.all([item('DKT-35'), item('DKT-1')]);
  const lead35 = before35.runs?.find(run => run.run_id === dkt35Run);
  const lead1 = before1.runs?.find(run => run.run_id === dkt1Run);
  if (before35.status !== 'progress' || before35.lead?.run_id !== dkt35Run || lead35?.run_state !== 'parked' || lead35.parked?.resume_ready !== false || lead35.orchestrator?.dispatch_id !== oldDispatch) {
    throw new Error('DKT-35 exact parked claim or prior dispatch changed');
  }
  if (before1.status !== 'progress' || before1.lead?.run_id !== dkt1Run || lead1?.run_state !== 'parked' || lead1.parked?.resume_ready !== false || lead1.orchestrator?.dispatch_id !== dkt1OldDispatch) {
    throw new Error('DKT-1 exact parked claim or prior dispatch changed');
  }
  const handoff = await call('update_run_status', {
    id: 'DKT-35', coordinator: 'orca',
    dispatch_observation: { claimed_run: dkt35Run, dispatch_id: newDispatch, state: 'live' },
  });
  const hold35 = await call('update_run_status', {
    id: 'DKT-35', coordinator: 'orca',
    current_action: 'Same parked DKT-35 run is rebound to verified live Orca Codex Dispatch ctx_f58943dd8c95 in dkt-35-broker-runtime for source-only broker integration. The old ctx_e0ae07e1002d is settled and has no approved work authority. The new implementer must report its exact workspace and decide when to signal this same run; no replacement claim, real credential, client pilot or Done is authorized.',
    park_reason: 'Source-only DKT-35 broker integration is active with a new verified implementer, but the real account/billing-bound broker lease, containment and four-client proof remain absent. Same run stays parked until its new custodian signals work or a bounded source checkpoint arrives.',
    waiting_on: { orchestrator: true, wake: { actor: 'DKT-35 implementer/coordinator', event: 'Source-only broker integration receipt or bounded blocker; real broker/client gates stay held', due_at: wakeAt } },
  });
  const hold1 = await call('update_run_status', {
    id: 'DKT-1', coordinator: 'orca',
    current_action: 'SAME DKT-1 lead remains parked after due23:30 coordinator wake. DKT-40 is Done v6; DKT-2 remains Ready, and DKT-10/35 real broker/client evidence remains held. DKT-35 source-only work is now under verified new worker ctx_f58943dd8c95 on its SAME parked run; DKT-34 is separately dispatched. Review their receipts and DKT-2 release gate at00:15; no old Dispatch resume, real-client action, cleanup or Epic Done.',
    park_reason: 'DKT-1 remains Progress pending DKT-2 release and DKT-10/35 approved broker, containment and real-client proof. DKT-34/35 source-only implementers are active; their work does not establish owner acceptance or real-client readiness.',
    waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 coordinator', event: 'Review DKT-34/35 source-only receipts and DKT-2 release gates; renew hold if real-client proof remains absent', due_at: wakeAt, source_item: 'DKT-2' } },
  });
  const [after35, after1] = await Promise.all([item('DKT-35'), item('DKT-1')]);
  const now35 = after35.runs?.find(run => run.run_id === dkt35Run);
  const now1 = after1.runs?.find(run => run.run_id === dkt1Run);
  if (after35.status !== 'progress' || now35?.run_state !== 'parked' || now35.parked?.resume_ready !== false || now35.orchestrator?.dispatch_id !== newDispatch || now35.parked?.waiting_on?.wake?.due_at !== wakeAt) {
    throw new Error(`DKT-35 handoff readback mismatch: ${JSON.stringify(now35)}`);
  }
  if (after1.status !== 'progress' || now1?.run_state !== 'parked' || now1.parked?.resume_ready !== false || now1.orchestrator?.dispatch_id !== dkt1OldDispatch || now1.parked?.waiting_on?.wake?.due_at !== wakeAt) {
    throw new Error(`DKT-1 wait readback mismatch: ${JSON.stringify(now1)}`);
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), handoff, hold35, hold1,
    dkt35: { status: after35.status, run_id: now35.run_id, state: now35.run_state, ready: now35.parked.resume_ready, wake: now35.parked.waiting_on.wake, orchestrator: now35.orchestrator, workspace: now35.workspace },
    dkt1: { status: after1.status, run_id: now1.run_id, state: now1.run_state, ready: now1.parked.resume_ready, wake: now1.parked.waiting_on.wake, orchestrator: now1.orchestrator } }));
} finally { await c.close(); }
