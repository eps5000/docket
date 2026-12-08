import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['add_note', { id: 'DKT-34', run_id: 'run_01M8FJMBM6EDDZGVYCXXE2XBFW', text: 'Coordinator 00:45Z reported DKT-32 two-rotation verifier pins origin/main 94d1e5f. PR #233 had already been queued once at 00:43Z; I immediately posted the supported @Mergifyio dequeue and independently read the bot payload state=dequeued, reason=PR_MANUALLY_DEQUEUED, left_at=00:46:20Z. PR #233 remains OPEN/unmerged at a115fd7; draft #234 had exact parents 94d1e5f + a115fd7 and matching tree but combined Full was still pending when stopped. No requeue/merge until DKT-32 verifier closure or deliberately re-reviewed pin. Real credential/client/host actions remain STOP.' }],
    ['park_run', { run_id: 'run_01M8FJMBM6EDDZGVYCXXE2XBFW', reason: 'PR #233 source queue stopped to preserve DKT-32 verifier pinned main 94d1e5f through two complete fresh rotations. The independently reviewed source head and exact-head ordinary CI remain available, but source merge waits for DKT-32 observation closure/fresh gate. Real startup remains held on DKT-35 broker and process proof.', waiting_on: { items: ['DKT-32'], orchestrator: true, wake: { actor: 'DKT-1 producer/coordinator', event: 'DKT-32 two-rotation verifier closure and fresh PR #233 source gate', due_at: '2026-11-28T01:20:00Z', source_item: 'DKT-32' } } }],
    ['update_run_status', { id: 'DKT-1', coordinator: 'orca', park_reason: 'DKT-33 Exploration Done with linked DKT-35 Planning broker implementation; DKT-34 source PR #233 held for DKT-32 pinned-main verifier. DKT-10 four-client proof waits on DKT-35 broker/containment and DKT-34.', waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 producer/coordinator', event: 'DKT-32 verifier release or independently reviewed DKT-35 broker capability receipt', due_at: '2026-11-28T01:20:00Z' } } }],
    ['update_run_status', { id: 'DKT-10', coordinator: 'orca', park_reason: 'DKT-33 Exploration Done but DKT-10 remains directly blocked by DKT-34 real startup and DKT-35 task-only broker implementation. No real four-client proof or independent checks are complete.', waiting_on: { orchestrator: true, wake: { actor: 'DKT-1 producer/coordinator', event: 'DKT-35 approved broker lease and independently reviewed four-surface startup receipt', due_at: '2026-11-28T01:20:00Z', source_item: 'DKT-35' } } }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, id: args.id ?? args.run_id, out }));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
