import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-33', 'DKT-34']) {
    const r = await c.callTool({ name: 'get_item', arguments: { id, view: 'full', fields: ['id','type','title','status','description_md','outcome_md','acceptance','links','blocked_by','unblocks'] } });
    console.log(JSON.stringify(r.structuredContent ?? r));
  }
} finally { await c.close(); }
