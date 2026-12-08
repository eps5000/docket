import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const wake = { actor: 'DKT-1 producer/coordinator', event: 'Approved task-only broker identity and reviewed launcher handoff receipt', due_at: '2026-11-28T01:00:00Z', source_item: 'DKT-33' };
  const calls = [
    ['update_step', { id: 'DKT-34', run_id: 'run_01M8FJMBM6EDDZGVYCXXE2XBFW', step_id: 'wst_01M8FK2NXYTFMHG9RNDEWVF0CZ', state: 'blocked', expected_details_version: 0, details: 'Docket owner chose dedicated task-only API credentials in DKT-33 question q_01M8FPGGKTMETE4RHPXBRKZMZP. The broker-route design is typed document dv_01M8FQ33Y3YP36NVZ51RWHEYPH. Missing: approved broker identity/API, issued OpenAI and Anthropic task-only leases, secure task profile location/ACL, proven custom Orca terminal inheritance, and independent official-client/privacy runtime review. Implement only within pinned DKT-34 paths after these gates; no current user credential, default/project config, real client or host action.', note: 'Owner chose the credential type, but no broker or task-only credential lease exists and four-surface startup isolation remains unproven.' }],
    ['update_run_status', { id: 'DKT-34', coordinator: 'orca', park_minutes: 60, park_reason: 'Owner selected dedicated task-only API credentials; broker identity/leases and independently reviewed four-surface launcher proof are still missing. Source remains delivered, real startup held.', waiting_on: { orchestrator: true, wake } }],
    ['update_run_status', { id: 'DKT-1', coordinator: 'orca', park_reason: 'DKT-33 owner selected dedicated credentials; DKT-34 real startup and DKT-10 four-client proof wait on a proven approved broker and isolated process route.', waiting_on: { orchestrator: true, wake } }],
    ['update_run_status', { id: 'DKT-10', coordinator: 'orca', park_reason: 'DKT-33 owner selected dedicated credentials; no approved broker identity/leases or independently reviewed four-surface startup exists. Pilot and checks stay held.', waiting_on: { orchestrator: true, wake } }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(name, args.id, JSON.stringify(out));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
