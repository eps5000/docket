import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
const expected = {
  'DKT-1': { run: 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS', state: 'live' },
  'DKT-40': { run: 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0', state: 'parked', wake: '2026-11-28T21:00:00Z', until: '2026-11-28T21:00:00Z' },
  'DKT-10': { run: 'run_01M8FDM10JXDHBJMD0WXDWV5MW', state: 'parked', wake: '2026-11-28T21:00:00Z' },
  'DKT-35': { run: 'run_01M8FV1RJW32485TSJ7YTRQ4WE', state: 'parked', wake: '2026-11-28T21:00:00Z' },
};
try {
  const rows = {};
  for (const [id, spec] of Object.entries(expected)) {
    const item = (await call('get_item', { id, view: 'full' })).item;
    const run = item.runs?.find(x => x.run_id === spec.run);
    if (item.status !== 'progress' || item.lead?.run_id !== spec.run || !(id === 'DKT-1' ? ['live', 'reported'].includes(item.lead?.run_state) : item.lead?.run_state === spec.state) || !run) throw new Error(`${id} exact claim/status changed: ${JSON.stringify({ status: item.status, lead: item.lead, run: run?.run_state })}`);
    if (spec.state === 'live' && Date.parse(run.lease_expires_at) <= Date.parse('2026-11-28T21:00:00Z')) throw new Error('DKT-1 lease not beyond21:00');
    if (spec.state === 'parked' && (run.parked?.resume_ready !== false || run.parked?.waiting_on?.wake?.due_at !== spec.wake || (spec.until && run.parked?.waiting_on?.until !== spec.until))) throw new Error(`${id} park/wake drift`);
    rows[id] = { status: item.status, run_id: run.run_id, run_state: run.run_state, lease_expires_at: run.lease_expires_at, resume_ready: run.parked?.resume_ready ?? null, until: run.parked?.waiting_on?.until ?? null, wake_due_at: run.parked?.waiting_on?.wake?.due_at ?? null, coordinator_park: run.coordinator_park ?? null };
  }
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), candidate: ['2026-11-28T20:25:00Z', '2026-11-28T20:45:00Z'], E: 'actual START+30m, strictly before21:00Z', rows }));
} finally {
  await client.close();
}
