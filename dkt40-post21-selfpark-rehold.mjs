import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const client=new Client({name:'codex-dkt1-producer',version:'1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name,args){const response=await client.callTool({name,arguments:args});const result=response.structuredContent??response;if(response.isError||result.code)throw new Error(`${name}: ${JSON.stringify(result)}`);return result;}
try{
  const update=await call('update_run_status',{
    id:'DKT-40',coordinator:'orca',
    current_action:'POST-21 named wake reconciled on SAME self-parked DKT40 run: prior21:00 due/resume_ready=true without any worker delivery or run resume. DKT3 executable v13 SHA22997ADD independently FULL PREP PASS; DKT1 typed fourth packet awaits exact post-wake custody rebind and separate review. Third quiet D-only actual PASS with missing prebackup checksum; E absent/Phase B SKIPPED, no f778 export/archive, A/C/B/D retained. Candidate21:20-21:40/E21:50 PREP only, no host START or interval ACK.',
    park_reason:'SAME DKT40 self-parked partial claim retained after due21:00 coordinator wake; no worker action or export. Await DKT1 typed fourth packet independent review, fresh DKT3 action-time host/recovery/writer gate and root exact next quiet or blocker. DKT3 route v13 FULL PREP PASS only; A/C/B/D protected, E reserved unused, F/G absent. Coordinator-only named wake22:00 is later than PREP candidate E21:50; no claim release/resume/cleanup.',
    waiting_on:{orchestrator:true,until:'2026-11-28T22:00:00Z',wake:{actor:'DKT-3 run coordinator',event:'Report reviewed fourth-attempt quiet and Phase A/B verdict or exact blocker; retain A/C/B/D and no export inference',due_at:'2026-11-28T22:00:00Z',source_item:'DKT-3'}},
  });
  const response=await fetch('http://127.0.0.1:7420/api/agents');
  if(!response.ok)throw new Error(`agents read ${response.status}`);
  const agents=await response.json();
  const row=agents.rows?.find(x=>x.run_id==='run_01M8HJMPFY0BJ78RQ6VZA6FTB0');
  if(row?.item_id!=='DKT-40'||row.run_state!=='parked'||row.lead_parked?.resume_ready!==false||row.lead_parked?.waiting_on?.until!=='2026-11-28T22:00:00Z'||row.lead_parked?.waiting_on?.wake?.due_at!=='2026-11-28T22:00:00Z'||row.lead_parked?.waiting_on?.items?.length)throw new Error(`post21 same-park failed: ${JSON.stringify(row)}`);
  console.log(JSON.stringify({checked_at:new Date().toISOString(),update,row}));
}finally{await client.close();}
