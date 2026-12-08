import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const runId = 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS';
const oldDispatch = 'ctx_78fb0c5c743e';
async function read() {
  const response = await fetch(`${base}/api/items/DKT-1`);
  if (!response.ok) throw new Error(`DKT-1 HTTP ${response.status}`);
  const item = (await response.json()).item;
  return { item, run: item.runs?.find(value => value.run_id === runId) };
}
const before = await read();
if (before.item.status !== 'progress' || before.item.lead?.run_id !== runId || before.run?.run_state !== 'parked' || before.run.parked?.resume_ready !== false || before.run.parked?.waiting_on?.wake?.due_at !== '2026-11-29T00:15:00Z' || before.run.orchestrator?.dispatch_id !== oldDispatch) {
  throw new Error('DKT-1 same parked claim changed');
}
const c = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
try {
  const response = await c.callTool({ name: 'update_run_status', arguments: { id: 'DKT-1', coordinator: 'orca', dispatch_observation: { claimed_run: runId, dispatch_id: oldDispatch, state: 'exited' } } });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`update_run_status: ${JSON.stringify(result)}`);
  const after = await read();
  if (after.item.status !== 'progress' || after.run?.run_state !== 'parked' || after.run.parked?.resume_ready !== false || after.run.orchestrator?.dispatch_id !== oldDispatch || after.run.parked?.waiting_on?.wake?.due_at !== '2026-11-29T00:15:00Z') {
    throw new Error(`DKT-1 readback mismatch: ${JSON.stringify(after.run)}`);
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), result, run_id: after.run.run_id, state: after.run.run_state, ready: after.run.parked.resume_ready, wake: after.run.parked.waiting_on.wake, orchestrator: after.run.orchestrator, dispatch_observation: after.run.dispatch_observation ?? null }));
} finally { await c.close(); }
