import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ',
    text: 'DKT-41 CI freshness source delivery: PR #260 reviewed exact head 5275020387bafb9acecb5b1c1bc731949bf2cd9b passed PR CI46148058743; one normal Mergify queue admitted13:16:33Z with combined draft #261 bb0dd690ecea94212a853581ede1a1ce0aef451a parents main148+reviewed5275020/tree c8fadaf8, Full run46148813233 15/15 SUCCESS. Merged13:25:51Z as main a7bed7109fb5f183f6464a722edcf7fbbdba72ef with identical parents/tree and four registered paths. Resulting-main CI46149580492 and image46149580560 both COMPLETED SUCCESS on exact a7bed710. Installed 7420 service still c7 pending fresh DKT-3 sole-writer service image install/recovery/custody gates; installed DKT-41 check HOLD and #258 exact card links must be re-proven after install. Installed helper main148 unchanged by this PR; no forced Sync. DKT-40 export separate NO-START; its v11 packet must rebind main/image after independent review.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
