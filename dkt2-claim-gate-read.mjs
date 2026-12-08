import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const response = await c.callTool({ name: 'get_context', arguments: { id: 'DKT-2', budget: 'medium' } });
  const out = response.structuredContent ?? response;
  if (response.isError || out.code) throw new Error(`get_context: ${JSON.stringify(out)}`);
  const x = out.context;
  const tools = await c.listTools();
  const claimSchema = tools.tools.find(tool => tool.name === 'claim_lead')?.inputSchema;
  console.log(JSON.stringify({ at: new Date().toISOString(), item: x.item, blockers: x.blockers, dependents: x.dependents, current_step: x.current_step,
    shared: { declaration: x.shared?.declaration, overlapping: x.shared?.overlapping, leases: x.shared?.leases, radar: x.shared?.radar },
    problems: x.problems, last_review: x.last_review, truncated_sections: x.truncated_sections, claim_schema: claimSchema }));
} finally { await c.close(); }
