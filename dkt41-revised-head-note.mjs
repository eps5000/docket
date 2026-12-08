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
  const review = await call('add_note', { id: 'DKT-41', run_id: 'run_01M8GWX9TZV32ENWD3PD31XQEZ', text: 'Independent Claude review of PR #258 at exact e6241d4e256821557efb1cc5d74573a9c7ab24f5/base c7adadb PASSed SOURCE/PRIVACY/BEHAVIOR across three registered paths. Its nonblocking findings prompted a bounded new head: 6eb9d04a3a663e9aa117dfd82aa881e38df8f7b7 rejects run-owned foreign nonempty PR links in commit fallback, handles gh_error association lookup as Unknown without stalling the cycle, prefilters exact head SHA, and adds cap/rotation/negative-guard tests. Local focused 43 passed/5 existing Windows skips, server lint/typecheck and read-only exact #249 GitHub probe passed. Prior review and CI do not apply to new SHA; fresh independent review and hosted CI required before queue. Installed check remains TODO.' });
  console.log(JSON.stringify({ d41_note_at: review.event?.at ?? review.event?.created_at }));
  const d40 = await call('add_note', { id: 'DKT-40', run_id: 'run_01M8G9NYV7QZ3WE1W3ZFGPS2WQ', text: 'DKT-3 independently rehashed/read PREP v6 dv_01M8GY08KB64QBTQ4XM37ZRT5D SHA B6E04A522A03215E04EE78FF212B65AF16DD904A8AD48D4DF968A4B72468B1F and PASSed both zero-prune and full custody/lease/wake corrections for PREP only. Tentative 12:00-12:15Z host quiet is NO-START while DKT-41 PR #258 new SHA source review/CI is live; exact all-custodian ACKs, open leases beyond 12:25Z, no due wakes, backup/restore/image/capacity and separate Phase A/B START gates remain. DKT-3 proposed sole host writer; no host action.' });
  console.log(JSON.stringify({ d40_note_at: d40.event?.at ?? d40.event?.created_at }));
} finally { await c.close(); }
