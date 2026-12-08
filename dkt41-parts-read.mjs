import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'list_shared_parts', arguments: { project: 'DKT' } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify(o.parts.filter(p => /dkt-github-exact-ci|dkt-work-live-cards|dkt-epic-supervisor|dkt-orca-supervisor|dkt-current-readonly-export/.test(p.key) || p.paths?.some(x => /docket-sync\.test\.ts|docket-sync\/lib\/github\.mjs/.test(x)))));
} finally { await c.close(); }
