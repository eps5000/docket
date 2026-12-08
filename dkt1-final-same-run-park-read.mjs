import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const agentsResponse = await fetch(`${base}/api/agents`);
if (!agentsResponse.ok) throw new Error(`agents HTTP ${agentsResponse.status}`);
const rows = (await agentsResponse.json()).rows;
const runIds = {
  'DKT-1': 'run_01M8HJMPE8B0S5ZPB2NMRNT2NS',
  'DKT-10': 'run_01M8FDM10JXDHBJMD0WXDWV5MW',
  'DKT-35': 'run_01M8FV1RJW32485TSJ7YTRQ4WE',
  'DKT-40': 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0',
};
const custody = Object.fromEntries(Object.entries(runIds).map(([id, runId]) => {
  const row = rows.find(value => value.run_id === runId);
  return [id, row && { item_id: row.item_id, run_id: row.run_id, run_state: row.run_state, lease_expires_at: row.lease_expires_at, resume_ready: row.lead_parked?.resume_ready, waiting_on: row.lead_parked?.waiting_on, coordinator_park: row.coordinator_park }];
}));
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
try {
  const response = await client.callTool({ name: 'get_context', arguments: { id: 'DKT-1', budget: 'medium' } });
  const context = response.structuredContent ?? response;
  if (response.isError || context.code) throw new Error(`get_context: ${JSON.stringify(context)}`);
  const itemResponse = await client.callTool({ name: 'get_item', arguments: { id: 'DKT-1', view: 'full' } });
  const itemResult = itemResponse.structuredContent ?? itemResponse;
  if (itemResponse.isError || itemResult.code) throw new Error(`get_item: ${JSON.stringify(itemResult)}`);
  const item = itemResult.item;
  const tools = await client.listTools();
  const park = tools.tools.find(value => value.name === 'park_run');
  console.log(JSON.stringify({ at: new Date().toISOString(), custody, item: { id: item.id, status: item.status, version: item.version, lead: item.lead, links: item.links, checklist: item.checklist, runs: item.runs?.filter(value => value.run_id === runIds['DKT-1']) }, context, park_schema: park?.inputSchema }));
} finally {
  await client.close();
}
