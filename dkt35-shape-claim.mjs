import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['declare_shared_changes', { id: 'DKT-35', changes: [
      { part: 'file:dkt-auth-broker', change: 'add', note: 'Only new task-auth-broker.mjs, task-auth-broker.test.mjs and task-auth-broker.md: fake-provider lease and fail-closed launcher boundary. No real key/provider/client.' },
      { part: 'file:dkt-smoke-ci', change: 'change', note: 'Only collect task-auth-broker.test.mjs in existing lint Node test command after DKT-34 source delivery on main f27908d.' },
    ] }],
    ['set_plan', { id: 'DKT-35', steps: [
      { text: 'Confirm DKT-34 source delivery, exact registered DKT-35 scope, no overlap/lease/radar, and owner-selected credential type', state: 'done' },
      { text: 'Implement fake-provider lease lifecycle and fail-closed launcher preflight without any real credential/client invocation', state: 'current' },
      { text: 'Obtain independent exact-head source/privacy and official-client-boundary review', state: 'todo' },
      { text: 'Deliver reviewed fake-only source through PR, exact-head hosted CI, one queue action, combined Full and resulting-main proof', state: 'todo' },
      { text: 'Prove approved real broker identity/leases and installed/Orca startup with separate runtime review before DKT-10 pilot', state: 'blocked' },
    ] }],
    ['set_checks', { id: 'DKT-35', checks: [
      { text: 'Fake provider lease is short-lived, account/surface/scoped and revocable on STOP, drift and release; fake secret never enters output, argv or persisted evidence', provenance: 'agent' },
      { text: 'Fail-closed launcher rejects missing provider, unsafe route/profile, default/project drift and unproven real client containment; four surfaces remain STOP', provenance: 'agent' },
      { text: 'Independent source/privacy and official-client review passes at exact source head and registered paths', provenance: 'agent' },
      { text: 'Exact-head CI, combined Full and resulting-main CI/image prove fake-only source delivery', provenance: 'agent' },
      { text: 'Actual approved broker identity, task-only API leases, native tool containment and Orca Dispatch binding receive separate runtime proof', provenance: 'agent' },
    ] }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, out }));
    if (r.isError || out.code) process.exit(2);
  }
  const read = await c.callTool({ name: 'get_item', arguments: { id: 'DKT-35', view: 'full' } });
  const item = (read.structuredContent ?? read).item;
  console.log(JSON.stringify({ pre: { status: item.status, version: item.version, lead: item.lead, blocked_by: item.blocked_by } }));
  if (item.status !== 'planning' || item.lead || item.blocked_by.length > 0) process.exit(2);
  const ready = await c.callTool({ name: 'set_status', arguments: { id: 'DKT-35', status: 'ready', expected_version: item.version } });
  const readyOut = ready.structuredContent ?? ready;
  console.log(JSON.stringify({ ready: readyOut }));
  if (ready.isError || readyOut.code) process.exit(3);
  const claim = await c.callTool({ name: 'claim_lead', arguments: {
    id: 'DKT-35', agent_label: 'dkt-1-producer', producer: 'dkt-1-producer',
    workspace: { host: 'this machine', repo: 'eps5000/docket', path: 'C:/Users/erics/orca/workspaces/task-lite/dkt-35-broker', branch: 'eps5000/DKT-35-fake-broker', base_ref: 'origin/main', base_sha: 'f27908ddf178dcbd63292fdca34ee2afdbc33a1d' },
    orchestrator: { name: 'orca', dispatch_id: 'ctx_e0ae07e1002d', task_id: 'task_7c540c8cc6bf', run_id: 'run_8cc91a814db8' },
    brief: 'One bounded DKT-35 fake-provider source pass on registered task-auth-broker.mjs/test.mjs/md and CI collection only. Model short-lived task-only scoped lease, revoke on STOP/drift/release, fail-closed launcher boundary and fake process proofs without real credential values or real clients. Require independent exact-head source/privacy/official-client review before push, then normal CI/queue/main; actual broker, native containment, Orca Dispatch, DKT-10 and host remain held.'
  } });
  console.log(JSON.stringify({ claim: claim.structuredContent ?? claim }));
} finally { await c.close(); }
