import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({
    name: 'add_note',
    arguments: {
      id: 'DKT-35',
      run_id: 'run_01M8FV1RJW32485TSJ7YTRQ4WE',
      text: 'Exact-head independent read-only review HOLD at clean local 4f76b13: revoke callback completion was overclaimed as actual revocation, and provider.issue could forge a local STOP code. Same registered broker module/test/doc paths corrected in clean unpushed local da5fed8cf25da36f5bd17bc8ab4a63eb25adf5ea: return only revoke_call_completed, test no-op revoke, and classify forged allowlisted provider issue exceptions as STOP_FAKE_BROKER_ERROR. Focused fake tests 8/8, normal lint Node collection 118/118, Prettier 3.10.1 and diff check PASS. No real provider/key/client, user/project config, Docker or host action. Fresh independent exact-head source/privacy review remains required before push.'
    }
  });
  console.log(JSON.stringify(r.structuredContent ?? r));
} finally {
  await c.close();
}
