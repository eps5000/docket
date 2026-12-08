import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const response = await c.callTool({ name: 'get_digest', arguments: { project: 'DKT' } });
  const out = response.structuredContent ?? response;
  if (response.isError || out.code) throw new Error(`digest: ${JSON.stringify(out)}`);
  const hits = [];
  function visit(value, path = '$') {
    if (!value || typeof value !== 'object') return;
    if (!Array.isArray(value) && JSON.stringify(value).includes('DKT-35') && (value.id === 'DKT-35' || value.item_id === 'DKT-35' || value.run_id === 'run_01M8FV1RJW32485TSJ7YTRQ4WE')) hits.push({ path, value });
    for (const [key, child] of Object.entries(value)) if (typeof child === 'object') visit(child, `${path}.${key}`);
  }
  visit(out);
  console.log(JSON.stringify({ at: new Date().toISOString(), keys: Object.keys(out), hits }));
} finally { await c.close(); }
