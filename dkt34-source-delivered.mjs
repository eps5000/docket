import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const run_id = 'run_01M8FJMBM6EDDZGVYCXXE2XBFW';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['update_check', { id: 'DKT-34', run_id, check_id: 'chk_01M8FK2NYR2B12VBKJZF7ZEAJP', state: 'pass', provenance: 'ci', evidence: 'PR #233 a115fd7 exact CI 46088637698 SUCCESS with 110/110 Node cases; one queue action after DKT-32 verifier release. Combined #235 ada9702 parents 94d1e5f+a115fd7, tree 0ec8018 matches source, Full CI 46090425389 SUCCESS. Merged main f27908d same parents/tree; resulting CI 46091154142 and image 46091154003 SUCCESS. Source-only proof; real startup remains blocked.' }],
    ['link_artifact', { id: 'DKT-34', run_id, kind: 'ci', label: 'DKT-34 combined #235 Full 46090425389 SUCCESS', url: 'https://github.com/eps5000/docket/actions/runs/46090425389', state: 'success' }],
    ['link_artifact', { id: 'DKT-34', run_id, kind: 'ci', label: 'DKT-34 resulting-main CI 46091154142 SUCCESS', url: 'https://github.com/eps5000/docket/actions/runs/46091154142', state: 'success' }],
    ['link_artifact', { id: 'DKT-34', run_id, kind: 'ci', label: 'DKT-34 resulting-main image 46091154003 SUCCESS', url: 'https://github.com/eps5000/docket/actions/runs/46091154003', state: 'success' }],
    ['add_note', { id: 'DKT-34', run_id, text: 'DKT-34 containment source delivered via PR #233: exact reviewed a115fd7 ordinary CI 46088637698 SUCCESS; combined draft #235 ada9702 parents main94d+a115fd7 and matching tree 0ec8018, Full CI 46090425389 SUCCESS; merged main f27908ddf178dcbd63292fdca34ee2afdbc33a1d at 01:03:29Z with same parents/tree; resulting-main CI 46091154142 and image 46091154003 SUCCESS. This proves only fake-process source and documentation. DKT-34 real startup step remains BLOCKED on DKT-35 task-only broker identity/lease and installed/Orca containment; DKT-10 four-client checks remain TODO.' }],
    ['declare_shared_changes', { id: 'DKT-34', run_id, changes: [{ part: 'file:dkt-auth-route', change: 'change', note: 'Only auth-route.mjs, auth-route.test.mjs and auth-route.md for future real startup after DKT-35 provider review. The earlier ci.yml test collection is delivered on main f27908d; DKT-34 has no active CI edit.' }] }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, out }));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
