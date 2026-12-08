import { readFile } from 'node:fs/promises';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const content_text = await readFile(new URL('./dkt33-broker-route-2026-11-27.md', import.meta.url), 'utf8');
  const commands = [
    ['put_document', { item_id: 'DKT-33', name: 'dkt33-broker-route-2026-11-27.md', kind: 'planning', content_text }],
    ['set_plan', { id: 'DKT-33', steps: [
      { text: 'Verify the Docket owner choice and four official API-key client paths using presence-only local evidence', state: 'done' },
      { text: 'Specify the opaque broker lease and task-only launcher boundary, including the exact missing provider/startup capability', state: 'current' },
      { text: 'Review linked DKT-34 source scope and the direct DKT-10 blocker graph; record independent runtime gates', state: 'todo' },
      { text: 'Finish the Exploration with a reviewable route or exact blocker while DKT-10 remains held for real four-client proof', state: 'todo' },
    ] }],
    ['set_checks', { id: 'DKT-33', checks: [
      { text: 'Confirm the owner answer and official Codex/Claude API-key semantics for each installed and Orca surface without credential values', provenance: 'agent' },
      { text: 'Review the broker/launcher design for secret-safe process injection, default/project hash custody and strict disposable routing before any client invocation', provenance: 'agent' },
      { text: 'Confirm DKT-34 directly blocks DKT-10 until real startup is Done and DKT-10 independent checks remain TODO', provenance: 'agent' },
    ] }],
    ['add_note', { id: 'DKT-33', text: 'Owner-selected dedicated API credential route is shaped in typed planning document dkt33-broker-route-2026-11-27.md. It specifies an opaque broker lease, four distinct client paths, hash-only default/project custody, exact disposable resource proof, official-client caveats, and the missing broker identity/startup capability. DKT-34 direct DKT-10 blocker prevents a false pilot wake; no real credential, client, user/project config, Temp-copy, Docker or host action occurred.' }],
  ];
  for (const [name, args] of commands) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(name, JSON.stringify(out));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
