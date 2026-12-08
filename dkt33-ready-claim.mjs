import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'get_item', arguments: { id: 'DKT-33', view: 'full' } });
  const i = (r.structuredContent ?? r).item;
  console.log('pre', JSON.stringify({ status: i?.status, version: i?.version, lead: i?.lead, blocked_by: i?.links?.blocked_by, owner_question: i?.open_question, recent: i?.recent_events?.slice(0, 3) }));
  if (i?.status !== 'planning' || i?.lead || i?.links?.blocked_by?.some((l) => !l.cleared)) process.exit(2);
  const ready = await c.callTool({ name: 'set_status', arguments: { id: 'DKT-33', status: 'ready', expected_version: i.version } });
  const out = ready.structuredContent ?? ready;
  console.log('ready', JSON.stringify(out));
  if (ready.isError || out.code) process.exit(3);
  const claim = await c.callTool({ name: 'claim_lead', arguments: {
    id: 'DKT-33', agent_label: 'dkt-1-producer', producer: 'dkt-1-producer',
    workspace: { host: 'this machine', repo: 'eps5000/docket', path: 'C:/Users/erics/orca/workspaces/task-lite/dkt-1-producer', branch: 'eps5000/dkt-1-producer' },
    orchestrator: { name: 'orca', dispatch_id: 'ctx_e0ae07e1002d', task_id: 'task_7c540c8cc6bf' },
    brief: 'Bounded DKT-33 Exploration under DKT-1 producer. Owner chose dedicated task-only API credentials in Docket question q_01M8FPGGKTMETE4RHPXBRKZMZP. Review typed broker route dv_01M8FQ33Y3YP36NVZ51RWHEYPH, identify exact missing broker identity and Orca startup capability, and record a reviewable technical result. No credential values, current auth copies, real client invocation, default/project config mutation, Temp cleanup, Docker/host action, DKT-10 checks or DKT-2 Release. DKT-34 directly blocks DKT-10 until real startup Done.',
  } });
  console.log('claim', JSON.stringify(claim.structuredContent ?? claim));
} finally { await c.close(); }
