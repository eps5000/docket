import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['update_check', { id: 'DKT-33', check_id: 'chk_01M8FQ340CJPYYRMVFXPPNMAS8', state: 'pass', provenance: 'relayed', run_id: 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK', evidence: 'Independent DKT-1 coordinator READ-ONLY exact-version SOURCE/PRIVACY/DESIGN PASS: typed v2 dv_01M8FQH8F7ATWQ2NN7FRSAHZR8 SHA fb930362 and DKT-34 clean a115fd7. Broker lease scope/revocation, inherited-key descendant gap, native-policy and no-shell candidate gates, hash-only custody and disposable route are explicit. Real credential/client startup remains NO-GO.' }],
    ['update_check', { id: 'DKT-34', check_id: 'chk_01M8FK2NYR2B12VBKJZF7ZEAJM', state: 'pass', provenance: 'relayed', run_id: 'run_01M8FJMBM6EDDZGVYCXXE2XBFW', evidence: 'Independent DKT-1 coordinator READ-ONLY exact-head SOURCE/PRIVACY PASS at clean a115fd7e88ae644d3aa38bfe8b513fc1d677a889 vs origin/main 94d1e5f. Only three registered auth-route paths; fake child proves both synthetic key names inherit on all four surfaces then are stripped by test-only allowlist. 110/110 normal Node collection; Prettier/diff PASS.' }],
    ['update_check', { id: 'DKT-34', check_id: 'chk_01M8FK2NYR2B12VBKJZF7ZEAJN', state: 'pass', provenance: 'relayed', run_id: 'run_01M8FJMBM6EDDZGVYCXXE2XBFW', evidence: 'Independent DKT-1 coordinator exact-head official-client/design PASS at a115fd7: Codex shell_environment_policy candidate still needs canary and least-privilege identity; Claude restricted/tools empty/strict MCP candidate needs managed/installed-version review; Orca Dispatch env binding unproven. Fake model is not real containment; preflight remains STOP.' }],
    ['add_note', { id: 'DKT-34', run_id: 'run_01M8FJMBM6EDDZGVYCXXE2XBFW', text: 'Reviewed source head a115fd7e88ae644d3aa38bfe8b513fc1d677a889 is pushed to PR #233, open/mergeable at base 94d1e5f with exactly three registered auth-route paths. Hosted exact-head CI is pending; no queue or merge yet. Real client startup/credential source remains NO-GO, and DKT-10 independent checks remain TODO.' }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const out = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, out }));
    if (r.isError || out.code) break;
  }
} finally { await c.close(); }
