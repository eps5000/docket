import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ',
    text: 'Installed DKT-41 HOLD after exact #258 links vanished at 15m CI snapshot TTL despite retained ci_by_pr and healthy helper rotation; independent v4 evidence shortcut NO-GO. Registered disjoint server/CI test/Work card paths on eps5000/dkt-41-ci-freshness, local exact commit 5275020387bafb9acecb5b1c1bc731949bf2cd9b base main148ea904. Source preserves only exact historical passed attempts beyond15m while source/repo fresh and PR head/merge unchanged; pending/failed age out, changed head/merge invalidates, visible link says last observed status/time. Focused server53/web10, server/web typecheck, ESLint, diff check PASS. Independent exact-head review pending before push, hosted CI, queue/main and separate installed proof; MAX_CI_SNAPSHOTS=200 remains a secondary capacity risk for reviewer. No forced Sync or host action; DKT-40 separate PREP/NO-START.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
