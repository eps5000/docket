import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'update_item', arguments: {
    id: 'DKT-35', expected_version: 1,
    known_gaps: [
      { gap: 'No approved task-only API broker/provider identity or actual lease exists on this machine.', settled: 'Approved provider and account/billing binding, presence-only discovery, short-lived least-privilege revocable lease, and independent security review.' },
      { gap: 'Installed Codex, Claude and Orca worker process containment is unproven.', settled: 'Separate least-privilege identity and native Codex canary, Claude no-shell/managed-policy proof, and exact Orca Dispatch startup binding reviewed with synthetic data before real keys.' },
      { gap: 'Four-client V1/V6/V7 and both DKT-10 independent checks remain unverified.', settled: 'DKT-10 direct disposable receipts, exact default/project hash custody, and independent checks after DKT-35 and DKT-34 implementation are Done.' },
    ],
    run_id: 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK',
  }});
  const out = r.structuredContent ?? r;
  console.log(JSON.stringify(out));
  if (r.isError || out.code) process.exitCode = 2;
} finally { await c.close(); }
