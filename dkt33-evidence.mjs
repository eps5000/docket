import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const run_id = 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['add_note', { id: 'DKT-33', run_id, text: 'Claimed bounded DKT-33 Exploration as dkt-1-producer in run_01M8FQ4RSP9N0GCGR2H3JRSPHK after owner answer and removal of the circular DKT-34 block. Typed broker-route planning document dv_01M8FQ33Y3YP36NVZ51RWHEYPH (7,150 bytes, SHA c4d0664573fc79ba9acf6d7b1d0b5936aba5f5eba3b4e2c34dea714681569b9c) records four surface paths and exact gates. Current presence-only check found no OpenAI/Codex/Anthropic API credential environment names, no PowerShell SecretManagement/SecretStore module and no Orca secret CLI; this is absence of a proven broker, not evidence about credential values elsewhere. Official Codex docs support CODEX_API_KEY for noninteractive exec/review/SDK and preexisting CODEX_HOME; Claude docs support ANTHROPIC_API_KEY for noninteractive -p, with managed policy and strict-MCP caveats. No real client or config action occurred.' }],
    ['update_check', { id: 'DKT-33', run_id, check_id: 'chk_01M8FQ340CJPYYRMVFXPPNMAS7', state: 'pass', provenance: 'agent', evidence: 'Owner Docket answer q_01M8FPGGKTMETE4RHPXBRKZMZP recorded at 23:52:44Z; official Codex auth/environment and Claude auth/CLI/MCP docs read 2026-11-27. CODEX_API_KEY only documented for noninteractive exec/review/SDK; ANTHROPIC_API_KEY -p and strict MCP candidate require managed-policy review. Presence-only env/module/Orca CLI check found no broker; no values read.' }],
    ['update_check', { id: 'DKT-33', run_id, check_id: 'chk_01M8FQ340CJPYYRMVFXPPNMAS9', state: 'pass', provenance: 'agent', evidence: 'Docket links: DKT-34 blocks DKT-10 until Done (lnk_01M8FPXZA5REA701K09MFENFMK); DKT-33 blocks DKT-10 and relates to DKT-34 after circular block removed. DKT-10 two independent checks remain TODO; no four-client acceptance or Release.' }],
    ['update_step', { id: 'DKT-33', run_id, step_id: 'wst_01M8FQ33ZMN82MWM2FH5BGDX5Z', state: 'done' }],
    ['update_step', { id: 'DKT-33', run_id, step_id: 'wst_01M8FQ33ZMN82MWM2FH5BGDX60', state: 'current' }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(name, JSON.stringify(out));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
