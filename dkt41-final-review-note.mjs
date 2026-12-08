import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'add_note', arguments: { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'Independent Claude Dispatch ctx_1261e2299e67 read-only reviewed PR #258 exact 6eb9d04a3a663e9aa117dfd82aa881e38df8f7b7/base c7adadb4069f95d402d0ba79c519acd1d1feec1d and only three registered paths: SOURCE/PRIVACY/BEHAVIOR PASS. It verified exact REST run/repo/path/URL, unique merged PR association, head-SHA and foreign-link rejection, gh_error Unknown/rotation, cap20/reserve3, privacy and no fabricated combined/queue link. Local 43 focused pass/5 existing Windows skips. Three optional nonblocking test-strength notes do not require another head change. Hosted exact-head CI, normal queue, resulting-main, installed collector/card links remain separate gates; installed acceptance TODO.' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ at: o.event?.at ?? o.event?.created_at }));
} finally { await c.close(); }
