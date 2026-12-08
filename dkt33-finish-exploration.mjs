import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const run_id = 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['add_note', { id: 'DKT-33', run_id, text: 'Exploration outcome is an exact technical blocker, not a four-client PASS: the owner selected dedicated task-only API credentials, but no broker/provider identity, account/billing-bound revocable lease, installed-client subprocess containment, or Orca Dispatch startup binding is yet proven. Independent SOURCE/PRIVACY/DESIGN PASS covers typed route dv_01M8FQH8F7ATWQ2NN7FRSAHZR8 and clean DKT-34 a115fd7 only. Linked and pinned DKT-35 Planning implementation owns the missing broker lease/launcher integration (new file:dkt-auth-broker, serialized file:dkt-smoke-ci); DKT-35 directly blocks DKT-10, which also remains behind DKT-34. No real credential/client, default/project config, Temp-copy, Docker or host action occurred.' }],
    ['update_step', { id: 'DKT-33', run_id, step_id: 'wst_01M8FQ33ZMN82MWM2FH5BGDX61', state: 'done', note: 'Exact missing broker and process containment documented in typed route; linked, pinned DKT-35 implementation and DKT-34 harness preserve direct DKT-10 blockers. All DKT-33 checks PASS as exploration/design only.' }],
    ['set_status', { id: 'DKT-33', run_id, status: 'done', expected_version: 4, changed_files: [], branch: 'eps5000/dkt-1-producer', reason: 'Exploration accepted its exact technical-blocker outcome with linked pinned DKT-35 implementation; real startup and DKT-10 acceptance remain held.' }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, out }));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
