import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'claim_lead', arguments: {
    id: 'DKT-41',
    agent_label: 'dkt-1-producer',
    producer: 'dkt-1-producer',
    branch: 'eps5000/dkt-41-ci-ingest-fix',
    workspace: { host: 'local', repo: 'eps5000/docket', path: 'C:/Users/erics/orca/workspaces/task-lite/dkt-1-producer', branch: 'eps5000/dkt-41-ci-ingest-fix', base_ref: 'origin/main', base_sha: 'c7adadb4069f95d402d0ba79c519acd1d1feec1d' },
    orchestrator: { name: 'orca', dispatch_id: 'ctx_4ff84af7c5b5', task_id: 'task_ac05e1feddc8', run_id: 'run_8cc91a814db8' },
    brief: 'Continue DKT-41 installed card proof on exact DKT-1 producer worktree. Correct bounded GitHub workflow-run ingestion after read-only c7adadb probe found REST ci.yml path mismatch, empty merged-PR pull_requests and watermark omission. Keep exact identity fail closed; no fabricated combined/main links. Coordinate source review and delivery through normal gates; DKT-40 host export remains separate under DKT-3 sole writer.'
  } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ run_id: o.run_id, item: { id: o.item?.id, status: o.item?.status }, lease_expires_at: o.lease_expires_at, agent_files_update: o.agent_files_update }));
} finally { await c.close(); }
