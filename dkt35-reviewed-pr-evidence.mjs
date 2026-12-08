import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const id = 'DKT-35';
const run_id = 'run_01M8FV1RJW32485TSJ7YTRQ4WE';
const sha = 'da5fed8cf25da36f5bd17bc8ab4a63eb25adf5ea';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const calls = [
    ['update_check', { id, run_id, check_id: 'chk_01M8FV1RJ3PXTWQA5ER04VQHPW', state: 'pass', provenance: 'agent', evidence: `Fake-only contract at ${sha}: scoped/account/billing metadata, <=5m lease and callback invoked on release/STOP; no-op fake callback is reported only as revoke_call_completed, never proof of backend revocation. Eight focused and 118 normal Node cases PASS. Real revocable broker lease remains unproven.` }],
    ['update_check', { id, run_id, check_id: 'chk_01M8FV1RJ3PXTWQA5ER04VQHPX', state: 'pass', provenance: 'agent', evidence: `At ${sha} fake-only Node fixture rejects real/missing provider, unsafe route/profile/script/resource, default/project drift and forged provider.issue STOP codes; fake child output suppressed and no real client path. Independent source review separately passes.` }],
    ['update_check', { id, run_id, check_id: 'chk_01M8FV1RJ3PXTWQA5ER04VQHPY', state: 'pass', provenance: 'agent', evidence: `Independent read-only SOURCE/PRIVACY/BEHAVIOR PASS at exact clean ${sha} against main f27908d, four registered paths only. Reviewer reran focused 8/8 and verified both prior HOLD corrections; real broker/client/Orca proof remains separate.` }],
    ['update_step', { id, run_id, step_id: 'wst_01M8FV1RHR6Y1J4NZHPN9YQJZ6', state: 'done', note: `Independent source/privacy/behavior review PASS at ${sha}; prior HOLD fixed.` }],
    ['update_step', { id, run_id, step_id: 'wst_01M8FV1RHR6Y1J4NZHPN9YQJZ7', state: 'current' }],
    ['add_note', { id, run_id, text: `Source-only PR #236 OPEN at exact reviewed head ${sha}, base f27908d, four registered paths, Docket overlap/lease/radar empty and one dkt-1-producer lead. Independent exact-head SOURCE/PRIVACY/BEHAVIOR PASS; focused 8/8 and normal Node 118/118 local PASS. Hosted CI 46092594992 is running; no queue or merge yet. The fake broker is not an approved real provider, credential lease, client startup, Orca Dispatch binding, DKT-10 acceptance or DKT-2 Release.` }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    const o = r.structuredContent ?? r;
    console.log(JSON.stringify({ name, result: o }));
    if (r.isError || o.code) process.exit(2);
  }
} finally {
  await c.close();
}
