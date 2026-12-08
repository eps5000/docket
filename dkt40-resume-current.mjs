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
  const item = (await call('get_item', { id: 'DKT-40', view: 'summary' })).item;
  if (item.lead?.run_id !== 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ') throw new Error('DKT-40 claim changed');
  console.log(JSON.stringify({ before: { status: item.status, run_state: item.lead.run_state } }));
  const observation = await call('update_run_status', { id: 'DKT-40', coordinator: 'orca', dispatch_observation: { claimed_run: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', dispatch_id: 'ctx_4ff84af7c5b5', state: 'live' } });
  console.log(JSON.stringify({ observation }));
  const heartbeat = await call('heartbeat', { run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', note: 'DKT-44 Done v5 clears audit capacity; preparing fresh DKT-40 Phase A/B action-time packet and sole DKT-3 writer gates. No host action or quiet START.' });
  console.log(JSON.stringify({ heartbeat }));
  const note = await call('add_note', { id: 'DKT-40', text: 'DKT-44 Done v5 removed the prior audit_overflow blocker: independently reviewed installed c7adadb service and 16-file helper, two natural strict-freshness rotations at 10:34:27Z and 10:39:50Z each 132 eligible (P12/E120), more=false, zero stale warnings/overflow. The same DKT-40 claim resumed for an updated Phase A backup/restore and separate Phase B one-shot read-only export packet; DKT-3 remains the sole host writer. Fresh audit/Sync/Relay, source/image, complete writer/wake custody, protected recovery, capacity, actual quiet ACKs and explicit bounded START still require action-time review; no host work has begun.' });
  console.log(JSON.stringify({ note_event: note.event?.type, at: note.event?.at ?? note.event?.created_at }));
} finally { await c.close(); }
