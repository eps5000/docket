import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const id = 'DKT-35';
const runId = 'run_01M8FV1RJW32485TSJ7YTRQ4WE';
const dispatchId = 'ctx_f58943dd8c95';
const wakeAt = '2026-11-29T02:00:00Z';
async function readItem(itemId) {
  const response = await fetch(`${base}/api/items/${itemId}`);
  if (!response.ok) throw new Error(`${itemId} HTTP ${response.status}`);
  return (await response.json()).item;
}
const before = await readItem(id);
const run = before.runs?.find(value => value.run_id === runId);
if (before.status !== 'progress' || before.lead?.run_id !== runId || !['live', 'reported'].includes(run?.run_state) || run.client !== 'codex' || run.label !== 'dkt-1-producer' || run.orchestrator?.dispatch_id !== dispatchId || new Date(run.lease_expires_at).getTime() <= Date.now()) {
  throw new Error('Exact DKT-35 owner/run/lease changed; no park');
}
const realStep = before.checklist?.work?.find(value => value.id === 'wst_01M8FV1RHR6Y1J4NZHPN9YQJZ8');
const realCheck = before.checklist?.checks?.find(value => value.id === 'chk_01M8FV1RJ3PXTWQA5ER04VQHQ0');
if (realStep?.state !== 'blocked' || realCheck?.state !== 'todo') throw new Error('Real runtime gates changed; no park');

// The original Docket claim's client is `codex`; the run's label is `dkt-1-producer`.
// An unrelated clientInfo.name is forbidden from owner-only park_run.
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
try {
  const response = await c.callTool({ name: 'park_run', arguments: {
    run_id: runId,
    reason: 'PR #263 source-only broker integration merged at main 3a44feb54694666711c0b66c16381b18bc67db11 with independent source/privacy review, PR CI, combined Full and resulting-main CI/image PASS. No owner-approved broker/provider/billing account, real task-only lease, installed client/Orca binding or DKT-10 acceptance exists; real runtime remains STOP.',
    waiting_on: { orchestrator: true, wake: {
      actor: 'DKT-1 coordinator',
      event: 'Review owner-approved broker/provider/billing and task-only lease or renew real-runtime STOP; DKT-10 remains separate',
      due_at: wakeAt,
    } },
    exit: { outcome: 'partial', left: [{
      text: 'Prove approved real broker identity/leases and installed/Orca startup before DKT-10 pilot',
      why: 'Source-only PR #263 is delivered, but no approved provider/billing context or real lease/client containment exists.',
      needs: 'Owner-approved task-only provider/billing and separate independently reviewed runtime, security and four-surface evidence.',
      item: 'DKT-35',
    }] },
  } });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`park_run: ${JSON.stringify(result)}`);
  const after = await readItem(id);
  const current = after.runs?.find(value => value.run_id === runId);
  if (after.status !== 'progress' || after.lead?.run_id !== runId || current?.run_state !== 'parked' || current.parked?.resume_ready !== false || current.parked?.waiting_on?.wake?.due_at !== wakeAt || current.orchestrator?.dispatch_id !== dispatchId) {
    throw new Error(`Park readback mismatch: ${JSON.stringify(current)}`);
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), result, item: { id: after.id, status: after.status, version: after.version },
    run: { run_id: current.run_id, client: current.client, label: current.label, state: current.run_state, ready: current.parked.resume_ready,
      wake: current.parked.waiting_on.wake, summary: current.summary, orchestrator: current.orchestrator },
    real_step: after.checklist?.work?.find(value => value.id === realStep.id)?.state,
    real_check: after.checklist?.checks?.find(value => value.id === realCheck.id)?.state }));
} finally { await c.close(); }
