import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const run_id = 'run_01M8FV1RJW32485TSJ7YTRQ4WE';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['update_step', { id: 'DKT-35', run_id, step_id: 'wst_01M8FV1RHR6Y1J4NZHPN9YQJZ5', state: 'done', note: 'Clean local 4f76b13 fake-only provider contract, lease lifecycle and fail-closed Node fixture launcher across four registered paths; no real credential or client.' }],
    ['update_step', { id: 'DKT-35', run_id, step_id: 'wst_01M8FV1RHR6Y1J4NZHPN9YQJZ6', state: 'current' }],
    ['update_check', { id: 'DKT-35', run_id, check_id: 'chk_01M8FV1RJ3PXTWQA5ER04VQHPW', state: 'pass', provenance: 'agent', evidence: 'Local clean 4f76b13 fake-provider tests: 7 focused and 117 normal Node cases PASS. Lease requires DKT-10, one surface, exact sample scope/MCP, FAKE account/billing binding, <=5m expiry, leastPrivilege and revoke; release, STOP, drift, child failure and expiry invoke fake revoke. Output has only categories/booleans, no fake key.' }],
    ['update_check', { id: 'DKT-35', run_id, check_id: 'chk_01M8FV1RJ3PXTWQA5ER04VQHPX', state: 'pass', provenance: 'agent', evidence: 'At clean 4f76b13 the fake-only launcher rejects real/missing provider, non-fake key, wrong route, unsafe profile/script/resource, missing temp and default hash drift; errors are bounded STOP categories. All four synthetic surfaces run only Node fixture/fake manifests. No real client launcher exists. Independent source review remains separate.' }],
    ['add_note', { id: 'DKT-35', run_id, text: 'Local unpushed source head 4f76b13f2bb04205e6416cc8af2c93f90d7ab82f on eps5000/DKT-35-fake-broker (base resulting main f27908d) changes exactly registered new task-auth-broker.mjs, task-auth-broker.test.mjs, task-auth-broker.md and one .github/workflows/ci.yml Node collection line. Seven focused fake-provider cases and normal Node collection 117/117 PASS; Prettier 3.10.1, syntax, diff and bounded privacy scan PASS, clean worktree. Fake-only lease/revoke/STOP proof is source evidence, not real broker existence, tool containment, Orca Dispatch binding, DKT-10 four-client checks, or DKT-2 Release. Independent exact-head source/privacy/official-client review is next before push.' }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, out }));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
