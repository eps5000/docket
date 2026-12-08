import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const wakeAt = '2026-11-29T05:15:00Z';
const expected = {
  'DKT-1': { run: 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS', due: '2026-11-29T00:15:00Z' },
  'DKT-35': { run: 'run_01M8FV1RJW32485TSJ7YTRQ4WE', due: '2026-11-29T02:00:00Z' },
};
async function read(id) {
  const response = await fetch(`${base}/api/items/${id}`);
  if (!response.ok) throw new Error(`${id} HTTP ${response.status}`);
  const item = (await response.json()).item;
  return { item, run: item.runs?.find(value => value.run_id === expected[id].run) };
}
const before = Object.fromEntries(await Promise.all(Object.keys(expected).map(async id => [id, await read(id)])));
for (const [id, value] of Object.entries(before)) {
  const e = expected[id];
  if (value.item.status !== 'progress' || value.item.lead?.run_id !== e.run || value.run?.run_state !== 'parked' || value.run.parked?.resume_ready !== false || value.run.parked?.waiting_on?.wake?.due_at !== e.due) {
    throw new Error(`${id} exact parked claim or due wake changed`);
  }
}
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
async function call(args) {
  const response = await c.callTool({ name: 'update_run_status', arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`update_run_status ${args.id}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const dkt35 = await call({
    id: 'DKT-35', coordinator: 'orca',
    park_reason: 'PR #263 source-only broker integration merged with reviewed CI/image, but owner approved no real provider or billing context. Original run remains Progress/parked with partial exit; real broker lease, installed client/Orca binding and DKT-10 acceptance are STOP pending owner decision and independent runtime review.',
    waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 coordinator', event: 'Review owner-approved broker/provider/billing and task-only lease or renew DKT-35 real-runtime STOP', due_at: wakeAt } },
  });
  const dkt1 = await call({
    id: 'DKT-1', coordinator: 'orca',
    park_reason: 'DKT-1 remains Progress at 7/11 children Done. DKT-2 Ready release checklist/owner journey and DKT-10 real four-client proof remain open; DKT-34 source-only is Ready, DKT-35 source-only is Progress/partly parked, and no broker/provider/billing approval exists. No real client or Epic Done.',
    waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 coordinator', event: 'Review DKT-2 Release packet and DKT-10/34/35 real-client blockers; renew hold or assign exact authorized next step', due_at: wakeAt, source_item: 'DKT-2' } },
  });
  const after = Object.fromEntries(await Promise.all(Object.keys(expected).map(async id => [id, await read(id)])));
  for (const [id, value] of Object.entries(after)) {
    if (value.item.status !== 'progress' || value.run?.run_state !== 'parked' || value.run.parked?.resume_ready !== false || value.run.parked?.waiting_on?.wake?.due_at !== wakeAt || value.item.lead?.run_id !== expected[id].run) {
      throw new Error(`${id} rehold readback mismatch: ${JSON.stringify(value.run)}`);
    }
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), dkt35, dkt1, readback: Object.fromEntries(Object.entries(after).map(([id, value]) => [id, { status: value.item.status, run_id: value.run.run_id, run_state: value.run.run_state, ready: value.run.parked.resume_ready, wake: value.run.parked.waiting_on.wake, orchestrator: value.run.orchestrator }])) }));
} finally { await c.close(); }
