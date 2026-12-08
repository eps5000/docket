import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const expected = {
  'DKT-1': 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS',
  'DKT-40': 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0',
  'DKT-10': 'run_01M8FDM10JXDHBJMD0WXDWV5MW',
  'DKT-35': 'run_01M8FV1RJW32485TSJ7YTRQ4WE',
  'DKT-3': 'run_01M8HKHGWXKYB753AFDEAV2A0N',
};
async function readRows() {
  const response = await fetch('http://127.0.0.1:7420/api/agents');
  if (!response.ok) throw new Error(`agents HTTP ${response.status}`);
  const all = (await response.json()).rows;
  return Object.fromEntries(Object.entries(expected).map(([id, runId]) => [id, all.find(row => row.run_id === runId)]));
}
function assertRows(rows) {
  for (const [id, runId] of Object.entries(expected)) if (rows[id]?.item_id !== id || rows[id].run_id !== runId) throw new Error(`${id} exact run changed`);
  for (const id of ['DKT-1', 'DKT-3']) if (!['live', 'reported'].includes(rows[id].run_state)) throw new Error(`${id} not active`);
  for (const id of ['DKT-40', 'DKT-10', 'DKT-35']) if (rows[id].run_state !== 'parked' || rows[id].lead_parked?.resume_ready !== false) throw new Error(`${id} not safely parked`);
  if (rows['DKT-40'].lead_parked.waiting_on.until !== '2026-11-28T23:30:00Z' || rows['DKT-40'].lead_parked.waiting_on.wake.due_at !== '2026-11-28T23:30:00Z') throw new Error('DKT40 23:30 hold changed');
  for (const id of ['DKT-10', 'DKT-35']) if (rows[id].lead_parked.waiting_on.wake.due_at !== '2026-11-28T21:00:00Z') throw new Error(`${id} named wake changed`);
}
const before = await readRows();
assertRows(before);
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const response = await client.callTool({ name: 'heartbeat', arguments: { run_id: expected['DKT-1'], note: 'SAME DKT1 lead Dispatch ctx_9fe9567b60a0 near-boundary producer custody for PREP candidate DKT40 fifth quiet22:20-22:45Z/E=actual START+35m nominal22:55. DKT40 SAME run remains Progress/self-parked ready=false/named DKT3 wake23:30 after due22 rehold and truthful status cursor19294. DKT3 executable v16 SHA82F56E34 and DKT1 typed v19 dv_01M8J39WA4XTTRXY0CW1GVXA85 SHA9C312F59 independently PREP PASS; fourth F recovery actual PASS/Phase B SKIPPED, no export. DKT10/35 same parked runs ready=false with due21 named wakes and no approved broker. No inherited quiet START/host GO; future-START ACK requires fresh exact interval and full root all-scope gates. No forced Sync, cleanup, real-client proof, DKT40 or Epic Done.' } });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`heartbeat: ${JSON.stringify(result)}`);
  const after = await readRows();
  assertRows(after);
  const lease = result.lease_expires_at ?? after['DKT-1'].lease_expires_at;
  if (Date.parse(lease) <= Date.parse('2026-11-28T22:55:00Z')) throw new Error('DKT1 lease not beyond nominal E');
  console.log(JSON.stringify({ at: new Date().toISOString(), dkt1_lease: lease, rows: Object.fromEntries(Object.entries(after).map(([id, row]) => [id, { run_id: row.run_id, state: row.run_state, lease_expires_at: row.lease_expires_at, ready: row.lead_parked?.resume_ready ?? null, wake: row.lead_parked?.waiting_on?.wake?.due_at ?? null, until: row.lead_parked?.waiting_on?.until ?? null }])) }));
} finally {
  await client.close();
}
