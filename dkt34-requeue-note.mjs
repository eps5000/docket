import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: {
    id: 'DKT-34', run_id: 'run_01M8FJMBM6EDDZGVYCXXE2XBFW',
    text: 'Coordinator independently verified DKT-32 pinned-main two natural 118-target rotations S1 00:48:55Z/S2 00:53:08Z and installed service/helper readback PASS, releasing PR #233 source queue hold. Fresh Docket DKT-34 context had no overlap/lease/radar; GitHub PR remained OPEN/dequeued/mergeable at reviewed a115fd7/base 94d1e5f, exactly three registered files, clean worktree, required exact-head CI 46088637698 SUCCESS. One new normal @Mergifyio queue action posted at https://github.com/eps5000/docket/pull/233#issuecomment-7231279525; bot shows checking/preparing at 00:54Z. Combined Full and resulting-main proof remain pending; real broker/client/host action stays held.',
  }});
  const out = r.structuredContent ?? r;
  console.log(JSON.stringify(out));
  if (r.isError || out.code) process.exitCode = 2;
} finally { await c.close(); }
