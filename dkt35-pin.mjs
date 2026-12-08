import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'declare_shared_changes', arguments: {
    id: 'DKT-35',
    new_parts: [{ key: 'file:dkt-auth-broker', kind: 'file', paths: [
      'docker/smoke/task-auth-broker.mjs',
      'docker/smoke/task-auth-broker.test.mjs',
      'docker/smoke/task-auth-broker.md'
    ], note: 'New DKT-35 broker adapter, synthetic provider tests and operator design. No live credential source.' }],
    changes: [
      { part: 'file:dkt-auth-broker', change: 'add', note: 'Exact new broker adapter, fake-provider tests and design document; no source edit before provider/runtime review.' },
      { part: 'file:dkt-smoke-ci', change: 'change', note: 'Only collect task-auth-broker.test.mjs in existing lint Node test command; serialize after DKT-34 CI/source delivery.' }
    ],
    run_id: 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK',
  }});
  const out = r.structuredContent ?? r;
  console.log(JSON.stringify(out));
  if (r.isError || out.code) process.exitCode = 2;
} finally { await c.close(); }
