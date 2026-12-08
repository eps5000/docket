import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const r = await c.callTool({ name, arguments: args });
  const o = r.structuredContent ?? r;
  if (r.isError || o.code) throw new Error(`${name}: ${JSON.stringify(o)}`);
  return o;
}
try {
  const n = await call('add_note', { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'Exact source e6241d4e256821557efb1cc5d74573a9c7ab24f5 pushed as PR #258 https://github.com/eps5000/docket/pull/258 against base c7adadb. Local focused 40-pass/5-skip, workspace lint/typecheck pass, read-only exact #249 GitHub run probe pass. Hosted PR CI is pending; independent changed-head review, queue/resulting-main, fresh install and installed card proof remain open. Full concurrent workspace test attempt had unrelated Windows integration timeouts and was stopped; not claimed green.' });
  console.log(JSON.stringify({ d41_pr_note: n.event?.at ?? n.event?.created_at }));
  for (const [id, run_id, note] of [
    ['DKT-1', 'run_01M8DNKW8E2W15YRMX2B77MCFZ', 'Producer active on DKT-41 PR #258 source review/CI and DKT-40 Phase A/B packet; DKT-3 is sole possible host writer.'],
    ['DKT-40', 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', 'Same active claim; PREP v5 typed dv_01M8GXG9DD5YVJQBDFS7QB2KMY. Await independent action-time Phase A/B host/writer/recovery gates and actual quiet ACKs; no START.'],
    ['DKT-41', 'run_01M8GWX9TZV32ENWD3PD31XQEZ', 'Source e6241d4 PR #258 open for independent review and hosted CI. Installed acceptance TODO.'],
  ]) {
    const result = await call('heartbeat', { run_id, note });
    console.log(JSON.stringify({ id, lease_expires_at: result.lease_expires_at ?? null }));
  }
} finally {
  await c.close();
}
