import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const target='run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
async function roster(){const r=await fetch('http://127.0.0.1:7420/api/agents');if(!r.ok)throw new Error(`agents ${r.status}`);return (await r.json()).rows?.find(x=>x.run_id===target);}
const before=await roster();
if(before?.item_id!=='DKT-40'||before.run_state!=='parked'||before.lead_parked?.resume_ready!==false||before.lead_parked?.waiting_on?.until!=='2026-11-28T22:00:00Z'||before.lead_parked?.waiting_on?.wake?.due_at!=='2026-11-28T22:00:00Z')throw new Error('DKT40 same park changed');
const waiting_on=before.lead_parked.waiting_on;
const client=new Client({name:'codex-dkt1-producer',version:'1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try{
 const response=await client.callTool({name:'update_run_status',arguments:{
   id:'DKT-40',coordinator:'orca',
   current_action:'DKT40 SAME self-parked partial run after due21 wake/re-hold22. DKT3 FULL executable v13 SHA22997ADD and DKT1 typed producer v18 dv_01M8HZPDFD049SBEX4EJ0Z95TM SHAFC01143B independently PREP PASS. Three post-park updates were typed v18 document, its producer note and independent review-PASS note only; no run resume, worker direction or host action. Candidate21:20-21:40/E=actual START+30m is PREP; root full-scope/host gates, exact future-START ACKs and separate Phase A START pending. Third D-only actual recovery PASS but E absent/Phase B SKIPPED/no export archive.',
   park_reason:'SAME DKT40 self-parked Progress/partial claim retained; A/C/B/D protected, E never used, F/G absent. Reviewed v13 and typed v18 are PREP only, no fourth quiet START. Await root exact all-scope custody/host gates and DKT3 separately authorized Phase A/B verdict or blocker. Coordinator-only named DKT3 wake22:00 remains after PREP E21:50; no claim resume/release, export inference or cleanup.',
   waiting_on:{orchestrator:true,until:waiting_on.until,wake:{actor:waiting_on.wake.actor,event:waiting_on.wake.event,due_at:waiting_on.wake.due_at,source_item:waiting_on.wake.source_item}},
 }});
 const result=response.structuredContent??response;if(response.isError||result.code)throw new Error(JSON.stringify(result));
 const after=await roster();if(after?.item_id!=='DKT-40'||after.run_state!=='parked'||after.lead_parked?.resume_ready!==false||JSON.stringify(after.lead_parked.waiting_on)!==JSON.stringify(waiting_on))throw new Error(`post update drift ${JSON.stringify(after)}`);
 console.log(JSON.stringify({at:new Date().toISOString(),update:result,run_id:after.run_id,run_state:after.run_state,resume_ready:after.lead_parked.resume_ready,waiting_on:after.lead_parked.waiting_on,doing:after.doing}));
}finally{await client.close();}
