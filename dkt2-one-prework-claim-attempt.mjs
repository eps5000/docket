import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const base = 'http://127.0.0.1:7420';
const expectedHash = '2032D307F38F519252F542663A4A5ECAA738D0D33A7EAEA2F06C16F167A6A632';
const bytes = await readFile(new URL('./dkt2-release-readiness-v1.md', import.meta.url));
const hash = createHash('sha256').update(bytes).digest('hex').toUpperCase();
if (hash !== expectedHash) throw new Error('Frozen packet hash changed; no claim');
const itemResponse = await fetch(`${base}/api/items/DKT-2`);
if (!itemResponse.ok) throw new Error(`DKT-2 HTTP ${itemResponse.status}`);
const item = (await itemResponse.json()).item;
if (item.status !== 'ready' || item.version !== 6 || item.lead || item.runs?.some(run => ['open', 'parked'].includes(run.run_state))) {
  throw new Error('DKT-2 Ready/no-lead gate changed; no claim');
}
const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
try {
  const contextResponse = await c.callTool({ name: 'get_context', arguments: { id: 'DKT-2', budget: 'medium' } });
  const context = contextResponse.structuredContent ?? contextResponse;
  if (contextResponse.isError || context.code) throw new Error(`context: ${JSON.stringify(context)}`);
  const x = context.context;
  const blockerIds = x.blockers?.filter(value => !value.cleared).map(value => value.id).sort();
  if (JSON.stringify(blockerIds) !== JSON.stringify(['DKT-10', 'DKT-34', 'DKT-35']) || x.shared?.overlapping?.length || x.shared?.leases?.length || x.shared?.radar?.length || x.shared?.declaration?.state !== 'none') {
    throw new Error(`DKT-2 blocker/shared gate changed: ${JSON.stringify({ blockerIds, shared: x.shared })}`);
  }
  const response = await c.callTool({ name: 'claim_lead', arguments: {
    id: 'DKT-2', agent_label: 'dkt-2-release-prework', producer: 'dkt-2-release-prework',
    workspace: { host: 'local', repo: 'eps5000/docket', path: 'C:/Users/erics/orca/workspaces/task-lite/dkt-1-producer', branch: 'eps5000/dkt-41-ci-freshness', base_ref: 'origin/main' },
    orchestrator: { name: 'orca', dispatch_id: 'ctx_980b9820c1bb', task_id: 'task_cae26e4fe2a1', run_id: 'run_8cc91a814db8' },
    brief: `PREWORK ONLY: independent packet PREP PASS at SHA256 ${expectedHash}; attach it only if this separate claim is granted. Settle solely independently evidenced DKT-9/UI and DKT-40 export/restore checks after fresh reads. Keep all DKT-10/34/35 real-client and Release work/checks TODO; do not request Eric acceptance, mark Done, use credentials, or mutate host.`,
    idempotency_key: 'dkt2-prework-one-claim-20261129-0421',
  } });
  const result = response.structuredContent ?? response;
  const afterResponse = await fetch(`${base}/api/items/DKT-2`);
  if (!afterResponse.ok) throw new Error(`DKT-2 after HTTP ${afterResponse.status}`);
  const after = (await afterResponse.json()).item;
  console.log(JSON.stringify({ at: new Date().toISOString(), outcome: response.isError || result.code ? 'rejected' : 'granted', result,
    preflight: { version: item.version, blockerIds, packet_sha256: hash, shared: x.shared?.declaration?.state },
    readback: { status: after.status, version: after.version, lead: after.lead, runs: after.runs?.map(run => ({ run_id: run.run_id, run_state: run.run_state, orchestrator: run.orchestrator })) } }));
} finally { await c.close(); }
