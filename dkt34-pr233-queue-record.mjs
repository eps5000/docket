import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const run_id = 'run_01M8FJMBM6EDDZGVYCXXE2XBFW';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['update_check', { id: 'DKT-34', run_id, check_id: 'chk_01M8FK2NYR2B12VBKJZF7ZEAJP', state: 'todo', provenance: 'agent', evidence: 'Prior 3433737 resulting-main source proof remains historical. PR #233 new head a115fd7 exact hosted CI 46088637698 SUCCESS, but combined queue Full and resulting-main CI/image are pending; do not treat source delivery complete yet.' }],
    ['link_artifact', { id: 'DKT-34', run_id, kind: 'pr', label: 'PR #233 containment fake-descendant source at a115fd7', url: 'https://github.com/eps5000/docket/pull/233', state: 'queued' }],
    ['link_artifact', { id: 'DKT-34', run_id, kind: 'ci', label: 'PR #233 exact-head CI 46088637698 SUCCESS', url: 'https://github.com/eps5000/docket/actions/runs/46088637698', state: 'success' }],
    ['add_note', { id: 'DKT-34', run_id, text: 'PR #233 a115fd7 exact-head CI 46088637698 completed SUCCESS: lint collected 110/110 Node cases including fake descendant stripping, all four e2e shards and ordinary gates passed; ordinary full-suite skipped for queue. Fresh PR head/base/clean/three-path registered diff and Docket no-overlap/lease/radar gates passed. One normal @Mergifyio queue comment was posted at https://github.com/eps5000/docket/pull/233#issuecomment-7231141939; combined Full and resulting-main remain separate pending gates. Real clients/credentials remain NO-GO.' }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, out }));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
