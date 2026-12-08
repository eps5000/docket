import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const id = 'DKT-35';
const run_id = 'run_01M8FV1RJW32485TSJ7YTRQ4WE';
const wake = {
  actor: 'DKT-1 producer/coordinator',
  event: 'Approved dedicated task-only API broker identity, account/billing-bound lease source, and independently reviewed installed/Orca process containment handoff',
  due_at: '2026-11-28T03:00:00Z',
  source_item: 'DKT-35',
};
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['update_check', { id, run_id, check_id: 'chk_01M8FV1RJ3PXTWQA5ER04VQHPZ', state: 'pass', provenance: 'agent', evidence: 'PR #236 reviewed head da5fed8 exact-head CI 46092594992 SUCCESS (including hosted broker test 118/118 and four sealed e2e shards). One normal queue action produced #237 candidate 0fc8b97 with parents f27908d+da5fed8 and tree 3327ff8; combined CI 46093331929 SUCCESS including Full. PR #236 merged main de5d8e5 with identical parents/tree. Resulting-main CI 46094008752 and image 46094008686 SUCCESS at de5d8e5. Source-only proof; no real broker/client.' }],
    ['update_step', { id, run_id, step_id: 'wst_01M8FV1RHR6Y1J4NZHPN9YQJZ7', state: 'done', note: 'PR #236 merged main de5d8e5; exact-head, combined Full and resulting-main CI/image succeeded. Source only.' }],
    ['add_note', { id, run_id, text: 'DKT-35 fake-only broker source delivered through PR #236: reviewed da5fed8; exact-head CI 46092594992 SUCCESS; one normal queue action; #237 candidate 0fc8b97 parents f27908d+da5fed8 and tree 3327ff8; combined Full CI 46093331929 SUCCESS; merged main de5d8e5 same parents/tree; resulting-main CI 46094008752 and image 46094008686 SUCCESS. DKT-35 remains In Progress with real broker/runtime check TODO: owner chose dedicated API credentials but no approved broker identity, account/billing-bound real lease, installed Codex least-privilege shell canary, Claude managed no-shell policy, or actual Orca Dispatch startup binding exists. No credential/client/default/project config/Temp-copy/Docker/host action; DKT-34 real startup, DKT-10 four-client checks and DKT-2 Release remain held.' }],
    ['park_run', { run_id, reason: 'Fake-only DKT-35 source is delivered on main de5d8e5. The remaining real startup step waits for an actual approved dedicated broker identity/lease and independently reviewed Codex, Claude and Orca process containment; owner route choice alone is not runtime proof. No client or credential action.', waiting_on: { orchestrator: true, wake } }],
    ['update_run_status', { id: 'DKT-34', coordinator: 'orca', park_minutes: 90, park_reason: 'DKT-34 STOP-only source delivered; real startup waits on DKT-35 approved broker lease and independently reviewed four-surface containment. No real client action.', waiting_on: { orchestrator: true, wake } }],
    ['update_run_status', { id: 'DKT-10', coordinator: 'orca', park_minutes: 90, park_reason: 'DKT-10 remains blocked by DKT-34 and DKT-35 real startup. Fake-only broker source delivery is not four-client smoke or restoration proof; both independent checks remain TODO.', waiting_on: { orchestrator: true, wake } }],
    ['update_run_status', { id: 'DKT-1', coordinator: 'orca', park_minutes: 90, park_reason: 'DKT-35 fake-only source delivered; DKT-34 real startup, DKT-10 four-client checks and DKT-2 Release wait for an approved dedicated broker identity/lease and independently reviewed installed/Orca containment. No inference of owner acceptance.', waiting_on: { orchestrator: true, wake } }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const o = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, id: args.id ?? args.run_id, result: o }));
    if (r.isError || o.code) process.exit(2);
  }
} finally { await c.close(); }
