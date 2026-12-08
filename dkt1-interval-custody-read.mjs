import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const client = new Client({ name: 'codex-dkt1-custody', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  for (const id of ['DKT-1', 'DKT-40', 'DKT-41', 'DKT-10', 'DKT-35', 'DKT-3']) {
    const response = await client.callTool({ name: 'get_item', arguments: { id, view: 'full' } });
    const result = response.structuredContent ?? response;
    if (response.isError || result.code) throw new Error(`${id}: ${JSON.stringify(result)}`);
    const item = result.item;
    console.log(JSON.stringify({
      id,
      status: item.status,
      version: item.version,
      lead: item.lead,
      runs: item.runs?.filter(run => run.run_state === 'live' || run.run_state === 'reported' || run.run_state === 'parked').map(run => ({
        run_id: run.run_id,
        run_state: run.run_state,
        lease_expires_at: run.lease_expires_at,
        last_signal_at: run.last_signal_at,
        parked: run.parked,
        orchestrator: run.orchestrator,
        workspace: run.workspace && { path: run.workspace.path, head_sha: run.workspace.head_sha, state: run.workspace.state },
      })),
      checks: item.checklist?.checks?.map(check => ({ text: check.text, state: check.state, evidence: check.evidence })),
    }));
  }
} finally {
  await client.close();
}
