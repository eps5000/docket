import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const targetRun='run_01M8HJMPFY0BJ78RQ6VZA6FTB0';
async function readRoster(){const response=await fetch('http://127.0.0.1:7420/api/agents');if(!response.ok)throw new Error(`agents ${response.status}`);const body=await response.json();return body.rows?.find(x=>x.run_id===targetRun);}
const before=await readRoster();
if(before?.item_id!=='DKT-40'||before.run_state!=='parked'||before.lead_parked?.resume_ready!==false||before.lead_parked?.waiting_on?.wake?.due_at!=='2026-11-28T22:00:00Z')throw new Error('DKT40 exact post21 self-park custody drift');
const name='dkt40-actiontime-v18.md';
const content_text=await readFile(new URL(`./${name}`,import.meta.url),'utf8');
const localSha=createHash('sha256').update(content_text).digest('hex');
const client=new Client({name:'codex-dkt1-producer',version:'1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name,args){const response=await client.callTool({name,arguments:args});const result=response.structuredContent??response;if(response.isError||result.code)throw new Error(`${name}: ${JSON.stringify(result)}`);return result;}
try{
  const document=await call('put_document',{item_id:'DKT-40',name,kind:'planning',mime:'text/markdown',content_text});
  if(document.sha256.toLowerCase()!==localSha)throw new Error('Docket/local SHA mismatch');
  await call('add_note',{id:'DKT-40',text:`Producer fourth-attempt typed v18 ${document.document_version_id} SHA ${document.sha256} freezes PREP cross-bind to independently FULL-PASSed DKT3 executable v13 SHA 22997ADD1BA02621352D8399CB5BCF9EE892F2B603B82940C2B0D5992DB4FA83 and third actual receipt SHA 3CA90684AFE2EE8BC937D30EEB95DD0D6B9AEB6DCA23599344B3584DDC68A4DC. Third quiet missed mandatory prebackup checksums; one protected D backup/limited isolated recovery passed, E never created, Phase B skipped, no f778 start/archive; A/C/B/D retained. SAME DKT40 self-park was due21/resume_ready=true without worker delivery, then coordinator re-held SAME run to named22:00/resume_ready=false, no coordinator_park. DKT10/35 still parked with due21 wakes and no approved broker; DKT1 producer holds no-write/no-wake/no-direction for any separately authorized quiet, with fresh boundary recheck required. v18 needs its OWN independent exact-byte review. Candidate21:20-21:40/E=actual START+30 PREP only; no interval ACK, host/Phase A/B START, export acceptance, cleanup or Epic Done.`});
  const after=await readRoster();
  if(after?.item_id!=='DKT-40'||after.run_state!=='parked'||after.lead_parked?.resume_ready!==false||after.lead_parked?.waiting_on?.wake?.due_at!=='2026-11-28T22:00:00Z')throw new Error('DKT40 same self-park changed after packet');
  console.log(JSON.stringify({at:new Date().toISOString(),name,bytes:Buffer.byteLength(content_text,'utf8'),document_version_id:document.document_version_id,sha256:document.sha256,local_sha256:localSha,run_id:after.run_id,run_state:after.run_state,resume_ready:after.lead_parked.resume_ready,wake:after.lead_parked.waiting_on.wake.due_at}));
}finally{await client.close();}
