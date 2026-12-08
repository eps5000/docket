import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name,args){const response=await client.callTool({name,arguments:args});const result=response.structuredContent??response;if(response.isError||result.code)throw new Error(`${name}: ${JSON.stringify(result)}`);return result;}
try {
  const item=(await call('get_item',{id:'DKT-40',view:'full'})).item;
  const run=item.runs?.find(x=>x.run_id==='run_01M8HJMPFY0BJ78RQ6VZA6FTB0');
  if(item.status!=='progress'||item.lead?.run_id!==run?.run_id||run?.run_state!=='parked'||run.parked?.resume_ready!==false||run.parked?.waiting_on?.wake?.due_at!=='2026-11-28T21:00:00Z')throw new Error('DKT40 same park drift');
  const note=await call('add_note',{id:'DKT-40',text:'Independent FULL reviewer ctx_df5f3f07d650 returned NO-GO on DKT3 fourth executable v12 SHA B19DD351A7ED7DF1928E74C0DF61FBB8CACABD25729F144548B97126B589A891: fresh pwsh prebackup gate references an unbound protected-child variable, so its mandatory checksum capture cannot be admitted. DKT3 is correcting v13 for a new FULL review. No typed fourth-attempt producer packet froze or attached, no new interval custody ACK, Phase A/B START or host/export action. Third quiet actual receipt SHA3CA90684 and independent D-only recovery PASS remain historical, with missing prebackup checksum, E never created, no f778 start/archive, A/C/B/D retained. DKT40 remains Progress on SAME self-parked run/named wake21:00; DKT1 Epic remains Progress.'});
  console.log(JSON.stringify({at:new Date().toISOString(),cursor:note.event?.cursor,lead:item.lead}));
} finally {await client.close();}
