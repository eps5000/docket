import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const client=new Client({name:'codex-dkt1-producer',version:'1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try{
  const response=await client.callTool({name:'get_changes',arguments:{cursor:'18586',item_id:'DKT-40',limit:200}});
  const result=response.structuredContent??response;
  if(response.isError||result.code)throw new Error(JSON.stringify(result));
  console.log(JSON.stringify({checked_at:new Date().toISOString(),next_cursor:result.next_cursor,all_count:result.events?.length,owner_or_relay_events:result.events?.filter(x=>/owner_note|question|relay|delivery|run\.resume|run\.started|run\.claimed|run\.status_updated/i.test(x.type)).map(x=>({cursor:x.cursor,at:x.at,type:x.type,summary:x.summary})),all_types:result.events?.map(x=>({cursor:x.cursor,at:x.at,type:x.type}))}));
}finally{await client.close();}
