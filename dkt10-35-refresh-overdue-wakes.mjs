import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const r = await c.callTool({ name, arguments: args });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(`${name}: ${JSON.stringify(o)}`);
  return o;
}
try {
  const wake = {
    actor: 'DKT-1 producer/coordinator',
    event: 'Checkpoint: approved broker identity/billing lease and independent installed/Orca containment receipt; absent receipt keeps real pilot held',
    due_at: '2026-11-28T13:00:00Z',
  };
  for (const [id, reason, source_item] of [
    ['DKT-35', 'External approved broker identity and real account/billing-bound lease source with independently reviewed client/Orca process containment remain absent; fake-only source does not unlock real clients.', undefined],
    ['DKT-10', 'Four real-client pilot remains blocked by DKT-35 external approved broker and containment receipt; no real client or credential action.', 'DKT-35'],
  ]) {
    const r = await call('update_run_status', { id, coordinator: 'orca', park_reason: reason,
      waiting_on: { orchestrator: true, wake: { ...wake, ...(source_item ? { source_item } : {}) } } });
    console.log(JSON.stringify({ id, run_state: r.item?.lead?.run_state ?? null, receipt_at: r.event?.at ?? r.event?.created_at ?? null }));
  }
} finally { await c.close(); }
