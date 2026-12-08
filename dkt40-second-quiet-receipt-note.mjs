import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const before = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  if (before.status !== 'progress' || before.lead?.run_id !== 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0' || before.lead?.run_state !== 'parked') throw new Error('DKT-40 exact parked claim changed');
  await call('add_note', { id: 'DKT-40', text: 'Frozen DKT-3 second-quiet actual receipt C:\\Users\\erics\\AppData\\Local\\Temp\\dkt40-second-quiet-actual-20261128.md, 5,090B SHA256 62089A994D10B179D09602AC7DD8A8793AD5D10C23ECDC4F76BF3D3B70D33CE2, read-only verified by DKT-1 producer. It records independent NEW suffix-C Phase A actual recovery PASS ctx_323a76f7811e; independent Phase B SKIP/source-invariance/privacy PASS ctx_dc6be405b03d with 168.98s source metadata soak; exact f778 export B container created but NEVER STARTED after UTC/local DateTime guard and hard START+10 cutoff, NO archive. Same helpers recovered healthy and explicit RELEASE19:43:30Z. Protected A/C and B scratch/prep/unstarted export retained. DKT-40 remains partial on same self-parked claim/wake21:00Z. Third attempt requires FULL new executable route review, unique D recovery/E export resources, UTC-aware guard, fresh quiet/ACK/START and independent actual gates. No host action, retry, cleanup or Epic Done.' });
  const after = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  console.log(JSON.stringify({ status: after.status, lead: after.lead, wake: after.runs?.find(x => x.run_id === before.lead.run_id)?.parked?.waiting_on?.wake?.due_at }));
} finally {
  await client.close();
}
