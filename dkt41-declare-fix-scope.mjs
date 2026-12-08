import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'declare_shared_changes', arguments: {
    id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', branch: 'eps5000/dkt-41-ci-ingest-fix',
    changes: [
      { part: 'file:dkt-41-e2e-compat', change: 'change', note: 'Existing three Work/GitHub presentation selectors; no edit in this correction.' },
      { part: 'file:dkt-github-exact-ci', change: 'change', note: 'Correct exact GitHub REST workflow identity and bounded merged-PR backfill in collector/gh paths.' },
      { part: 'file:dkt-work-live-cards', change: 'add', note: 'Existing Work/Epic paths, no edit in this correction.' },
      { part: 'file:server/src/domain/services.ts', change: 'change', note: 'Existing activity composition, no edit in this correction.' },
      { part: 'file:web/e2e/us2-notifications.spec.ts', change: 'change', note: 'Existing Work card assertion, no edit in this correction.' },
      { part: 'file:web/src/routes/settings/github-card.test.tsx', change: 'change', note: 'Existing PR checks assertion, no edit in this correction.' },
      { part: 'file:dkt-orca-audit-runner', change: 'change', note: 'Only server/tests/unit/docket-sync.test.ts collector identity/backfill cases; no runner.mjs edit.' }
    ]
  } });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(JSON.stringify(o));
  console.log(JSON.stringify({ declaration: o.declaration?.changes?.map(x=>x.part), registered: o.registered, overlaps: o.overlaps, design_hold: o.design_hold }));
} finally { await c.close(); }
