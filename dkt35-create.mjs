import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';

const c = new Client({ name: 'codex', version: '1.0' });
await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
try {
  const r = await c.callTool({ name: 'create_item', arguments: {
    project: 'DKT',
    type: 'Implementation',
    title: 'Implement dedicated task-only API broker lease and isolated client startup',
    status: 'planning',
    priority: 1,
    epic: 'DKT-1',
    labels: ['auth-broker', 'pilot'],
    description_md: 'Implementation follow-up from DKT-33 owner answer q_01M8FPGGKTMETE4RHPXBRKZMZP selecting dedicated task-only API credentials and reviewed route dv_01M8FQH8F7ATWQ2NN7FRSAHZR8. No broker/provider identity, approved account/billing binding, actual lease, or Orca client startup isolation is yet proven. DKT-34 supplies a STOP-only, source-reviewed preflight harness; this child owns the missing broker adapter and real startup containment. Planning is held until a supported provider/lease source and exact process policy are independently reviewed. Do not read/copy default credential values, mutate default/project config, touch policy-held Temp copies, invoke real clients, or infer DKT-10 acceptance from this item.',
    outcome_md: 'A reviewed no-copy, short-lived, least-privilege task-only API credential lease and process launcher integration for installed Codex, installed Claude, Orca Codex and Orca Claude, with demonstrated subprocess containment and exact Orca Dispatch binding. DKT-10 separately records actual four-client V1/V6/V7 receipts and independent checks before DKT-2 Release.',
    acceptance: [
      'Pin source to a new docker/smoke task-auth-broker module, focused fake-provider tests and operator design document; any CI collection change is serialized with DKT-34. Register exact paths, check Docket overlap/leases, and obtain independent source/privacy/official-client review before edits or delivery.',
      'Broker leases must be task-only, short-lived, least-privilege, surface-scoped, bound to the approved account/billing context and revocable on STOP, drift or release. No credential value may appear in argv, source, logs, Docket, PR text, task evidence or persistent snapshots; do not derive one from default credentials.',
      'Use task-only home/profile/temp and hash-only pre/post metadata for default user and project auth/config. Stop on any drift or uncertain route/resource custody; preserve evidence and require separate recovery review. Old policy-held Temp .pre files remain untouched and are not a pilot prerequisite.',
      'For Codex, prove installed-version native shell-environment exclusion with a synthetic canary and separate least-privilege execution identity; filtering alone is not file/helper isolation. For Claude, prove installed-version no-shell/no-subprocess tool policy, exact Docket MCP allowlist, and managed-policy precedence, or STOP.',
      'For Orca Codex and Orca Claude, prove the actual Dispatch binds to the reviewed task-only process environment, broker lease and tool policy. A custom terminal candidate or generic worker-start alone is insufficient. Keep all four real clients held until independent runtime/security review.',
      'Use only a uniquely owned sample-seeded 127.0.0.2:7421 instance and volume with protected 7420/dev identity before and after; release only exact task-created resources. DKT-10 owns connection/claim/plan/step/check/release and V1/V6/V7 four-client acceptance, two independent checks and later Release gates.'
    ],
    run_id: 'run_01M8FQ4RSP9N0GCGR2H3JRSPHK',
  }});
  const out = r.structuredContent ?? r;
  console.log(JSON.stringify(out));
  if (r.isError || out.code) process.exitCode = 2;
} finally { await c.close(); }
