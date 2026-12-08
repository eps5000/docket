import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const wakeAt = '2026-11-29T15:00:00Z';
const expected = {
  'DKT-1': { run: 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS', oldWake: '2026-11-29T05:15:00Z' },
  'DKT-35': { run: 'run_01M8FV1RJW32485TSJ7YTRQ4WE', oldWake: '2026-11-29T05:15:00Z' },
};
async function read(id) {
  const response = await fetch(`${base}/api/items/${id}`);
  if (!response.ok) throw new Error(`${id} HTTP ${response.status}`);
  const item = (await response.json()).item;
  return { item, run: item.runs?.find(x => x.run_id === expected[id].run) };
}
const before = Object.fromEntries(await Promise.all(Object.keys(expected).map(async id => [id, await read(id)])));
for (const [id, value] of Object.entries(before)) {
  const e = expected[id];
  if (value.item.status !== 'progress' || value.item.lead?.run_id !== e.run || value.run?.client !== 'codex' || value.run.label !== 'dkt-1-producer' || value.run.run_state !== 'parked' || value.run.parked?.resume_ready !== false || value.run.parked?.waiting_on?.wake?.due_at !== e.oldWake) {
    throw new Error(`${id} exact original parked claim changed; no coordinator update`);
  }
}
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
async function update(args) {
  const response = await c.callTool({ name: 'update_run_status', arguments: args });
  const out = response.structuredContent ?? response;
  if (response.isError || out.code) throw new Error(`${args.id}: ${JSON.stringify(out)}`);
  return out;
}
try {
  const dkt35 = await update({
    id: 'DKT-35', coordinator: 'orca',
    park_reason: 'Original DKT-35 partial claim remains Progress/parked after PR #263 source-only delivery. Owner has approved no task-only broker/provider or billing account; no real lease, installed Codex/Claude/Orca containment or DKT-10 client proof exists. Real runtime STOP. Settled ctx_f58943dd8c95 is not a live worker; retain its protected Orca resources for separate custody review.',
    waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 coordinator', event: 'At DKT-3 review, recheck owner-approved broker/provider/billing and real lease; if absent renew DKT-35 STOP', due_at: wakeAt } },
  });
  const dkt1 = await update({
    id: 'DKT-1', coordinator: 'orca',
    park_reason: 'Original DKT-1 lead remains Progress/parked at 7/11 children Done. DKT-2 Ready claim was rejected by open DKT-10/34/35 blockers; its reviewed Release packet is PREP only. Owner has approved no real broker/provider/billing, so DKT-34/35 startup and DKT-10 four-client work remain STOP. Prior ctx_78fb0c5c743e exited/released; no Epic Done.',
    waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 coordinator', event: 'At DKT-3 review, recheck broker/billing decision, DKT-10/34/35 STOP and DKT-2 Release gate; renew hold or assign safe work', due_at: wakeAt, source_item: 'DKT-2' } },
  });
  const after = Object.fromEntries(await Promise.all(Object.keys(expected).map(async id => [id, await read(id)])));
  for (const [id, value] of Object.entries(after)) {
    if (value.item.status !== 'progress' || value.item.lead?.run_id !== expected[id].run || value.run?.run_state !== 'parked' || value.run.parked?.resume_ready !== false || value.run.parked?.waiting_on?.wake?.due_at !== wakeAt) {
      throw new Error(`${id} readback mismatch: ${JSON.stringify(value.run)}`);
    }
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), dkt35, dkt1,
    readback: Object.fromEntries(Object.entries(after).map(([id, value]) => [id, { status: value.item.status, run_id: value.run.run_id, run_state: value.run.run_state,
      ready: value.run.parked.resume_ready, wake: value.run.parked.waiting_on.wake, orchestrator: value.run.orchestrator, reason: value.run.parked.reason }])) }));
} finally { await c.close(); }
