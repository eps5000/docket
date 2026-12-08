import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const client=new Client({name:'codex-dkt1-producer',version:'1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try{
 const response=await client.callTool({name:'get_changes',arguments:{cursor:'18844',item_id:'DKT-40',limit:200}});
 const result=response.structuredContent??response;if(response.isError||result.code)throw new Error(JSON.stringify(result));
 const rosterResponse=await fetch('http://127.0.0.1:7420/api/agents');if(!rosterResponse.ok)throw new Error(`agents ${rosterResponse.status}`);
 const roster=await rosterResponse.json();const row=roster.rows?.find(x=>x.run_id==='run_01M8HJMPFY0BJ78RQ6VZA6FTB0');
 console.log(JSON.stringify({checked_at:new Date().toISOString(),next_cursor:result.next_cursor,events:result.events?.map(x=>({cursor:x.cursor,at:x.at,type:x.type,actor:x.actor,summary:x.summary})),row}));
}finally{await client.close();}
