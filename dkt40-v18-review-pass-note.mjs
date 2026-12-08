import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const targetRun='run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
async function roster(){const r=await fetch('http://127.0.0.1:7420/api/agents');if(!r.ok)throw new Error(`agents ${r.status}`);return (await r.json()).rows.find(x=>x.run_id===targetRun);}
const before=await roster();
if(before?.item_id!=='DKT-40'||before.run_state!=='parked'||before.lead_parked?.resume_ready!==false||before.lead_parked?.waiting_on?.wake?.due_at!=='2026-11-28T22:00:00Z')throw new Error('DKT40 same park drift');
const client=new Client({name:'codex-dkt1-producer',version:'1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try{
 const response=await client.callTool({name:'add_note',arguments:{id:'DKT-40',text:'Independent exact-byte typed producer v18 dv_01M8HZPDFD049SBEX4EJ0Z95TM SHA FC01143BFA9D778E9A674B53831637AED454A9B5014F2593EFC6173F3F7C717C PASS PREP by ctx_50b3bc232130. It cross-binds independently FULL-PASSed executable v13 SHA22997ADD and exact third-quiet actual receipt SHA3CA90684: missing prebackup checksum, limited D-only actual recovery PASS, E never created, Phase B skipped/no f778 start/archive, A/C/B/D retained. SAME DKT40 run remains self-parked/resume_ready=false with coordinator-only named DKT3 wake22:00 after due21 wake reconciliation; DKT10/35 due21 scopes explicitly held by DKT1 producer pending exact quiet. Candidate21:20-21:40/E21:50 remains PREP, requiring fresh full-scope roster, near-boundary leases/wakes and interval-specific ACKs plus separate coordinator Phase A START/Phase B GO. No host action, export acceptance, cleanup or Epic Done.'}});
 const result=response.structuredContent??response;if(response.isError||result.code)throw new Error(JSON.stringify(result));
 const after=await roster();if(after?.run_state!=='parked'||after.lead_parked?.resume_ready!==false||after.lead_parked?.waiting_on?.wake?.due_at!=='2026-11-28T22:00:00Z')throw new Error('DKT40 changed after note');
 console.log(JSON.stringify({at:new Date().toISOString(),cursor:result.event?.cursor,run_id:after.run_id,run_state:after.run_state,resume_ready:after.lead_parked.resume_ready,wake:after.lead_parked.waiting_on.wake.due_at}));
}finally{await client.close();}
