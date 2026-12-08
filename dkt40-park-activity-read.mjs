import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const [name, args] of [['get_context',{id:'DKT-40',budget:'large'}],['get_item',{id:'DKT-40',view:'full'}]]) {
    const response = await client.callTool({name,arguments:args});
    const result = response.structuredContent ?? response;
    if(response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
    console.log(name,JSON.stringify(result));
  }
  const tools = await client.listTools();
  console.log('event_tools',JSON.stringify(tools.tools.filter(x=>/event|activity|history|timeline|run/i.test(x.name)).map(x=>({name:x.name,description:x.description,inputSchema:x.inputSchema}))));
} finally { await client.close(); }
