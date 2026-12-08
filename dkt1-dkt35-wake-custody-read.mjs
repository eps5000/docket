import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const ids = ['DKT-1', 'DKT-35'];
const items = {};
for (const id of ids) {
  const response = await fetch(`${base}/api/items/${id}`);
  if (!response.ok) throw new Error(`${id} HTTP ${response.status}`);
  const body = await response.json();
  const i = body.item;
  items[id] = { status: i.status, version: i.version, lead: i.lead, runs: i.runs?.filter(x => x.is_lead).map(x => ({ run_id: x.run_id, client: x.client, label: x.label, run_state: x.run_state, parked: x.parked, orchestrator: x.orchestrator, status_update: x.status_update, summary: x.summary })), wait: body.wait, problems: body.problems?.map(p => ({ id: p.id, kind: p.kind, reason: p.reason, explanation: p.explanation })) };
}
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
try {
  const names = (await c.listTools()).tools.map(t => t.name).filter(name => /project|digest|relay|run_status|changes/.test(name));
  const contexts = {};
  for (const id of ids) {
    const response = await c.callTool({ name: 'get_context', arguments: { id, budget: 'small' } });
    const out = response.structuredContent ?? response;
    if (response.isError || out.code) throw new Error(`${id} context: ${JSON.stringify(out)}`);
    contexts[id] = { item: out.context?.item, problems: out.context?.problems, blockers: out.context?.blockers };
  }
  const response = await c.callTool({ name: 'get_digest', arguments: { project: 'DKT' } });
  const digest = response.structuredContent ?? response;
  if (response.isError || digest.code) throw new Error(`digest: ${JSON.stringify(digest)}`);
  const runs = digest.runs?.rows?.filter(row => ids.includes(row.item_id));
  const problems = digest.problems?.rows?.filter(row => ids.includes(row.item_id));
  console.log(JSON.stringify({ at: new Date().toISOString(), items, contexts, digest: { project: digest.project, runs, problems }, relevant_tools: names }));
} finally { await c.close(); }
