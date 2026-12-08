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
  const wake = { actor: 'DKT-1 producer/coordinator',
    event: 'Review actual approved broker identity/account billing lease and independent installed/Orca containment receipt; if absent keep real-client pilot held',
    due_at: '2026-11-28T15:00:00Z' };
  for (const [id, reason, source_item] of [
    ['DKT-35', '13:00Z checkpoint found no approved broker identity, real account/billing-bound lease or independent client/Orca containment receipt; fake-only source does not unlock real clients.', undefined],
    ['DKT-10', '13:00Z checkpoint found DKT-35 approved broker/account and containment receipt absent; four real-client pilot remains held, with no credential or client action.', 'DKT-35'],
  ]) {
    const o = await call('update_run_status', { id, coordinator: 'orca', park_reason: reason,
      waiting_on: { orchestrator: true, wake: { ...wake, ...(source_item ? { source_item } : {}) } } });
    console.log(JSON.stringify({ id, state: o.item?.lead?.run_state ?? 'parked', at: o.event?.at ?? o.event?.created_at }));
  }
  for (const [id, run_id, note] of [
    ['DKT-1', 'run_01M8DNKW8E2W15YRMX2B77MCFZ', 'Same producer Live at13:00 checkpoint. DKT-41 15m CI TTL source correction on registered branch; DKT-40 v10 independently PREP PASS, separate executable host gates NO-START. DKT-10/35 real broker/client remain held to named15:00Z checkpoint.'],
    ['DKT-40', 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', 'Same claim Live; PREP v10 SHA4482E643 independently delta PASS, DKT-3 shaping exact executable Phase A/B route; no host START/pull/backup/export, all new action-time gates required.'],
    ['DKT-41', 'run_01M8GWX9TZV32ENWD3PD31XQEZ', 'Same claim Live; installed CI links fail 15m TTL despite retained exact snapshot. Registered server/test/card scope on eps5000/dkt-41-ci-freshness, bounded source correction and focused tests in progress; installed check HOLD.'],
  ]) {
    const o = await call('heartbeat', { run_id, note });
    console.log(JSON.stringify({ id, lease_expires_at: o.lease_expires_at }));
  }
} finally { await c.close(); }
