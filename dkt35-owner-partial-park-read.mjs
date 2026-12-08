import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const id = 'DKT-35';
const runId = 'run_01M8FV1RJW32485TSJ7YTRQ4WE';
const itemResponse = await fetch(`${base}/api/items/${id}`);
if (!itemResponse.ok) throw new Error(`item HTTP ${itemResponse.status}`);
const body = await itemResponse.json();
const item = body.item;
const run = item.runs?.find(value => value.run_id === runId);
const agentsResponse = await fetch(`${base}/api/agents`);
if (!agentsResponse.ok) throw new Error(`agents HTTP ${agentsResponse.status}`);
const agent = (await agentsResponse.json()).rows.find(value => value.run_id === runId);
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
try {
  const contextResponse = await c.callTool({ name: 'get_context', arguments: { id, budget: 'medium' } });
  const context = contextResponse.structuredContent ?? contextResponse;
  if (contextResponse.isError || context.code) throw new Error(`context: ${JSON.stringify(context)}`);
  const changesResponse = await c.callTool({ name: 'get_changes', arguments: { item_id: id, cursor: '20120', limit: 100 } });
  const changes = changesResponse.structuredContent ?? changesResponse;
  if (changesResponse.isError || changes.code) throw new Error(`changes: ${JSON.stringify(changes)}`);
  console.log(JSON.stringify({ at: new Date().toISOString(), item: { id: item.id, status: item.status, version: item.version, lead: item.lead, checklist: item.checklist },
    run: run && { run_id: run.run_id, client: run.client, label: run.label, run_state: run.run_state, last_signal_at: run.last_signal_at, lease_expires_at: run.lease_expires_at, summary: run.summary, parked: run.parked, orchestrator: run.orchestrator, workspace: run.workspace },
    agent: agent && { run_id: agent.run_id, run_state: agent.run_state, lease_expires_at: agent.lease_expires_at },
    context: { item: context.context?.item, problems: context.context?.problems, run_activity: context.context?.run_activity, current_step: context.context?.current_step },
    changes: { next_cursor: changes.next_cursor, events: changes.events?.map(event => ({ id: event.id, type: event.type, summary: event.summary, item_id: event.item_id, at: event.at })) } }));
} finally { await c.close(); }
