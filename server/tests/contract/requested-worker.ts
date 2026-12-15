/** DKT-531 and DKT-686: a requested worker over the host API, with its producer's epic and run. */
import { afterEach, expect } from 'vitest';
import { runResumeDigest } from '../../src/run-resume.js';
import { insertItem, insertProject } from '../helpers.js';
import { ORIGIN } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

export const CAPABILITY = 'test_host_capability_1234567890123456';
export const HEAD = 'b'.repeat(40);
export const CREDENTIAL = 'c'.repeat(43);
export let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

export async function setup(kind = 'local') {
  h = await startHarness({ seed: false, env: { DOCKET_HOST_RECEIPT_KEY: CAPABILITY } });
  const db = h.server.runtime.db;
  insertProject(db, 'RCP');
  insertItem(db, { id: 'RCP-1', status: 'progress' });
  insertItem(db, { id: 'RCP-2', status: 'planning' });
  const sql = db.sqlite;
  sql.prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  sql.prepare("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-2'").run();
  sql
    .prepare(
      `UPDATE worker_settings SET started_by='docket', role_agents_json='{"verifier":"codex","reviewer":"codex","planner":"codex","investigator":"codex"}'`,
    )
    .run();
  sql
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,sort,slots,state,config_json) VALUES ('wm_test','This PC',?,0,4,'working','{\"provider\":\"cloud\"}')",
    )
    .run(kind);
  const parent = expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }))
    .structured.run_id as string;
  // DKT-563: a runner says that it runs boxes before any is placed on one.
  const boxes = { runner_id: 'runner', machines: [], workers: [] };
  if (kind === 'box') await host('/agent/workers/heartbeat', boxes);
  const request = async (id = 'RCP-2', role = 'verifier') => {
    const out = await h!.call('start_run', {
      id,
      parent_run_id: parent,
      dispatch: role,
      ...(role === 'reviewer' ? { head_sha: HEAD } : {}),
    });
    const run = expectOk(out).structured.run_id as string;
    return {
      run,
      id: sql.prepare('SELECT id FROM dispatches WHERE run_id=?').pluck().get(run) as string,
    };
  };
  return { sql, parent, request };
}

let keys = 0;
export async function host(
  path: string,
  body?: Record<string, unknown>,
  { lease, capability = CAPABILITY, can = true }: Record<string, string | boolean> = {},
) {
  const response = await h!.server.app.request(`${ORIGIN}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      'x-docket-host-capability': String(capability),
      ...(lease ? { 'x-docket-dispatch-lease': String(lease) } : {}),
      ...(can ? { 'x-docket-runner-can': 'requested-workers' } : {}),
      'x-docket-runner-boxes': 'yes',
    },
    ...(body ? { body: JSON.stringify({ idempotency_key: `key-${++keys}`, ...body }) } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, body: (await response.json()) as any };
}
export const claim = async (id: string, runner = 'runner') =>
  (
    await host(`/agent/dispatches/${id}/claim`, {
      runner_id: runner,
      idempotency_key: `${runner}:${id}`,
    })
  ).body.lease_token as string;

/** A worker's own MCP session, as the bridge opens it. */
export async function workerSession() {
  const client = await h!.connect({ name: 'docket-worker', version: '1' });
  const session = expectOk(await h!.call('whoami', {}, client)).structured.session_id as string;
  return { client, session };
}
export const bindBody = (run: string, session: string, acp = 'acp_1') => ({
  agent: 'codex',
  acp_session_id: acp,
  mcp_session_id: session,
  run_id: run,
  agent_label: 'rcp-2-verifier',
  workspace: { path: '/workers/dp' },
  resume_token_digest: runResumeDigest(run, CREDENTIAL),
});
export const runRow = (sql: Awaited<ReturnType<typeof setup>>['sql'], run: string) =>
  sql.prepare('SELECT * FROM runs WHERE id=?').get(run) as Record<string, string | null>;

/** The claimed dispatch's worker opens its session; a new client each time, as a new agent does. */
export async function bind(id: string, run: string, lease: string) {
  const { client, session } = await workerSession();
  const body = bindBody(run, session, `acp_${id}`);
  const bound = await host(`/agent/dispatches/${id}/session`, body, { lease });
  expect(bound.status).toBe(200);
  return client;
}
/** A claimed request, with its worker's session opened or not. */
export const open = async (
  opened: boolean,
  { role = 'verifier', item = 'RCP-2', kind = 'local' } = {},
) => {
  const world = await setup(kind);
  const asked = await world.request(item, role);
  const lease = await claim(asked.id);
  const worker = opened ? await bind(asked.id, asked.run, lease) : undefined;
  return { ...world, ...asked, lease, worker };
};
export const beat = (id: string, lease: string, process_state: string) =>
  host('/agent/workers/heartbeat', {
    runner_id: 'runner',
    machines: [],
    workers: [{ dispatch_id: id, lease_token: lease, process_state, turn_state: 'idle' }],
  });
