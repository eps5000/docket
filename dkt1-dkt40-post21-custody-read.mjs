import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const client=new Client({name:'codex-dkt1-producer',version:'1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name,args){const response=await client.callTool({name,arguments:args});const result=response.structuredContent??response;if(response.isError||result.code)throw new Error(`${name}: ${JSON.stringify(result)}`);return result;}
const ids={'DKT-1':'run_01M8HJMPE8B0S5ZPB2NMRNT2NS','DKT-40':'run_01M8HJMPFY0BJ78RQ6VZA6FTB0','DKT-10':'run_01M8FDM10JXDHBJMD0WXDWV5MW','DKT-35':'run_01M8FV1RJW32485TSJ7YTRQ4WE','DKT-3':'run_01M8HKHGWXKYB753AFDEAV2A0N'};
try{
  const rows={};
  for(const [id,expected] of Object.entries(ids)){
    const item=(await call('get_item',{id,view:'full'})).item;
    const run=item.runs?.find(x=>x.run_id===expected);
    rows[id]={status:item.status,lead:item.lead,exact_run_found:!!run,run_state:run?.run_state??null,lease_expires_at:run?.lease_expires_at??null,parked:run?.parked??null,coordinator_park:run?.coordinator_park??null,recent_events:(item.recent_events??[]).filter(x=>Date.parse(x.at)>=Date.parse('2026-11-28T20:55:00Z')).map(x=>({cursor:x.cursor,at:x.at,type:x.type,summary:x.summary}))};
  }
  console.log(JSON.stringify({checked_at:new Date().toISOString(),rows}));
}finally{await client.close();}
