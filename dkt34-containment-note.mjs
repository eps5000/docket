import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({
    name: 'add_note',
    arguments: {
      id: 'DKT-34',
      run_id: 'run_01M8FJMBM6EDDZGVYCXXE2XBFW',
      text: 'Independent DKT-1 coordinator READ-ONLY exact-version review PASS for clean local DKT-34 source a115fd7e88ae644d3aa38bfe8b513fc1d677a889 (base 94d1e5f) and DKT-33 typed planning document dv_01M8FQH8F7ATWQ2NN7FRSAHZR8 SHA fb930362a182edc1dc70977bed12740bb29909fa5aa9b13629aef0c69f7fd8c8. Review verified only the three registered auth-route paths, synthetic inherited-vs-stripped child behavior for both key names on four surfaces, exact disposable route guard, official Codex/Claude containment caveats and no real client invocation. Verdict is SOURCE/PRIVACY/DESIGN PASS and REAL-CREDENTIAL/CLIENT STARTUP NO-GO until broker identity/leases, installed versions, tool containment and Orca Dispatch binding are separately proven. DKT-32 quiet RELEASE was explicit at 00:33:10Z; fresh DKT-34 context has no overlap, lease or radar, and source delivery resumes only.',
    },
  });
  const out = r.structuredContent ?? r;
  console.log(JSON.stringify(out));
  if (r.isError || out.code) process.exitCode = 2;
} finally {
  await c.close();
}
