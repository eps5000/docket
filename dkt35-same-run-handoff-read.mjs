import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const contexts = {};
  for (const id of ['DKT-35', 'DKT-1']) {
    const response = await c.callTool({ name: 'get_context', arguments: { id, budget: 'small' } });
    const out = response.structuredContent ?? response;
    if (response.isError || out.code) throw new Error(`${id}: ${JSON.stringify(out)}`);
    const x = out.context;
    contexts[id] = { item: x.item, problems: x.problems, run_activity: x.run_activity, current_step: x.current_step, blockers: x.blockers, dependents: x.dependents };
  }
  const tools = await c.listTools();
  const schemas = tools.tools.filter(t => ['update_run_status', 'get_changes', 'heartbeat', 'report_workspace'].includes(t.name)).map(t => ({ name: t.name, inputSchema: t.inputSchema }));
  console.log(JSON.stringify({ at: new Date().toISOString(), contexts, schemas }));
} finally { await c.close(); }
